import { ConnectionAuthorization, grantControlLeases } from './connectionAuthorization';
import { RecordingTiming, timed, type RecordingTimingObserver } from './recordingTiming';
import type { AuthorizationAttempt, OwnedCommandControls } from './connectionAuthorization';
import type { FactoryProofRequest } from '../factoryProof';
import type { CloudCommandEnvelope } from '../cloudCommandEnvelope';
import type { RegulatoryCapabilities, RegulatoryDelivery, RegulatoryReceipt } from '../regulatory';
import type { CountryConfigurationDelivery, CountryConfigurationResult } from '../countryConfiguration';
import type { RecordingActivity, RecordingActivityListener, RecordingTransitionResult } from '../recordingActivity';
import type { FindBindingProvider } from '../findDevice';
import type { FindDeviceCapabilities, FindDeviceStatus } from '../findDevice';
import EventEmitter from 'eventemitter3';
import { getCompatibilityBluetoothState } from '../compatibility/bluetoothState';
import { automaticReconnect } from '../reconnectPolicy';
import type { ClientPresence } from '../clientPresence';

import type {
  BotaAsyncEventSubscription,
  BotaDeviceSDKClient,
  BotaEventSubscription,
} from '../client';
import {
  backgroundBleOwners,
  BackgroundRetryUnavailable,
  statusInterruptions,
  getCompatibilityClient,
  subscribeToCompatibilityDisconnections,
} from '../compatibility/runtime';
import type {
  CachedDeviceState,
} from '../cache/DeviceStateCache';
import type {
  ConnectedDevice,
  DeviceConnectionSettings,
  DeviceLogEvent,
  DeviceDiagnosticsBatch,
  DeviceStatus,
  DeviceWiFiScanResult,
  DiscoveredDevice,
  ReconnectOptions,
  ScanOptions,
  SavedWiFiCapabilities, SavedWiFiTarget, SavedWiFiResult, SavedWiFiGrant,
  WiFiConfigGrant,
  WiFiConfigResult,
  WiFiCredentials,
  WiFiStatusInfo,
  Environment,
  BleFactoryResetResult,
  BleFactoryResetResultPersister,
  RecordingState,
  StartRecordingOptions,
  StopRecordingOptions,
} from '../models/Device';
import type { DeviceManagerEvents } from '../models/Status';
import { DeviceError, ProvisioningError } from '../utils/errors';
import { logger } from '../utils/logger';

type Subscription = { remove(): void };
type AutoReconnectState = 'idle' | 'waiting' | 'searching' | 'connected';

export type RecordingGrantFetcher = ((
  nonce: string | null, signal?: AbortSignal
) => Promise<string>) & { onRecordingTiming?: RecordingTimingObserver; recordingTraceId?: string };

function recordingTrace(fetch: RecordingGrantFetcher | string) {
  try { return typeof fetch === 'function' ? fetch.recordingTraceId : undefined; }
  catch { return undefined; }
}

export type RadioPriority = 'user' | 'background';

export interface ProvisionOptions {
  credentialEnvelope?: string;
  fetchDeprovisionGrant?: RecordingGrantFetcher;
}

type CacheListener = (
  serialNumber: string,
  patch: { wifiStatus?: Partial<WiFiStatusInfo> | null },
  state: CachedDeviceState
) => void;

export class DeviceManager extends EventEmitter<DeviceManagerEvents> {
  readonly clientPresence: ClientPresence = {
    nextReport: async (deviceId) => {
      if (this.destroyed) return null;
      const report = await this.client.clientPresence.nextReport(deviceId);
      if (this.destroyed || !report || (report.platform !== 'ios' && report.platform !== 'android')) return null;
      return {
        schema_version: 1, session_id: report.sessionId, sequence: report.sequence,
        platform: report.platform, sdk_package: report.sdkPackage, sdk_version: report.sdkVersion,
      };
    },
  };
  private readonly client: BotaDeviceSDKClient;
  private readonly discoveredDevices = new Map<string, DiscoveredDevice>();
  private readonly connectedDevices = new Map<string, ConnectedDevice>();
  private readonly authorizations = new WeakMap<ConnectedDevice, ConnectionAuthorization>();
  private readonly knownBleIds = new Map<string, string>();
  private readonly cache = new Map<string, CachedDeviceState>();
  private readonly cacheListeners = new Set<CacheListener>();
  private readonly statusSubscriptions = new Map<
    string,
    Promise<BotaAsyncEventSubscription>
  >();
  private readonly statusCallbacks = new Map<
    string,
    Set<(status: DeviceStatus) => void>
  >();
  private readonly wifiStatusSubscriptions = new Map<
    string,
    Promise<BotaAsyncEventSubscription>
  >();
  private readonly logSubscriptions = new Map<
    string,
    Promise<BotaAsyncEventSubscription>
  >();
  private readonly recordingStateCache = new Map<string, RecordingState>();
  private readonly recordingStatePending = new Map<
    string,
    Promise<RecordingState>
  >();
  private readonly recordingStateSubscriptions = new Map<
    string,
    Promise<BotaAsyncEventSubscription>
  >();
  private readonly subscriptionWork = new Set<Promise<unknown>>();
  private subscriptionCleanupFailure: { error: unknown } | undefined;
  private readonly reconnectInFlight = new Map<
    string,
    Promise<ConnectedDevice>
  >();
  private reconnectChain: Promise<unknown> = Promise.resolve();
  private connectionAttempts = 0;
  private scanSubscription: BotaEventSubscription | null = null;
  private scanActive = false;
  private autoReconnectEnabled = false;
  private autoReconnectSerial: string | null = null;
  private autoDiscovery?: AbortController;
  private autoReconnectTimer: ReturnType<typeof setInterval> | null = null;
  private readonly reconnectListeners = new Set<(serialNumber: string, state: AutoReconnectState) => void>();
  private recoveryPending = false;
  private recoveryBlocked = false;
  private lastReconnectState: AutoReconnectState = 'idle';
  private knownReconnect?: { serial: string; controller: AbortController; work: Promise<ConnectedDevice> };
  private userDisconnected = false;
  private destroyed = false;
  private readonly disconnectionSubscription: Subscription;
  private readonly radioSubscription?: Subscription;
  private radioUnavailable = false;
  private readonly statusRetries = new Map<string, AbortController>();
  private readonly statusFailures = new WeakMap<ConnectedDevice, number>();
  private readonly onStatusInterrupted = (id: string, error: unknown) => {
    const device = this.connectedDevices.get(id);
    if (!device) return;
    const subscription = this.statusSubscriptions.get(id);
    if (!subscription) return;
    void this.removeExpected(this.statusSubscriptions, id, subscription).then(() => {
      if (this.connectedDevices.get(id) === device && (this.statusCallbacks.has(id) ||
          this.autoReconnectSerial === device.serialNumber)) this.ensureStatusWatchdog(device, error);
    }).catch(() => undefined);
  };

  constructor() {
    super();
    this.client = getCompatibilityClient();
    const listeners = statusInterruptions.get(this.client) ?? new Set();
    listeners.add(this.onStatusInterrupted);
    statusInterruptions.set(this.client, listeners);
    this.disconnectionSubscription = subscribeToCompatibilityDisconnections(
      this.client,
      (error) => this.handleNativeDisconnection(error)
    );
    this.radioSubscription = getCompatibilityBluetoothState(this.client)?.watch(state => {
      if (this.destroyed) return;
      if (state === 'poweredOff' || state === 'resetting' || state === 'unauthorized' || state === 'unsupported') {
        this.radioUnavailable = true;
        this.stopAutoReconnectLoop();
        this.knownReconnect?.controller.abort();
        this.notifyReconnectState();
      } else if (state === 'poweredOn' && this.radioUnavailable) {
        this.radioUnavailable = false;
        const serial = this.autoReconnectSerial;
        if (serial) this.retryAutoReconnect(serial);
        this.emit('bluetoothReady');
      }
    });
  }

  async initialize(): Promise<void> {}

  async startScan(options: ScanOptions = {}): Promise<void> {
    this.assertAlive();
    if (this.scanActive) return;
    if (this.knownReconnect) {
      this.disableAutoReconnect();
      await this.reconnectChain;
      this.assertAlive();
    }
    this.emit('scanStarted');
    try {
      this.scanSubscription = await this.client.devices.startScan(
        options,
        (device) => {
          this.discoveredDevices.set(device.id, device);
          this.emit('deviceDiscovered', device);
        }
      );
      this.scanActive = true;
    } catch (error) {
      this.emit('scanError', asError(error));
      throw error;
    }
  }

  stopScan(): void {
    if (!this.scanActive) return;
    this.scanActive = false;
    this.scanSubscription?.remove();
    this.scanSubscription = null;
    void this.client.devices.stopScan().catch((error) => {
      this.emit('scanError', asError(error));
    });
    this.emit('scanStopped');
  }

  getDiscoveredDevices(): DiscoveredDevice[] {
    return Array.from(this.discoveredDevices.values());
  }

  getConnectedDevices(): ConnectedDevice[] {
    return Array.from(this.connectedDevices.values());
  }

  getKnownBleIds(): Record<string, string> {
    return Object.fromEntries(this.knownBleIds);
  }

  async connect(
    device: DiscoveredDevice,
    priority: RadioPriority = 'user'
  ): Promise<ConnectedDevice> {
    void priority;
    this.assertAlive();
    if (this.knownReconnect) {
      this.disableAutoReconnect();
      await this.reconnectChain;
    }
    this.userDisconnected = false;
    this.emit('connectionStateChanged', device.id, 'connecting');
    this.connectionAttempts++;
    try {
      const connected = await this.client.devices.connect(device);
      this.rememberConnected(connected);
      if (this.autoReconnectEnabled) this.ensureStatusWatchdog(connected);
      this.emit('connectionStateChanged', connected.id, 'connected');
      this.emit('deviceConnected', connected);
      return connected;
    } catch (error) {
      this.emit('connectionStateChanged', device.id, 'disconnected');
      throw error;
    } finally {
      this.connectionAttempts--;
      this.retryAfterSettlement();
    }
  }

  async reconnect(
    serialNumber: string,
    options?: ReconnectOptions
  ): Promise<ConnectedDevice> {
    this.assertAlive();
    const pending = this.knownReconnect;
    if (pending && !pending.controller.signal.aborted) {
      if (pending.serial === serialNumber) return pending.work;
      this.disableAutoReconnect();
      await this.reconnectChain;
    }
    return this.queueReconnect(serialNumber, options);
  }

  private async queueReconnect(
    serialNumber: string, options?: ReconnectOptions, scheduled?: () => boolean
  ): Promise<ConnectedDevice> {
    const existing = this.findConnectedBySerial(serialNumber);
    if (existing) return existing;
    this.userDisconnected = false;
    const inFlight = this.reconnectInFlight.get(serialNumber);
    if (inFlight) return inFlight;
    const run = this.reconnectChain
      .catch(() => undefined)
      .then(async () => {
        if (scheduled) {
          await this.drainSubscriptionWork(true);
          if (!scheduled()) throw DeviceError.notConnected(serialNumber);
        }
        this.connectionAttempts++;
        try {
          const connected = await this.client.devices.reconnect(
            serialNumber,
            options
          );
          // A paused host inspects late arrivals. A different registered owner
          // must never adopt the superseded automatic connection.
          if (scheduled && this.autoReconnectSerial && this.autoReconnectSerial !== serialNumber) {
            try { await this.client.devices.disconnect(); }
            catch (error) { this.subscriptionCleanupFailure ??= { error }; throw error; }
            throw DeviceError.notConnected(serialNumber);
          }
          this.rememberConnected(connected);
          if (this.autoReconnectEnabled) this.ensureStatusWatchdog(connected);
          this.emit('connectionStateChanged', connected.id, 'connected');
          this.emit('deviceConnected', connected);
          return connected;
        } finally {
          this.connectionAttempts--;
        }
      });
    this.reconnectChain = run.catch(() => undefined);
    this.reconnectInFlight.set(serialNumber, run);
    void run.finally(() => {
      if (this.reconnectInFlight.get(serialNumber) === run) {
        this.reconnectInFlight.delete(serialNumber);
        this.retryAfterSettlement();
      }
    }).catch(() => undefined);
    return run;
  }

  async disconnect(device: ConnectedDevice): Promise<void> {
    this.assertAlive();
    const pending = this.knownReconnect;
    if (pending?.serial === device.serialNumber && this.knownBleIds.get(device.serialNumber) === device.id) {
      await this.pauseAutoReconnect();
      if (!this.connectedDevices.has(device.id)) return;
    }
    const connected = this.requireConnected(device.id, device.serialNumber);
    this.disableAutoReconnect();
    this.userDisconnected = true;
    this.authorizations.get(connected)?.close();
    this.emit('connectionStateChanged', device.id, 'disconnecting');
    try {
      await this.removeOwned(this.statusSubscriptions, device.id);
      this.statusCallbacks.delete(device.id);
      await this.removeOwned(this.wifiStatusSubscriptions, device.id);
      await this.removeOwned(this.logSubscriptions, device.id);
      await this.removeOwned(this.recordingStateSubscriptions, device.id);
      if (this.requireConnected(device.id, device.serialNumber) !== connected) {
        throw DeviceError.notConnected(device.id);
      }
      await this.client.devices.disconnect();
    } catch (error) {
      this.userDisconnected = false;
      if (this.connectedDevices.get(device.id) === connected) {
        this.authorizations.get(connected)?.reopen();
      }
      throw error;
    }
    this.connectedDevices.delete(device.id);
    this.recordingStateCache.delete(device.id);
    this.recordingStatePending.delete(device.id);
    this.emit('connectionStateChanged', device.id, 'disconnected');
    this.emit('deviceDisconnected', device.id);
  }

  isConnected(deviceId: string): boolean {
    return this.connectedDevices.get(deviceId)?.connectionState === 'connected';
  }

  async getStatus(device: ConnectedDevice): Promise<DeviceStatus> {
    this.requireConnected(device.id, device.serialNumber);
    return this.client.devices.readStatus();
  }

  async isProvisioned(device: ConnectedDevice): Promise<boolean> {
    this.requireConnected(device.id);
    return this.client.controls.isProvisioned(device);
  }

  async readPublicKey(device: ConnectedDevice): Promise<string | null> {
    this.requireConnected(device.id);
    return this.client.controls.readPublicKey(device);
  }

  async readAuthNonce(device: ConnectedDevice): Promise<string | null> {
    this.requireConnected(device.id);
    return this.client.controls.readAuthNonce(device);
  }

  async setApiEndpoint(
    device: ConnectedDevice,
    environment: Environment
  ): Promise<void> {
    this.requireConnected(device.id);
    await this.client.controls.setApiEndpoint(device, environment);
  }

  /** The server verifies this signature against the manufacturing record. */
  async signFactoryChallenge(device: ConnectedDevice, request: FactoryProofRequest): Promise<string> {
    if (this.requireConnected(device.id, device.serialNumber) !== device) throw DeviceError.notConnected(device.id);
    const signature = await this.client.controls.signFactoryChallenge(device, request);
    if (this.requireConnected(device.id, device.serialNumber) !== device) throw DeviceError.notConnected(device.id);
    return signature;
  }

  /** A matching storage receipt does not confirm the subsequent server connection trial. */
  async writeDeviceCertificateWithReceipt(device: ConnectedDevice, certPem: string, privkeyPem: string): Promise<void> {
    if (this.requireConnected(device.id, device.serialNumber) !== device) throw DeviceError.notConnected(device.id);
    await this.client.controls.writeDeviceCertificateWithReceipt(device, certPem, privkeyPem);
    if (this.requireConnected(device.id, device.serialNumber) !== device) throw DeviceError.notConnected(device.id);
  }

  async deliverCert(
    device: ConnectedDevice,
    certPem: string,
    privkeyPem: string
  ): Promise<void> {
    this.requireConnected(device.id);
    await this.client.controls.deliverCertificate(
      device,
      certPem,
      privkeyPem
    );
  }

  async deliverBackendPubkey(
    device: ConnectedDevice,
    pubkey: Uint8Array
  ): Promise<void> {
    this.requireConnected(device.id);
    await this.client.controls.deliverBackendPublicKey(device, pubkey);
  }

  async writeGrant(device: ConnectedDevice, grantBlob: string): Promise<void> {
    this.requireConnected(device.id);
    await this.client.controls.writeGrant(device, grantBlob);
  }

  async syncTime(deviceId: string): Promise<void> {
    await this.client.controls.syncTime(this.requireConnected(deviceId));
  }

  async provisionEnvelope(
    device: ConnectedDevice, credentialEnvelope: string,
    environment: Environment = 'production', options?: ProvisionOptions
  ): Promise<void> {
    return this.provision(device, '', environment, { ...options, credentialEnvelope });
  }

  async provision(
    device: ConnectedDevice,
    deviceToken: string,
    environment: Environment = 'production',
    options?: ProvisionOptions
  ): Promise<void> {
    this.requireConnected(device.id);
    if (deviceToken !== '' || !options?.credentialEnvelope) {
      throw ProvisioningError.invalidToken(device.id);
    }
    const provision = () => this.client.provisioning.provision(
      device,
      async () => ({
        apiEndpoint: String.fromCharCode(environmentCode(environment)),
        deviceToken,
        credentialEnvelope: options?.credentialEnvelope,
        mtu: device.mtu,
      })
    );
    try {
      await provision();
    } catch (error) {
      if (!isAlreadyPaired(error) || !options?.fetchDeprovisionGrant) {
        throw provisioningError(error, device.id);
      }
      const nonce = await this.readAuthNonce(device).catch(() => null);
      const grantBlob = await options.fetchDeprovisionGrant(nonce);
      const result = await this.deprovision(device, grantBlob);
      if (!result.success) {
        throw new ProvisioningError(
          `Auto-deprovision failed: ${result.error ?? 'unknown'}`,
          'PROVISIONING_FAILED',
          device.id
        );
      }
      await provision();
    }
  }

  async deprovision(
    device: ConnectedDevice,
    grantBlob: string
  ): Promise<{ success: boolean; error?: string }> {
    this.requireConnected(device.id);
    return this.client.provisioning.deprovision(device, grantBlob);
  }

  async factoryReset(device: ConnectedDevice): Promise<void> {
    this.requireConnected(device.id);
    throw ProvisioningError.invalidToken(device.id);
  }

  async bleFactoryReset(
    device: ConnectedDevice,
    grantBlob: string,
    persistResult: BleFactoryResetResultPersister
  ): Promise<BleFactoryResetResult> {
    this.requireConnected(device.id);
    let persisted: Extract<BleFactoryResetResult, { success: true }> | undefined;
    try {
      await this.client.factoryReset.factoryReset(
        device,
        {
          commandId: nextCompatibilityResetCommandId(),
          bindingGeneration: 0,
        },
        async () => grantBlob,
        async (result) => {
          await persistResult(result);
          persisted = result;
        }
      );
    } catch (error) {
      const rejected = factoryResetRejection(error);
      if (rejected) return rejected;
      throw error;
    }
    if (!persisted) {
      throw new Error('Factory reset completed without a persisted result');
    }
    return persisted;
  }

  async resumeBleFactoryReset(
    device: ConnectedDevice,
    persistResult: BleFactoryResetResultPersister
  ): Promise<BleFactoryResetResult> {
    this.requireConnected(device.id);
    let persisted: Extract<BleFactoryResetResult, { success: true }> | undefined;
    try {
      await this.client.factoryReset.resumePendingFactoryReset(
        device,
        0,
        async (result) => {
          await persistResult(result);
          persisted = result;
        }
      );
    } catch (error) {
      const rejected = factoryResetRejection(error);
      if (rejected) return rejected;
      throw error;
    }
    if (!persisted) {
      throw new Error('Factory reset resume completed without a persisted result');
    }
    return persisted;
  }

  async readRegulatoryCapabilities(device: ConnectedDevice): Promise<RegulatoryCapabilities> {
    this.requireConnected(device.id);
    return this.client.controls.readRegulatoryCapabilities(device);
  }

  /** Acquire and deliver an opaque cloud grant under the same nonce owner as manual recording. */
  async relayCloudCommand(
    device: ConnectedDevice,
    fetchEnvelope: (nonce: string, signal: AbortSignal) => Promise<CloudCommandEnvelope>,
    signal?: AbortSignal
  ): Promise<void> {
    const connected = this.requireConnected(device.id, device.serialNumber);
    if (connected !== device) throw DeviceError.notConnected(device.id);
    await this.withCommandGrant(connected, async (attempt, controls) => {
      const nonce = await controls.nonce();
      if (!nonce || !/^[0-9a-f]{32}$/i.test(nonce) || /^0+$/.test(nonce)) {
        throw new DeviceError('Device returned an invalid authorization nonce', 'INVALID_NONCE', device.id);
      }
      const envelope = await attempt.fetch(() => fetchEnvelope(nonce, attempt.signal));
      await attempt.submit(() => controls.relay(envelope));
    }, signal);
  }

  /** null means the reset HTTPS service is absent on this connection. */
  async readResetHttpsState(device: ConnectedDevice): Promise<number | null> {
    if (this.requireConnected(device.id, device.serialNumber) !== device) throw DeviceError.notConnected(device.id);
    return this.client.controls.readResetHttpsState(device);
  }

  /** null permits receipt recovery only. Transport completion is never proof of erasure. */
  async relayResetHttps(device: ConnectedDevice, claim: import('../jsHost/resetHttps').ResetClaim | null): Promise<void> {
    if (this.requireConnected(device.id, device.serialNumber) !== device) throw DeviceError.notConnected(device.id);
    return this.client.controls.relayResetHttps(device, claim && { ...claim });
  }

  /** Resolves after the matched signed-blob RESULT. Device execution is reported separately. */
  async deliverCloudCommandEnvelope(device: ConnectedDevice, delivery: CloudCommandEnvelope): Promise<void> {
    const connected = this.requireConnected(device.id, device.serialNumber);
    if (connected !== device) throw DeviceError.notConnected(device.id);
    const envelope = { ...delivery };
    await this.withCommandGrant(connected, (attempt, controls) => attempt.submit(() => controls.relay(envelope)));
  }

  async applyCountryConfiguration(device: ConnectedDevice, delivery: CountryConfigurationDelivery): Promise<CountryConfigurationResult> {
    this.requireConnected(device.id);
    return this.client.controls.applyCountryConfiguration(device, delivery);
  }

  async readRegulatoryStatus(device: ConnectedDevice): Promise<{ ready: boolean }> {
    this.requireConnected(device.id);
    return this.client.controls.readRegulatoryStatus(device);
  }

  async readRegulatoryChallenge(device: ConnectedDevice): Promise<string> {
    this.requireConnected(device.id);
    return this.client.controls.readRegulatoryChallenge(device);
  }

  async applyRegulatoryConfiguration(device: ConnectedDevice, document: RegulatoryDelivery): Promise<RegulatoryReceipt> {
    this.requireConnected(device.id);
    return this.client.controls.applyRegulatoryConfiguration(device, document);
  }

  async getFindCapabilities(device: ConnectedDevice): Promise<FindDeviceCapabilities> {
    this.requireConnected(device.id);
    return this.client.controls.readFindCapabilities(device);
  }

  async getFindStatus(device: ConnectedDevice): Promise<FindDeviceStatus> {
    this.requireConnected(device.id);
    return this.client.controls.readFindStatus(device);
  }

  private findQueue: Promise<unknown> = Promise.resolve();
  private findIntent = 0;

  async requestFindDevice(device: ConnectedDevice, requestId: string,
    fetchGrant: (nonce: string) => Promise<string>, durationSeconds = 10,
    binding?: FindBindingProvider): Promise<FindDeviceStatus> {
    return this.queueFindControl(device, requestId, 'start', durationSeconds, fetchGrant, binding);
  }

  async requestStopFindDevice(device: ConnectedDevice, requestId: string,
    fetchGrant: (nonce: string) => Promise<string>, binding?: FindBindingProvider): Promise<FindDeviceStatus> {
    ++this.findIntent; // Invalidate a START waiting on HTTP; never replay a submitted START.
    return this.queueFindControl(device, requestId, 'stop', 0, fetchGrant, binding);
  }

  private queueFindControl(device: ConnectedDevice, requestId: string, action: 'start' | 'stop',
    durationSeconds: number, fetchGrant: (nonce: string) => Promise<string>, binding?: FindBindingProvider): Promise<FindDeviceStatus> {
    const owner = this.requireConnected(device.id);
    const intent = this.findIntent;
    const check = () => {
      if (this.requireConnected(device.id) !== owner) throw new Error('find_device: connection_changed');
      if (action === 'start' && intent !== this.findIntent) throw new Error('find_device: cancelled');
    };
    const bounded = async <T>(operation: () => Promise<T>): Promise<T> => {
      check();
      let timer: ReturnType<typeof setTimeout> | undefined;
      try {
        const result = await Promise.race([operation(), new Promise<never>((_, reject) => {
          timer = setTimeout(() => reject(new Error('find_device: authorization_timeout')), 15000);
        })]);
        check(); return result;
      } finally { if (timer !== undefined) clearTimeout(timer); }
    };
    const pending = this.findQueue.catch(() => undefined).then(async () => {
      check();
      const capabilities = await this.client.controls.readFindCapabilities(device);
      if (!capabilities.supported || capabilities.protocolVersion !== 2) throw new Error('find_device: unsupported_capability');
      // Always refresh/re-ACK current authority: the server may have lost the ACK.
      if (!binding) throw new Error('find_device: binding_confirmation_required');
      const bindingNonce = await this.client.controls.readFindBindingChallenge(device);
      const confirmation = await bounded(() => binding.issue(bindingNonce));
      check();
      const ack = await this.client.controls.confirmFindBinding(device, confirmation);
      await bounded(() => binding.acknowledge(ack));
      check();
      const nonce = await this.client.controls.readFindChallenge(device);
      if (!nonce || !/^[a-fA-F0-9]{32}$/.test(nonce)) throw new Error('find_device: invalid_nonce');
      const grantBlob = await bounded(() => fetchGrant(nonce));
      check();
      return this.client.controls.requestFindDevice(device, { requestId, action, durationSeconds, grantBlob, protocolVersion: 2 });
    });
    this.findQueue = pending;
    return pending;
  }

  async requestStartRecording(
    device: ConnectedDevice,
    grantOrFetcher: string | RecordingGrantFetcher,
    _options?: StartRecordingOptions
  ): Promise<{ success: boolean; error?: string }> {
    return this.recordingWithGrant(device, grantOrFetcher, 'start');
  }

  async requestStopRecording(
    device: ConnectedDevice,
    grantOrFetcher: string | RecordingGrantFetcher,
    _options?: StopRecordingOptions
  ): Promise<{ success: boolean; error?: string }> {
    return this.recordingWithGrant(device, grantOrFetcher, 'stop');
  }

  async requestPauseRecording(
    device: ConnectedDevice, recordingUuid: string, fetchGrant: RecordingGrantFetcher, assertCurrent?: () => void
  ): Promise<RecordingTransitionResult> {
    return this.transitionRecording(device, recordingUuid, fetchGrant, 'pause', assertCurrent);
  }

  async requestResumeRecording(
    device: ConnectedDevice, recordingUuid: string, fetchGrant: RecordingGrantFetcher, assertCurrent?: () => void
  ): Promise<RecordingTransitionResult> {
    return this.transitionRecording(device, recordingUuid, fetchGrant, 'resume', assertCurrent);
  }

  /** Reads the current session through the negotiated recording format. */
  async getRecordingActivity(device: ConnectedDevice): Promise<RecordingActivity | null> {
    if (this.requireConnected(device.id, device.serialNumber) !== device) throw DeviceError.notConnected(device.id);
    const value = await this.client.controls.readRecordingActivity?.(device);
    return this.connectedDevices.get(device.id) === device ? value ?? null : null;
  }

  /** One observer per link. A null handle means this adapter has no activity subscription. */
  async subscribeToRecordingActivity(device: ConnectedDevice, listener: RecordingActivityListener, shouldRefresh?: () => boolean):
    Promise<BotaAsyncEventSubscription | null> {
    if (this.requireConnected(device.id, device.serialNumber) !== device) throw DeviceError.notConnected(device.id);
    const subscription = await this.client.controls.subscribeToRecordingActivity?.(device, activity => {
      if (this.connectedDevices.get(device.id) === device) listener(activity);
    }, shouldRefresh);
    if (!subscription) return null;
    if (this.connectedDevices.get(device.id) === device) return subscription;
    await subscription.remove();
    return null;
  }

  async getRecordingState(device: ConnectedDevice): Promise<RecordingState> {
    const connected = this.requireConnected(device.id, device.serialNumber);
    return this.recordingStatePending.get(device.id)
      ?? this.refreshRecordingState(connected, Promise.resolve(true));
  }

  subscribeToRecordingState(
    device: ConnectedDevice,
    callback: (state: RecordingState) => void
  ): () => void {
    this.requireConnected(device.id);
    const promise = this.replaceOwned(
      this.recordingStateSubscriptions,
      device.id,
      this.client.controls.subscribeToRecordingState(device, callback)
    );
    return idempotentRemoval(() => {
      void this.removeExpected(
        this.recordingStateSubscriptions,
        device.id,
        promise
      );
    });
  }

  subscribeToStatus(
    device: ConnectedDevice,
    callback: (status: DeviceStatus) => void
  ): () => void {
    const current = this.requireConnected(device.id, device.serialNumber);
    const callbacks = this.statusCallbacks.get(device.id) ?? new Set();
    callbacks.add(callback);
    this.statusCallbacks.set(device.id, callbacks);
    this.ensureStatusWatchdog(current);
    return idempotentRemoval(() => {
      callbacks.delete(callback);
      if (callbacks.size === 0 && this.statusCallbacks.get(device.id) === callbacks) {
        this.statusCallbacks.delete(device.id);
        if (!this.autoReconnectEnabled) {
          void this.removeOwned(this.statusSubscriptions, device.id)
            .catch(() => undefined);
        }
      }
    });
  }

  async subscribeToDeviceLogs(
    device: ConnectedDevice,
    callback: (event: DeviceLogEvent) => void
  ): Promise<() => void> {
    this.requireConnected(device.id);
    const promise = this.replaceOwned(
      this.logSubscriptions,
      device.id,
      this.client.logs.subscribe(device, callback)
    );
    await promise;
    return idempotentRemoval(() => {
      this.observeLogRemoval(this.removeExpected(this.logSubscriptions, device.id, promise));
    });
  }

  async readDiagnosticEvents(device: ConnectedDevice): Promise<DeviceDiagnosticsBatch> {
    this.requireConnected(device.id);
    return this.client.logs.readDiagnosticEvents(device);
  }

  async acknowledgeDiagnosticEvents(device: ConnectedDevice, acceptedEventIds: string[]): Promise<void> {
    this.requireConnected(device.id);
    await this.client.logs.acknowledgeDiagnosticEvents(device, acceptedEventIds);
  }

  async readConnectionSettings(
    device: ConnectedDevice
  ): Promise<DeviceConnectionSettings> {
    this.requireConnected(device.id);
    return this.client.provisioning.readConnectionSettings(device);
  }

  async writeConnectionSettings(
    device: ConnectedDevice,
    settings: DeviceConnectionSettings
  ): Promise<void> {
    this.requireConnected(device.id);
    await this.client.provisioning.writeConnectionSettings(device, settings);
  }

  async readSavedWiFiCapabilities(deviceId: string): Promise<SavedWiFiCapabilities> {
    return this.client.wifi.readSavedWiFiCapabilities(this.requireConnected(deviceId));
  }

  async listSavedWiFi(deviceId: string, grant: SavedWiFiGrant): Promise<SavedWiFiResult> {
    return this.client.wifi.listSavedWiFi(this.requireConnected(deviceId), grant);
  }

  async forgetWiFi(deviceId: string, target: SavedWiFiTarget, grant: SavedWiFiGrant): Promise<SavedWiFiResult> {
    return this.client.wifi.forgetWiFi(this.requireConnected(deviceId), target, grant);
  }

  async readWiFiProvisioningVersion(deviceId: string): Promise<2 | 3> {
    return this.client.wifi.readProvisioningVersion(this.requireConnected(deviceId));
  }

  /** Secure-only entry point used to prevent older packages from sending plaintext. */
  async configureSecureWiFi(deviceId: string, credentials: WiFiCredentials, grant: WiFiConfigGrant): Promise<WiFiConfigResult> {
    return this.configureWiFi(deviceId, credentials, grant);
  }

  /** Reuse a device-saved profile with fresh set authority for this connection. */
  async connectSavedWiFi(deviceId: string, ssid: string, grant: WiFiConfigGrant): Promise<WiFiConfigResult> {
    return this.client.wifi.connectSaved(this.requireConnected(deviceId), ssid, grant);
  }

  async configureWiFi(
    deviceId: string,
    credentials: WiFiCredentials,
    grant: WiFiConfigGrant
  ): Promise<WiFiConfigResult> {
    return this.client.wifi.configure(
      this.requireConnected(deviceId),
      credentials,
      grant
    );
  }

  /** @deprecated Use configureSecureWiFi with empty credentials and a disconnect grant. */
  async disconnectWiFi(deviceId: string): Promise<WiFiConfigResult> {
    return this.client.wifi.disconnect(this.requireConnected(deviceId));
  }

  async getWiFiStatus(deviceId: string): Promise<WiFiStatusInfo> {
    const device = this.requireConnected(deviceId);
    const status = await this.client.wifi.readStatus(device);
    this.updateCachedDeviceState(device.serialNumber, { wifiStatus: status });
    return status;
  }

  subscribeToWiFiStatus(
    deviceId: string,
    callback: (status: WiFiStatusInfo) => void
  ): Subscription {
    const device = this.requireConnected(deviceId);
    const promise = this.replaceOwned(
      this.wifiStatusSubscriptions,
      device.id,
      this.client.wifi.subscribeToStatus(device, (status) => {
        this.updateCachedDeviceState(device.serialNumber, { wifiStatus: status });
        callback(status);
      })
    );
    return {
      remove: idempotentRemoval(() => {
        void this.removeExpected(this.wifiStatusSubscriptions, device.id, promise);
      }),
    };
  }

  async scanWiFiNetworks(
    device: ConnectedDevice
  ): Promise<DeviceWiFiScanResult> {
    this.requireConnected(device.id);
    return this.client.wifi.scanNetworks(device);
  }

  getCachedDeviceState(serialNumber: string): CachedDeviceState | null {
    return this.cache.get(serialNumber) ?? null;
  }

  getCachedWiFiStatus(serialNumber: string): WiFiStatusInfo | null {
    return this.cache.get(serialNumber)?.wifiStatus ?? null;
  }

  updateCachedDeviceState(
    serialNumber: string,
    patch: { wifiStatus?: Partial<WiFiStatusInfo> | null }
  ): void {
    const previous = this.cache.get(serialNumber);
    const wifiStatus = mergeWiFiStatus(previous?.wifiStatus, patch.wifiStatus);
    const state: CachedDeviceState = {
      ...(wifiStatus === undefined ? {} : { wifiStatus }),
      updatedAt: Date.now(),
    };
    this.cache.set(serialNumber, state);
    for (const listener of this.cacheListeners) listener(serialNumber, patch, state);
  }

  clearCachedDeviceState(serialNumber: string): void {
    this.cache.delete(serialNumber);
  }

  clearAllCachedDeviceStates(): void {
    this.cache.clear();
  }

  getAutoReconnectState(serialNumber: string): AutoReconnectState {
    if (!this.autoReconnectEnabled || this.autoReconnectSerial !== serialNumber) return 'idle';
    if (this.findConnectedBySerial(serialNumber)) return 'connected';
    if (this.autoReconnectTimer ||
        (this.knownReconnect?.serial === serialNumber && !this.knownReconnect.controller.signal.aborted)) return 'searching';
    return 'waiting';
  }

  onAutoReconnectStateChanged(
    listener: (serialNumber: string, state: AutoReconnectState) => void
  ): { remove: () => void } {
    this.reconnectListeners.add(listener);
    return { remove: () => this.reconnectListeners.delete(listener) };
  }

  private notifyReconnectState(serialNumber = this.autoReconnectSerial): void {
    if (!serialNumber) return;
    const state = this.getAutoReconnectState(serialNumber);
    if (this.lastReconnectState === state) return;
    this.lastReconnectState = state;
    for (const listener of this.reconnectListeners) {
      try { listener(serialNumber, state); } catch { /* An observer never owns BLE work. */ }
    }
  }

  private retryAfterSettlement(): void {
    if (!this.recoveryPending || this.connectionAttempts || !this.autoReconnectSerial) return;
    this.recoveryPending = false;
    if (!this.connectedDevices.size) this.retryAutoReconnect(this.autoReconnectSerial);
  }

  private terminalRecoveryError(error: unknown): boolean {
    const code = (error as { code?: string } | null)?.code;
    this.recoveryBlocked = code === 'cleanup_incomplete' || code === 'identity_mismatch' ||
      code === 'device_identity_mismatch' || code === 'ble_security_cleanup_failed' ||
      code === 'ble_security_firmware_required' || code === 'ble_security_required';
    return this.recoveryBlocked || code === 'ble_permission_required' || code === 'ble_pairing_rejected' ||
      code === 'ble_pairing_busy' || code === 'ble_pairing_failed' || code === 'ble_security_timeout' ||
      code === 'ble_security_unavailable' || code === 'ble_security_failed';
  }

  /** Reconsider a registered target after foregrounding. Never opt the caller into recovery. */
  retryAutoReconnect(serialNumber: string): void {
    if (this.getAutoReconnectState(serialNumber) !== 'waiting') return;
    if (!this.destroyed && !this.userDisconnected && !this.radioUnavailable &&
        !this.subscriptionCleanupFailure && !this.recoveryBlocked) {
      const background = backgroundBleOwners.get(this.client);
      const id = this.knownBleIds.get(serialNumber);
      if (this.connectionAttempts || this.reconnectInFlight.has(serialNumber)) {
        this.recoveryPending = true;
      } else if (!this.connectedDevices.size && id && background && background.canRecover?.() !== false) {
        this.startKnownReconnect({ id, serialNumber });
      } else {
        this.startAutoReconnectLoop(serialNumber);
      }
    }
    this.notifyReconnectState();
  }

  enableAutoReconnect(serialNumber: string): void {
    this.assertAlive();
    if (this.autoReconnectSerial && this.autoReconnectSerial !== serialNumber) this.disableAutoReconnect();
    this.autoReconnectSerial = serialNumber;
    this.autoReconnectEnabled = true;
    this.userDisconnected = false;
    const connected = this.findConnectedBySerial(serialNumber);
    if (connected) {
      backgroundBleOwners.get(this.client)?.setActive(true);
      this.ensureStatusWatchdog(connected);
      this.notifyReconnectState();
    } else {
      this.retryAutoReconnect(serialNumber);
    }
  }

  disableAutoReconnect(): void {
    const serialNumber = this.autoReconnectSerial;
    this.knownReconnect?.controller.abort();
    backgroundBleOwners.get(this.client)?.setActive(false);
    this.autoReconnectEnabled = false;
    this.recoveryPending = false;
    this.recoveryBlocked = false;
    this.autoReconnectSerial = null;
    this.userDisconnected = false;
    this.stopAutoReconnectLoop();
    this.notifyReconnectState(serialNumber);
    if (serialNumber && !this.findConnectedBySerial(serialNumber)) {
      const id = this.knownBleIds.get(serialNumber);
      if (id) this.statusCallbacks.delete(id);
    }
    const connected = serialNumber
      ? this.findConnectedBySerial(serialNumber)
      : null;
    if (connected && !this.statusCallbacks.has(connected.id)) {
      void this.removeOwned(this.statusSubscriptions, connected.id)
        .catch(() => undefined);
    }
  }

  /** Stop automatic retries and join submitted reconnect and subscription work. */
  async pauseAutoReconnect(): Promise<void> {
    this.disableAutoReconnect();
    await this.reconnectChain;
    await this.drainSubscriptionWork();
  }

  onCachedDeviceStateChanged(
    listener: (
      serialNumber: string,
      patch: { wifiStatus?: Partial<WiFiStatusInfo> | null },
      state: CachedDeviceState
    ) => void
  ): { remove: () => void } {
    this.cacheListeners.add(listener);
    return { remove: () => this.cacheListeners.delete(listener) };
  }

  destroy(): void {
    if (this.destroyed) return;
    this.destroyed = true;
    this.disconnectionSubscription.remove();
    this.radioSubscription?.remove();
    statusInterruptions.get(this.client)?.delete(this.onStatusInterrupted);
    this.disableAutoReconnect();
    this.stopScan();
    for (const [deviceId] of this.statusSubscriptions) {
      void this.removeOwned(this.statusSubscriptions, deviceId);
    }
    for (const [deviceId] of this.wifiStatusSubscriptions) {
      void this.removeOwned(this.wifiStatusSubscriptions, deviceId);
    }
    for (const [deviceId] of this.logSubscriptions) {
      this.observeLogRemoval(this.removeOwned(this.logSubscriptions, deviceId));
    }
    for (const [deviceId] of this.recordingStateSubscriptions) {
      void this.removeOwned(this.recordingStateSubscriptions, deviceId);
    }
    for (const connected of this.connectedDevices.values()) this.authorizations.get(connected)?.close();
    this.connectedDevices.clear();
    this.recordingStateCache.clear();
    this.recordingStatePending.clear();
    this.statusCallbacks.clear();
    this.cache.clear();
    this.cacheListeners.clear();
    this.reconnectListeners.clear();
    this.removeAllListeners();
  }

  private rememberConnected(device: ConnectedDevice): void {
    const previous = this.connectedDevices.get(device.id);
    if (previous !== device) {
      if (previous) this.authorizations.get(previous)?.close();
      this.authorizations.set(device, new ConnectionAuthorization(device.id));
      this.recordingStateCache.delete(device.id);
      this.recordingStatePending.delete(device.id);
    }
    this.connectedDevices.set(device.id, device);
    this.knownBleIds.set(device.serialNumber, device.id);
    if (this.autoReconnectEnabled && this.autoReconnectSerial === device.serialNumber) {
      this.stopAutoReconnectLoop();
      this.recoveryBlocked = false;
      backgroundBleOwners.get(this.client)?.setActive(true);
      if (!this.knownReconnect) this.notifyReconnectState();
    }
  }

  private ensureStatusWatchdog(device: ConnectedDevice, interruption?: unknown): Promise<BotaAsyncEventSubscription> {
    const existing = this.statusSubscriptions.get(device.id);
    if (existing) return existing;
    const controller = new AbortController();
    this.statusRetries.set(device.id, controller);
    const retry = backgroundBleOwners.get(this.client)?.waitForRetry;
    const wait = async (error: unknown) => {
      if (!retry || !this.autoReconnectEnabled || this.autoReconnectSerial !== device.serialNumber ||
          this.connectedDevices.get(device.id) !== device || controller.signal.aborted) throw error;
      const attempt = (this.statusFailures.get(device) ?? 0) + 1;
      this.statusFailures.set(device, attempt);
      await retry(error, attempt, controller.signal, true);
      if (!this.autoReconnectEnabled || this.autoReconnectSerial !== device.serialNumber) throw error;
    };
    const register = async () => {
      if (interruption !== undefined) await wait(interruption);
      while (!controller.signal.aborted && this.connectedDevices.get(device.id) === device) {
        try {
          return await this.client.devices.subscribeToStatus(status => {
            if (this.connectedDevices.get(device.id) !== device || controller.signal.aborted) return;
            this.statusFailures.delete(device);
            for (const callback of this.statusCallbacks.get(device.id) ?? []) callback(status);
            this.emit('deviceStatusUpdated', device.id, status);
          });
        } catch (error) { await wait(error); }
      }
      throw DeviceError.notConnected(device.id);
    };
    const subscription = this.trackSubscriptionWork(register());
    this.statusSubscriptions.set(device.id, subscription);
    void subscription.catch(() => {
      if (this.statusSubscriptions.get(device.id) === subscription) this.statusSubscriptions.delete(device.id);
    }).finally(() => {
      if (this.statusRetries.get(device.id) === controller) this.statusRetries.delete(device.id);
    });
    return subscription;
  }

  private handleNativeDisconnection(error?: Error): void {
    if (this.destroyed || this.userDisconnected) return;
    for (const device of this.connectedDevices.values()) {
      this.authorizations.get(device)?.close();
      this.connectedDevices.delete(device.id);
      this.recordingStateCache.delete(device.id);
      this.recordingStatePending.delete(device.id);
      const background = this.autoReconnectEnabled && this.autoReconnectSerial === device.serialNumber
        ? backgroundBleOwners.get(this.client) : undefined;
      if (!background) this.statusCallbacks.delete(device.id);
      void this.removeOwned(this.statusSubscriptions, device.id)
        .catch(() => undefined);
      void this.removeOwned(this.wifiStatusSubscriptions, device.id)
        .catch(() => undefined);
      this.observeLogRemoval(this.removeOwned(this.logSubscriptions, device.id));
      void this.removeOwned(this.recordingStateSubscriptions, device.id)
        .catch(() => undefined);
      // Reserve before notifying the app. A focused screen may call reconnect
      // synchronously from the disconnect event and must join the same request.
      // The link can drop again during status admission or a connected callback.
      if (this.knownReconnect?.serial === device.serialNumber) this.knownReconnect.controller.abort();
      this.retryAutoReconnect(device.serialNumber);
      this.emit('connectionStateChanged', device.id, 'disconnected');
      this.emit('deviceDisconnected', device.id, error);
    }
  }

  private startKnownReconnect(device: Pick<ConnectedDevice, 'id' | 'serialNumber'>): void {
    const owner = backgroundBleOwners.get(this.client);
    if (!owner) return;
    this.stopAutoReconnectLoop();
    this.knownReconnect?.controller.abort();
    const controller = new AbortController();
    const serial = device.serialNumber;
    const work = this.reconnectChain.then(async () => {
      await this.drainSubscriptionWork(true);
      if (controller.signal.aborted) throw DeviceError.notConnected(device.id);
      const connected = await owner.connect(serial, device.id, controller.signal);
      if (controller.signal.aborted || this.destroyed || connected.serialNumber !== serial || connected.id !== device.id) {
        await this.client.devices.disconnect();
        throw DeviceError.notConnected(device.id);
      }
      this.rememberConnected(connected);
      try {
        await this.ensureStatusWatchdog(connected);
        if (controller.signal.aborted || this.connectedDevices.get(device.id) !== connected) throw DeviceError.notConnected(device.id);
      } catch (error) {
        if (this.connectedDevices.get(device.id) === connected) {
          this.authorizations.get(connected)?.close();
          this.connectedDevices.delete(device.id);
          await this.removeOwned(this.statusSubscriptions, device.id);
          await this.client.devices.disconnect();
        }
        throw error;
      }
      this.emit('connectionStateChanged', connected.id, 'connected');
      this.emit('deviceConnected', connected);
      return connected;
    });
    this.knownReconnect = { serial, controller, work };
    this.reconnectChain = work.catch(error => {
      if (controller.signal.aborted) return;
      if (error instanceof BackgroundRetryUnavailable) this.startAutoReconnectLoop(serial);
      else this.terminalRecoveryError(error);
    }).finally(() => {
      if (this.knownReconnect?.controller === controller) this.knownReconnect = undefined;
      this.notifyReconnectState();
    });
  }

  private startAutoReconnectLoop(serial: string): void {
    const background = backgroundBleOwners.get(this.client);
    const eligible = () => this.autoReconnectEnabled && this.autoReconnectSerial === serial &&
      !this.destroyed && !this.userDisconnected && !this.radioUnavailable && !this.subscriptionCleanupFailure &&
      !this.findConnectedBySerial(serial) && background?.canScan?.() !== false;
    if (this.autoReconnectTimer || !eligible()) return;
    let attempting = false;
    const scheduled = () => this.autoReconnectTimer === timer && eligible();
    const controller = new AbortController();
    const attempt = async (initial = false): Promise<void> => {
      if (this.autoReconnectTimer !== timer || attempting || this.connectionAttempts) return;
      if (!eligible()) {
        this.stopAutoReconnectLoop();
        this.notifyReconnectState();
        return;
      }
      attempting = true;
      try {
        const options = { scanTimeout: 5_000, [automaticReconnect]: { initial, signal: controller.signal } };
        await this.queueReconnect(serial, options, scheduled);
      } catch (error) {
        if (this.autoReconnectTimer === timer && (this.terminalRecoveryError(error) || !eligible())) {
          this.stopAutoReconnectLoop();
          this.notifyReconnectState();
        }
      } finally {
        attempting = false;
      }
    };
    const timer = this.autoReconnectTimer = setInterval(() => void attempt(), 3_000);
    this.autoDiscovery = controller;
    void attempt(true);
  }

  private stopAutoReconnectLoop(): void {
    // Revoke discovery shortcuts. Pause still joins existing work.
    this.autoDiscovery?.abort();
    this.autoDiscovery = undefined;
    if (!this.autoReconnectTimer) return;
    clearInterval(this.autoReconnectTimer);
    this.autoReconnectTimer = null;
  }

  private findConnectedBySerial(serialNumber: string): ConnectedDevice | null {
    for (const device of this.connectedDevices.values()) {
      if (
        device.serialNumber === serialNumber &&
        device.connectionState === 'connected'
      ) {
        return device;
      }
    }
    return null;
  }

  private requireConnected(deviceId: string, serialNumber?: string): ConnectedDevice {
    const device = this.connectedDevices.get(deviceId);
    if (!device || device.connectionState !== 'connected' ||
        (serialNumber !== undefined && device.serialNumber !== serialNumber)) {
      throw DeviceError.notConnected(deviceId);
    }
    return device;
  }

  private authorization(device: ConnectedDevice): ConnectionAuthorization {
    const connected = this.requireConnected(device.id, device.serialNumber);
    const authorization = this.authorizations.get(connected);
    if (!authorization) throw DeviceError.notConnected(device.id);
    return authorization;
  }

  private withCommandGrant<T>(
    connected: ConnectedDevice, work: (attempt: AuthorizationAttempt, controls: OwnedCommandControls) => Promise<T>,
    signal?: AbortSignal, timing?: RecordingTiming, traceId?: string
  ): Promise<T> {
    const queued = timing?.begin('auth_queue');
    const pending = this.authorization(connected).run(attempt => {
      queued?.();
      const lease = grantControlLeases.get(this.client);
      if (lease) {
        const waiting = timing?.begin('gatt_lease');
        return lease(connected, attempt, controls => {
          waiting?.();
          return work(attempt, controls);
        }, traceId);
      }
      // Preserve manual operations on older native adapters without a compound GATT lease.
      const controls = this.client.controls;
      return work(attempt, {
        nonce: () => controls.readAuthNonce(connected),
        record: (action, grant) => action === 'start'
          ? controls.requestStartRecording(connected, grant) : controls.requestStopRecording(connected, grant),
        relay: envelope => controls.deliverCloudCommandEnvelope(connected, envelope),
      });
    }, signal);
    if (timing) void pending.catch(error => timing.fail(error));
    return pending;
  }

  private async transitionRecording(
    device: ConnectedDevice, recordingUuid: string, fetchGrant: RecordingGrantFetcher, action: 'pause' | 'resume',
    assertCurrent?: () => void
  ): Promise<RecordingTransitionResult> {
    if (this.requireConnected(device.id, device.serialNumber) !== device) throw DeviceError.notConnected(device.id);
    if (!/^[0-9a-f]{32}$/.test(recordingUuid) || /^0+$/.test(recordingUuid)) {
      return { success: false, error: 'invalid_recording_uuid' };
    }
    const source = action === 'pause' ? 'recording' : 'paused';
    const target = action === 'pause' ? 'paused' : 'recording';
    const matches = (activity: RecordingActivity | null, state: RecordingActivity['state']):
      activity is RecordingActivity & { mediaDurationMs: number } =>
      !!activity?.pauseSupported && activity.mediaDurationMs !== null &&
      activity.recordingUuid === recordingUuid && activity.state === state;
    const timing = RecordingTiming.from(fetchGrant);
    return this.withCommandGrant<RecordingTransitionResult>(device, async (attempt, controls) => {
      const transitions = controls.transitions;
      if (!transitions) return { success: false, error: 'unsupported_capability' };
      const check = () => {
        attempt.check();
        if (this.requireConnected(device.id, device.serialNumber) !== device) throw DeviceError.notConnected(device.id);
        // TypeScript allows an async function where a void callback is expected.
        // The final binding check must finish in the same turn as the BLE write.
        const checked: unknown = assertCurrent?.();
        if (checked && typeof (checked as PromiseLike<unknown>).then === 'function') {
          void Promise.resolve(checked).catch(() => undefined);
          throw new TypeError('The recording binding check must be synchronous');
        }
      };
      const validClock = (previous: number, next: number) =>
        action === 'resume' ? next === previous : next >= previous;
      let rejected: { nonce: string; grant: string; duration: number } | undefined;
      for (;;) {
        check();
        const before = await timed(timing, 'activity_before', () => transitions.activity());
        if (!before?.pauseSupported) return { success: false, error: 'unsupported_capability' };
        if (!matches(before, source) || (rejected && !validClock(rejected.duration, before.mediaDurationMs))) {
          return { success: false, error: 'invalid_state' };
        }
        const nonce = await timed(timing, 'nonce_read', () => controls.nonce(check));
        if (!nonce || !/^[0-9a-f]{32}$/i.test(nonce) || /^0+$/.test(nonce) || nonce.toLowerCase() === rejected?.nonce) {
          return { success: false, error: 'invalid_nonce' };
        }
        check();
        const grant = await attempt.fetch(() => fetchGrant(nonce, attempt.signal));
        // The codec requires canonical Base64. A 171-byte recording grant has 228 characters.
        if (grant === rejected?.grant || !/^[A-Za-z0-9+/]{228}$/.test(grant)) {
          return { success: false, error: 'invalid_grant' };
        }
        check();
        const authorized = await timed(timing, 'activity_authorized', () => transitions.activity());
        if (!matches(authorized, source) || !validClock(before.mediaDurationMs, authorized.mediaDurationMs)) {
          return { success: false, error: 'invalid_state' };
        }
        const result = await attempt.submit(() => transitions.send(action, grant, check, timing));
        if (!result.success) {
          if (!assertCurrent || rejected || !result.rejectedGrant) {
            return { success: false, error: result.error ?? 'unknown_error' };
          }
          rejected = { nonce: nonce.toLowerCase(), grant, duration: authorized.mediaDurationMs };
          attempt.renewAfterRejection();
          if (timing) timing.attempt++;
          continue;
        }
        const activity = await timed(timing, 'activity_confirm', () => transitions.activity());
        if (!matches(activity, target) || activity.mediaDurationMs < authorized.mediaDurationMs) {
          return { success: false, error: 'unconfirmed_transition' };
        }
        return { success: true, activity };
      }
    }, undefined, timing, recordingTrace(fetchGrant));
  }

  private recordingWithGrant(
    device: ConnectedDevice,
    grantOrFetcher: string | RecordingGrantFetcher,
    command: 'start' | 'stop'
  ): Promise<{ success: boolean; error?: string }> {
    const connected = this.requireConnected(device.id, device.serialNumber);
    // Legacy callers may supply an equivalent descriptor. A known retired handle
    // must never authorize a write to a replacement physical link with the same ID.
    if (device !== connected && this.authorizations.has(device)) throw DeviceError.notConnected(device.id);
    const timing = RecordingTiming.from(grantOrFetcher);
    const operation = this.withCommandGrant(connected, async (attempt, controls) => {
      controls.assertRecordingWriteReady?.();
      let grantBlob: string;
      if (typeof grantOrFetcher === 'string') grantBlob = grantOrFetcher;
      else {
        const nonce = await timed(timing, 'nonce_read', () => controls.nonce()).catch(() => null);
        grantBlob = await attempt.fetch(() => grantOrFetcher(nonce, attempt.signal));
      }
      return attempt.submit(() => controls.record(command, grantBlob, timing));
    }, undefined, timing, recordingTrace(grantOrFetcher));
    // Register immediately so reads started alongside the command observe its result.
    void this.refreshRecordingState(connected, operation.then(result => result.success));
    return operation;
  }

  private refreshRecordingState(
    device: ConnectedDevice,
    ready: Promise<boolean>
  ): Promise<RecordingState> {
    const previous = this.cachedRecordingState(device.id);
    const isCurrent = () => this.connectedDevices.get(device.id) === device
      && this.recordingStatePending.get(device.id) === pending;
    const pending: Promise<RecordingState> = ready.then(async shouldRead => {
      if (!shouldRead || !isCurrent()) return previous;
      const state = await this.client.controls.readRecordingState(device);
      if (!isCurrent()) return previous;
      this.recordingStateCache.set(device.id, state);
      return state;
    }).catch(() => previous).finally(() => {
      if (this.recordingStatePending.get(device.id) === pending) {
        this.recordingStatePending.delete(device.id);
      }
    });
    this.recordingStatePending.set(device.id, pending);
    return pending;
  }

  private cachedRecordingState(deviceId: string): RecordingState {
    return this.recordingStateCache.get(deviceId) ?? {
      active: false,
      initiatedBy: 'local',
    };
  }

  private replaceOwned(
    owner: Map<string, Promise<BotaAsyncEventSubscription>>,
    deviceId: string,
    next: Promise<BotaAsyncEventSubscription>
  ): Promise<BotaAsyncEventSubscription> {
    this.trackSubscriptionWork(next);
    const removal = this.removeOwned(owner, deviceId);
    if (owner === this.logSubscriptions) this.observeLogRemoval(removal);
    else void removal;
    owner.set(deviceId, next);
    void next.catch(() => {
      if (owner.get(deviceId) === next) owner.delete(deviceId);
    });
    return next;
  }

  private removeExpected(
    owner: Map<string, Promise<BotaAsyncEventSubscription>>,
    deviceId: string,
    expected: Promise<BotaAsyncEventSubscription>
  ): Promise<void> {
    if (owner.get(deviceId) !== expected) return Promise.resolve();
    owner.delete(deviceId);
    return this.removeSubscription(expected);
  }

  private removeOwned(
    owner: Map<string, Promise<BotaAsyncEventSubscription>>,
    deviceId: string
  ): Promise<void> {
    const subscription = owner.get(deviceId);
    if (!subscription) return Promise.resolve();
    owner.delete(deviceId);
    if (owner === this.statusSubscriptions) this.statusRetries.get(deviceId)?.abort();
    return this.removeSubscription(subscription);
  }

  private removeSubscription(subscription: Promise<BotaAsyncEventSubscription>): Promise<void> {
    return this.trackSubscriptionWork((async () => {
      // A failed registration produced no subscription to release.
      const owned = await subscription.catch(() => undefined);
      if (!owned) return;
      try {
        await owned.remove();
      } catch (error) {
        // A failed removal leaves ownership uncertain even after its Promise settles.
        this.subscriptionCleanupFailure ??= { error };
        throw error;
      }
    })());
  }

  private trackSubscriptionWork<T>(work: Promise<T>): Promise<T> {
    this.subscriptionWork.add(work);
    void work.then(
      () => { this.subscriptionWork.delete(work); },
      () => { this.subscriptionWork.delete(work); }
    );
    return work;
  }

  private async drainSubscriptionWork(linkLost = false): Promise<void> {
    let failure: { error: unknown } | undefined;
    while (this.subscriptionWork.size) {
      const settled = await Promise.allSettled([...this.subscriptionWork]);
      for (const result of settled) {
        if (result.status === 'rejected') failure ??= { error: result.reason };
      }
    }
    // Join every submitted lifecycle before reporting a failure to the caller.
    if (this.subscriptionCleanupFailure) throw this.subscriptionCleanupFailure.error;
    if (failure && !linkLost) throw failure.error;
  }

  private observeLogRemoval(removal: Promise<void>): void {
    void removal.catch(error => logger.error('Failed to remove device log subscription', asError(error)));
  }

  private assertAlive(): void {
    if (this.destroyed) throw new Error('DeviceManager has been destroyed');
  }
}

const idempotentRemoval = (remove: () => void): (() => void) => {
  let removed = false;
  return () => {
    if (removed) return;
    removed = true;
    remove();
  };
};

const mergeWiFiStatus = (
  previous: WiFiStatusInfo | undefined,
  patch: Partial<WiFiStatusInfo> | null | undefined
): WiFiStatusInfo | undefined => {
  if (patch === undefined) return previous;
  if (patch === null) return undefined;
  return {
    status: patch.status ?? previous?.status ?? 'idle',
    ...(patch.signalStrength ?? previous?.signalStrength) === undefined
      ? {}
      : { signalStrength: patch.signalStrength ?? previous?.signalStrength },
    ...(patch.ssid ?? previous?.ssid) === undefined
      ? {}
      : { ssid: patch.ssid ?? previous?.ssid },
    ...(patch.lastError ?? previous?.lastError) === undefined
      ? {}
      : { lastError: patch.lastError ?? previous?.lastError },
  };
};

const asError = (error: unknown): Error =>
  error instanceof Error ? error : new Error(String(error));

const environmentCode = (environment: Environment): number => {
  switch (environment) {
    case 'development': return 0;
    case 'production': return 1;
    case 'gamma': return 2;
  }
};

const nativeProtocolStatus = (error: unknown): number | undefined => {
  if (!error || typeof error !== 'object') return undefined;
  const direct = Reflect.get(error, 'protocolStatus');
  if (typeof direct === 'number') return direct;
  const userInfo = Reflect.get(error, 'userInfo');
  if (!userInfo || typeof userInfo !== 'object') return undefined;
  const nested = Reflect.get(userInfo, 'protocolStatus');
  return typeof nested === 'number' ? nested : undefined;
};

const isAlreadyPaired = (error: unknown): boolean =>
  (error instanceof ProvisioningError && error.code === 'ALREADY_PAIRED') ||
  nativeProtocolStatus(error) === 4;

const provisioningError = (
  error: unknown,
  deviceId: string
): Error => {
  if (error instanceof ProvisioningError) return error;
  switch (nativeProtocolStatus(error)) {
    case 1: return ProvisioningError.invalidToken(deviceId);
    case 2: return ProvisioningError.storageError(deviceId);
    case 3: return ProvisioningError.chunkError(deviceId);
    case 4: return ProvisioningError.alreadyPaired(deviceId);
    default: return asError(error);
  }
};

let compatibilityResetSequence = 0;

const nextCompatibilityResetCommandId = (): string => {
  compatibilityResetSequence += 1;
  return `rn-reset-${Date.now().toString(36)}-${compatibilityResetSequence.toString(36)}`;
};

const factoryResetRejection = (
  error: unknown
): Extract<BleFactoryResetResult, { success: false }> | undefined => {
  switch (nativeProtocolStatus(error)) {
    case 1: return { success: false, error: 'invalid_token' };
    case 2: return { success: false, error: 'storage_error' };
    case 3: return { success: false, error: 'chunk_error' };
    case 4: return { success: false, error: 'already_paired' };
    case 5:
      if (error instanceof Error && Reflect.get(error, 'operation') === 'factory_reset' &&
          Reflect.get(error, 'code') === 'device_busy') {
        return { success: false, error: 'device_busy' };
      }
      return undefined;
    default: return undefined;
  }
};
