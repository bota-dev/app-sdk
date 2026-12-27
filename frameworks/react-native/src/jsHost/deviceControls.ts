import type { SavedWiFiCapabilities, SavedWiFiResult, SavedWiFiTarget } from '../models/Device';
import type { RecordingActivity, RecordingActivityListener } from '../recordingActivity';
import { timed, type RecordingTiming } from '../managers/recordingTiming';
import type { NativeConnectedDevice } from '../specs/NativeBotaDeviceSDK';
import { normalizeConnectedDeviceType } from '../deviceModel';
import { JsUploadContextExchange } from './encryptedUploadV2';
import type {
  BotaJsHostPorts, GattAddress, JsGattValue, JsHostContext, JsHostSubscription,
  JsValue, RawJsCoreFactory,
} from './contracts';

declare const performance: { now(): number };

function isRecordingSnapshotLength(length: number): boolean {
  return length === 18 || length === 22 || length === 23;
}

export interface TransferWiFiRequest {
  readonly action: 'set' | 'disconnect' | 'list_saved' | 'forget';
  readonly ssid?: string;
  readonly password?: string;
  readonly useSaved?: boolean;
  readonly target?: SavedWiFiTarget;
  readonly bindingGeneration: number;
}
export type TransferWiFiAuthorize = (version: 2 | 3, nonce: string, signal: AbortSignal) => Promise<unknown>;

export interface JsControlConnection {
  readonly device: NativeConnectedDevice;
  /** Changes on every physical connection, including reconnects to the same serial. */
  readonly generation: string;
}

/** Authenticated host metadata for an exact current device binding, never an advertisement hint. */
export interface BoundDeviceModelHint {
  readonly serialNumber: string;
  readonly model: string;
  readonly bindingGeneration: number;
}
export type ResolveBoundDeviceModel = (serialNumber: string, context: JsHostContext) =>
  BoundDeviceModelHint | null | Promise<BoundDeviceModelHint | null>;

export interface JsDeviceControlsOptions {
  readonly ports: Pick<BotaJsHostPorts, 'ble' | 'persistence' | 'signal' | 'checkScope' | 'randomBytes'>;
  readonly core: Pick<RawJsCoreFactory, 'codec'>;
  readonly connection: () => JsControlConnection | null;
  readonly emit: (event: string, value: unknown) => void;
  /** The executor's ordered GATT lane, shared with active workflows. */
  readonly gatt: <T>(context: JsHostContext, body: () => Promise<T>) => Promise<T>;
  /** Retains the shared owner when a submitted STOP or unsubscribe cannot be confirmed. */
  readonly onStatusInterrupted?: (id: string, error: unknown) => void;
  readonly onCleanupFailure?: (error: unknown, context?: JsHostContext) => void;
  /** The host verifies authenticated account/project/current-binding authority and scope. */
  readonly resolveBoundDeviceModel?: ResolveBoundDeviceModel;
}

interface RecordingListener {
  value: (value: JsGattValue) => void;
  error: (error: unknown) => void;
}

interface Observer {
  readonly connection: JsControlConnection;
  readonly context: JsHostContext;
  readonly subscription: JsHostSubscription;
  readonly decoderId?: string;
  closing: boolean;
  cleanup: Promise<void> | null;
  releaseSignal: () => void;
  cleanupFailed: boolean;
}

const UPDATE_OPERATIONS = {
  startStatusUpdates: ['status', 'SERVICE_BOTA_CONTROL', 'CHAR_DEVICE_STATUS',
    'decodeDeviceStatus', 'onDeviceStatusUpdated'],
  startRecordingStateUpdates: ['recording', 'SERVICE_BOTA_CONTROL', 'CHAR_RECORDING_STATUS',
    'decodeRecordingState', 'onRecordingStateUpdated'],
  startWiFiStatusUpdates: ['wifi', 'SERVICE_BOTA_WIFI_CONFIG', 'CHAR_WIFI_STATUS',
    'decodeWiFiStatusEvent', 'onWiFiStatusUpdated'],
} as const;

const PASSIVE_STOPS: Readonly<Record<string, string>> = {
  stopStatusUpdates: 'status', stopRecordingStateUpdates: 'recording', stopWiFiStatusUpdates: 'wifi',
};

/** BLE integration only. Packet formats and Bota response policy are supplied by Rust. */
export class JsDeviceControls {
  private recordingMonitor?: {
    generation: string;
    listeners: Set<RecordingListener>;
    subscription: JsHostSubscription;
  };
  private radioAttempt?: { operationId: string; disabled: boolean };
  transferRadio(operationId: string) {
    if (this.radioAttempt?.operationId !== operationId) this.radioAttempt = { operationId, disabled: false };
    return this.radioAttempt;
  }
  private lastActivity?: { generation: string; value: RecordingActivity };
  private pauseCapability?: { generation: string; supported: boolean };
  private recordingFormat?: { generation: string; value: 'legacy' | 'selected' | 'uncertain' };
  private savedCapabilities?: { generation: string; value: SavedWiFiCapabilities };
  private savedSnapshot?: {
    generation: string; binding: number; snapshotId: string; allowed: Map<number, string>;
  };
  private uncertainRecordingReceipt?: string;
  // Scan notifications have no request ID. Only a new physical link can
  // distinguish a new scan from a late result of an abandoned command.
  private uncertainWifiScan?: string;
  private readonly metadata: Record<string, JsValue>;
  private readonly observers = new Map<string, Observer>();
  private readonly operations = new Set<AbortController>();
  private tail: Promise<unknown> = Promise.resolve();
  private closed = false;
  private closePromise: Promise<void> | null = null;
  private ownershipUncertain = false;
  private poisonedError: unknown;
  private readonly failedRemovals = new Map<JsHostSubscription, JsHostContext>();
  private readonly namespace: string;
  private readonly scopeSignal?: AbortSignal;
  private readonly scopeCheck?: () => void;
  private scopeInvalidated = false;
  private readonly invalidateScope = () => {
    this.scopeInvalidated = true;
    void this.close().catch(error => this.markCleanupFailure(error));
  };

  constructor(private readonly options: JsDeviceControlsOptions) {
    this.metadata = record(options.core.codec('protocolMetadata', {}));
    this.namespace = options.ports.persistence.namespace;
    this.scopeSignal = options.ports.signal;
    this.scopeCheck = options.ports.checkScope;
    this.scopeSignal?.addEventListener('abort', this.invalidateScope, { once: true });
    if (this.scopeSignal?.aborted) this.invalidateScope();
  }

  /** Run within the executor's direct lease so workflows share the same owner. */
  execute(operation: string, args: readonly unknown[], context: JsHostContext, timing?: RecordingTiming, radio = false): Promise<unknown> {
    if (this.ownershipUncertain) return Promise.reject(this.poisonedError);
    if (this.closed) return Promise.reject(controlError('cancelled', operation));
    const controller = new AbortController();
    const abort = () => controller.abort();
    context.signal.addEventListener('abort', abort, { once: true });
    if (context.signal.aborted) abort();
    this.operations.add(controller);
    const local = { ...context, signal: controller.signal };
    const task = this.tail.catch(() => undefined).then(async () => {
      if (this.ownershipUncertain) throw this.poisonedError;
      throwIfAborted(local);
      try { return await this.perform(operation, args, local, timing, radio); }
      catch (error) {
        const e = error as { attErrorCode?: number; code?: string };
        if (radio && (e?.attErrorCode === 0x81 || e?.code === 'characteristic_not_found' || e?.code === 'service_not_found')) {
          throw controlError('wifi_radio_conflict', operation);
        }
        throw error;
      }
    });
    this.tail = task;
    return task.finally(() => {
      const observer = [...this.observers.values()].find(owner => owner.context.signal === controller.signal);
      const release = () => {
        this.operations.delete(controller);
        context.signal.removeEventListener('abort', abort);
      };
      if (observer) observer.releaseSignal = release;
      else release();
    });
  }

  /** Retire an existing notification handle without submitting a device command. */
  releasePassiveObserver(operation: string): Promise<void> | undefined {
    const key = PASSIVE_STOPS[operation];
    if (!key) return undefined;
    const owner = this.observers.get(key);
    // Capture the handle before waiting. Disconnect, replacement and destroy join
    // this same tail, so a delayed removal cannot act on a new connection's watch.
    const removal = this.tail.catch(() => undefined).then(async () => {
      if (this.ownershipUncertain) throw this.poisonedError;
      if (owner) await this.closeObserver(key, owner);
    });
    this.tail = removal;
    return removal;
  }

  close(context?: JsHostContext): Promise<void> {
    if (this.closePromise) return this.closePromise;
    this.closed = true;
    this.savedSnapshot = undefined;
    this.savedCapabilities = undefined;
    this.scopeSignal?.removeEventListener('abort', this.invalidateScope);
    const observers = [...this.observers];
    // Preserve the captured owners until the current close lease can issue STOP.
    for (const [, owner] of observers) owner.closing = true;
    for (const controller of this.operations) controller.abort();
    this.closePromise = this.tail.catch(() => undefined).then(async () => {
      const observerSubscriptions = new Set(observers.map(([, owner]) => owner.subscription));
      const pendingRemovals = [...this.failedRemovals].filter(([subscription]) => !observerSubscriptions.has(subscription));
      let failed = false;
      let failure: unknown;
      for (const [key, owner] of observers) {
        if (owner.cleanupFailed) { owner.cleanup = null; owner.cleanupFailed = false; }
        try { await this.closeObserver(key, owner, context); }
        catch (error) { if (!failed) failure = error; failed = true; }
      }
      for (const [subscription, priorContext] of pendingRemovals) {
        try { await this.removeSubscription(subscription, context ?? priorContext); }
        catch (error) { if (!failed) failure = error; failed = true; }
      }
      if (failed) throw failure;
    });
    return this.closePromise;
  }

  private async perform(operation: string, args: readonly unknown[], context: JsHostContext, timing?: RecordingTiming, radio = false): Promise<unknown> {
    if (['readRegulatoryCapabilities', 'readRegulatoryStatus', 'readRegulatoryChallenge', 'applyRegulatoryConfiguration'].includes(operation)) {
      throw controlError('unsupported_capability', operation);
    }
    const stopKey = operation === 'stopDeviceLogs' ? 'logs' : PASSIVE_STOPS[operation];
    if (stopKey) {
      const observer = this.observers.get(stopKey);
      if (observer) await this.closeObserver(stopKey, observer, context);
      return;
    }
    const connection = this.capture(args[0], context);
    if (operation === 'signFactoryChallenge' || operation === 'writeDeviceCertificateWithReceipt') {
      await this.factoryPhase(connection, context, this.numberMetadata('operationTimeoutMs'),
        (owner, check) => this.verifySerial(connection, owner, check));
    } else {
      await this.verifySerial(connection, context);
    }
    const update = UPDATE_OPERATIONS[operation as keyof typeof UPDATE_OPERATIONS];
    if (update) {
      const [key, service, characteristic, decoder, event] = update;
      if (key === 'recording') await this.ensureRecordingFormat(connection, context);
      await this.startObserver(key, service, characteristic, decoder, event, connection, context);
      return;
    }
    switch (operation) {
      case 'deliverCloudCommandEnvelope':
        return this.deliverCloudCommandEnvelope(args[1], connection, context);
      case 'applyCountryConfiguration':
        return this.applyCountryConfiguration(args[1], connection, context);
      case 'readStatus':
        return this.decodeRead('decodeDeviceStatus', 'SERVICE_BOTA_CONTROL', 'CHAR_DEVICE_STATUS', connection, context,
          { timestampMs: Date.now() });
      case 'readConnectionSettings':
        return this.decodeRead('decodeConnectionSettings', 'SERVICE_BOTA_PROVISIONING', 'CHAR_DEVICE_SETTINGS', connection, context);
      case 'writeConnectionSettings': {
        this.requireOwner(connection, context);
        const lookup = this.options.resolveBoundDeviceModel;
        const boundModel = radio && lookup
          ? await this.networkPhase(connection, context, async local => lookup(connection.device.serialNumber, local))
          : await lookup?.(connection.device.serialNumber, context);
        this.requireOwner(connection, context);
        const request = {
          settings: json(args[1]), model: connection.device.deviceType, serialNumber: connection.device.serialNumber,
          ...(boundModel == null ? {} : { boundModel: json(boundModel) }),
        };
        if (radio) return this.writeTransferToggle(request, connection, context);
        const encoded = bytes(this.codec('encodeConnectionSettings', request));
        return this.writeBytes(encoded, 'SERVICE_BOTA_PROVISIONING', 'CHAR_DEVICE_SETTINGS', connection, context);
      }
      case 'isProvisioned':
        return this.decodeRead('decodeProvisioningState', 'SERVICE_BOTA_PROVISIONING', 'CHAR_PAIRING_STATE', connection, context);
      case 'readPublicKey':
        return this.decodeRead('decodeHex', 'SERVICE_BOTA_AUTH', 'CHAR_PK_D', connection, context, { length: 64 });
      case 'readAuthNonce':
        return this.decodeRead('decodeHex', 'SERVICE_BOTA_AUTH', 'CHAR_AUTH_NONCE', connection, context,
          { length: 16 }, args[1] as (() => void) | undefined);
      case 'readIdentity': {
        const serialNumber = await this.decodeRead('decodeText', 'SERVICE_DEVICE_INFO', 'CHAR_SERIAL_NUMBER', connection, context, { required: true });
        const deviceType = await this.decodeRead('decodeText', 'SERVICE_DEVICE_INFO', 'CHAR_MODEL_NUMBER', connection, context, { required: true });
        const firmwareVersion = await this.decodeRead('decodeText', 'SERVICE_DEVICE_INFO', 'CHAR_FIRMWARE_REVISION', connection, context, { required: true });
        const hardwareRevision = await this.decodeRead('decodeText', 'SERVICE_DEVICE_INFO', 'CHAR_HARDWARE_REVISION', connection, context, { required: false });
        return { serialNumber, deviceType: normalizeConnectedDeviceType(String(deviceType)), firmwareVersion, hardwareRevision };
      }
      case 'setApiEndpoint':
        return this.writeEncoded('encodeApiEndpoint', { environment: json(args[1]) },
          'SERVICE_BOTA_PROVISIONING', 'CHAR_API_ENDPOINT', connection, context);
      case 'signFactoryChallenge':
        return this.signFactoryChallenge(args[1], connection, context);
      case 'writeDeviceCertificateWithReceipt':
        return this.installCertificate(args[1], args[2], connection, context);
      case 'deliverCertificate': {
        const chunks = array(this.codec('encodeCertificateChunks', {
          certificatePem: json(args[1]), privateKeyPem: json(args[2]), mtu: connection.device.mtu,
        }));
        for (const chunk of chunks) await this.writeBytes(bytes(chunk),
          'SERVICE_BOTA_AUTH', 'CHAR_DEVICE_CERT', connection, context);
        return;
      }
      case 'deliverBackendPublicKey':
        return this.writeEncoded('encodeBackendPublicKey', { publicKeyHex: json(args[1]) },
          'SERVICE_BOTA_AUTH', 'CHAR_BACKEND_PUBKEY', connection, context);
      case 'writeGrant':
        return this.writeEncoded('encodeGrant', { grantBlob: json(args[1]), capacity: this.capacity(connection) },
          'SERVICE_BOTA_CONTROL', 'CHAR_DEVICE_COMMAND', connection, context);
      case 'syncTime': {
        const now = new Date();
        return this.writeEncoded('encodeTimeSync', { epochMilliseconds: String(now.getTime()),
          timezoneOffsetMinutes: -now.getTimezoneOffset() },
        'SERVICE_BOTA_CONTROL', 'CHAR_TIME_SYNC', connection, context);
      }
      case 'readRecordingActivity':
        return this.readActivity(connection, context, args[1] as (() => boolean) | undefined);
      case 'subscribeToRecordingActivity':
        return this.watchActivity(connection, context, args[1] as RecordingActivityListener,
          args[2] as (current: () => boolean) => Promise<RecordingActivity | null>, args[3] as () => boolean);
      case 'readRecordingState': {
        const frame = await this.readRecordingSnapshot(connection, context);
        const state = frame && this.codec('decodeRecordingState', { bytes: frame });
        if (!state) throw controlError('invalid_response', operation);
        return state;
      }
      case 'readFindChallenge':
        return this.decodeRead('decodeHex', 'SERVICE_BOTA_FIND', 'CHAR_FIND_CHALLENGE', connection, context, { length: 16 });
      case 'readFindBindingChallenge':
        return this.decodeRead('decodeHex', 'SERVICE_BOTA_FIND', 'CHAR_FIND_BINDING_CHALLENGE', connection, context, { length: 16 });
      case 'confirmFindBinding': {
        const confirmation = bytes(this.codec('encodeFindBinding', { grantBlob: json(args[1]), capacity: this.capacity(connection) }));
        try {
          await this.writeBytes(confirmation, 'SERVICE_BOTA_FIND', 'CHAR_FIND_BINDING_CONFIRM', connection, context);
          return await this.decodeRead('decodeFindBindingAck', 'SERVICE_BOTA_FIND', 'CHAR_FIND_BINDING_ACK', connection, context);
        } finally { confirmation.fill(0); }
      }
      case 'readFindCapabilities':
        return this.decodeRead('decodeFindCapabilities', 'SERVICE_BOTA_FIND', 'CHAR_FIND_CAPABILITIES', connection, context);
      case 'readFindStatus':
        return this.decodeRead('decodeFindStatus', 'SERVICE_BOTA_FIND', 'CHAR_FIND_STATUS', connection, context);
      case 'requestFindDevice': {
        const request = record(json(args[1]));
        const command = bytes(this.codec('encodeFindControl', { action: request.action!,
          durationSeconds: request.durationSeconds!, requestId: request.requestId!, protocolVersion: request.protocolVersion ?? 1 }));
        const grant = bytes(this.codec('encodeFindGrant', { grantBlob: request.grantBlob!, capacity: this.capacity(connection) }));
        try {
          const capability = record(await this.decodeRead('decodeFindCapabilities', 'SERVICE_BOTA_FIND',
            'CHAR_FIND_CAPABILITIES', connection, context));
          if (capability.supported !== true || (capability.protocolVersion !== undefined && capability.protocolVersion !== (request.protocolVersion ?? 1))) throw controlError('unsupported_capability', context.operation);
          return await this.withResult('SERVICE_BOTA_FIND', 'CHAR_FIND_STATUS', connection, context,
            value => this.codec('decodeFindStatus', { bytes: publicBytes(value), requestId: request.requestId! }),
            async beginResults => {
              await this.writeBytes(grant, 'SERVICE_BOTA_FIND', 'CHAR_FIND_GRANT', connection, context);
              beginResults();
              await this.writeBytes(command, 'SERVICE_BOTA_FIND', 'CHAR_FIND_CONTROL', connection, context);
            }, this.numberMetadata('findAckTimeoutMs'));
        } finally { command.fill(0); grant.fill(0); }
      }
      // Reached only through the manager's compound authorization lease.
      case 'requestPauseRecording':
      case 'requestResumeRecording':
        return this.recordingControl(operation === 'requestPauseRecording' ? 'pause' : 'resume', args[1], connection, context,
          timing, args[2] as (() => void) | undefined);
      case 'requestStartRecording':
      case 'requestStopRecording':
        return this.recordingControl(operation === 'requestStartRecording' ? 'start' : 'stop', args[1], connection, context, timing);
      case 'transferWiFi': {
        if (!radio) throw controlError('operation_in_progress', operation);
        const req = args[1] as TransferWiFiRequest;
        const authorize = args[2] as TransferWiFiAuthorize;
        const validate = args[3] as () => void;
        const management = req.action === 'list_saved' || req.action === 'forget' ? req.action : undefined;
        if (!['set', 'disconnect', 'list_saved', 'forget'].includes(req.action) ||
            !Number.isSafeInteger(req.bindingGeneration) || req.bindingGeneration < 1 ||
            (req.action === 'set' ? !req.ssid : !!(req.ssid || req.password || req.useSaved)) ||
            (req.action === 'forget') !== !!req.target || (req.useSaved && req.password)) {
          throw controlError('invalid_input', operation);
        }
        validate();
        // A deletion may also disconnect the active network. Require both permissions.
        const mask = req.action === 'forget' ? 24 : management ? 16 : 8;
        const sequence = await this.requireRadio(mask, connection, context);
        const version = await this.readWiFiProvisioningVersion(connection, context);
        if (version !== 2 && version !== 3) throw controlError('unsupported_capability', operation);
        const nonce = await this.decodeRead('decodeHex', 'SERVICE_BOTA_AUTH', 'CHAR_AUTH_NONCE', connection, context, { length: 16 });
        if (typeof nonce !== 'string' || !/^(?!0{32}$)[a-f0-9]{32}$/.test(nonce)) throw controlError('invalid_input', operation);
        const grant = await this.networkPhase(connection, context, local => {
          validate();
          return authorize(version, nonce, local.signal);
        });
        validate();
        const wire = JSON.stringify(grant);
        const auth = record(JSON.parse(wire));
        if (auth.action !== req.action || auth.authNonce !== nonce || auth.serialNumber !== connection.device.serialNumber ||
            auth.bindingGeneration !== req.bindingGeneration) throw controlError('identity_mismatch', operation);
        return this.configureWiFi(req.ssid ?? '', req.password ?? '', wire, connection, context, {
          management, useSaved: req.useSaved, target: req.target, radio: true,
          reservation: { mask, sequence, version, nonce, validate },
        });
      }
      case 'configureSecureWiFi':
      case 'configureWiFi':
        return this.configureWiFi(json(args[1]), json(args[2]), json(args[3]), connection, context, { radio });
      case 'connectSavedWiFi':
        return this.configureWiFi(json(args[1]), '', json(args[2]), connection, context, { radio, useSaved: true });
      case 'disconnectWiFi':
        return this.configureWiFi('', '', undefined, connection, context);
      case 'readSavedWiFiCapabilities':
        if (radio) await this.requireRadio(16, connection, context);
        return this.probeSavedWiFi(connection, context);
      case 'listSavedWiFi':
        return this.configureWiFi('', '', json(args[1]), connection, context, { management: 'list_saved' });
      case 'forgetWiFi':
        return this.configureWiFi('', '', json(args[2]), connection, context, { management: 'forget', target: args[1] as SavedWiFiTarget });
      case 'readWiFiProvisioningVersion':
        return this.readWiFiProvisioningVersion(connection, context);
      case 'readWiFiStatus':
        return this.decodeRead('decodeWiFiStatus', 'SERVICE_BOTA_WIFI_CONFIG', 'CHAR_WIFI_STATUS', connection, context);
      case 'scanWiFiNetworks':
        if (this.uncertainWifiScan === connection.generation) throw controlError('unconfirmed_transition', context.operation);
        if (radio) {
          await this.requireRadio(2, connection, context);
          return this.factoryPhase(connection, context, 15000, local => this.scanWiFi(connection, local));
        }
        return this.scanWiFi(connection, context);
      case 'startDeviceLogs':
        return this.startLogs(connection, context);
      case 'readDiagnosticEvents':
        return this.readDiagnostics(connection, context);
      case 'acknowledgeDiagnosticEvents':
        return this.acknowledgeDiagnostics(args[1], connection, context);
      default:
        throw controlError('unsupported_capability', operation);
    }
  }

  private capture(requested: unknown, context: JsHostContext): JsControlConnection {
    const current = this.options.connection();
    if (!current) throw controlError('not_connected', context.operation);
    if (requested !== undefined) {
      if (typeof requested !== 'object' || !requested
        || (requested as NativeConnectedDevice).id !== current.device.id
        || (requested as NativeConnectedDevice).serialNumber !== current.device.serialNumber) {
        throw controlError('identity_mismatch', context.operation);
      }
    }
    return { device: { ...current.device }, generation: current.generation };
  }

  private requireOwner(connection: JsControlConnection, context: JsHostContext): void {
    throwIfAborted(context);
    if (this.scopeInvalidated || this.scopeSignal?.aborted || this.options.ports.persistence.namespace !== this.namespace) {
      this.scopeInvalidated = true;
      throw controlError('scope_changed', context.operation);
    }
    try { this.scopeCheck?.(); }
    catch { this.invalidateScope(); throw controlError('scope_changed', context.operation); }
    const current = this.options.connection();
    if (!current || current.generation !== connection.generation
      || current.device.id !== connection.device.id
      || current.device.serialNumber !== connection.device.serialNumber) {
      throw controlError('identity_mismatch', context.operation);
    }
  }

  private async verifySerial(connection: JsControlConnection, context: JsHostContext, check?: () => void): Promise<void> {
    const actual = await this.decodeRead('decodeText', 'SERVICE_DEVICE_INFO', 'CHAR_SERIAL_NUMBER', connection, context, { required: true }, check);
    if (actual !== connection.device.serialNumber) throw controlError('identity_mismatch', context.operation);
  }

  private address(service: string, characteristic: string, connection: JsControlConnection): GattAddress {
    const serviceUuid = this.metadata[service];
    const characteristicUuid = this.metadata[characteristic];
    if (typeof serviceUuid !== 'string' || typeof characteristicUuid !== 'string') {
      throw controlError('unsupported_capability', 'protocolMetadata');
    }
    return { peripheralId: connection.device.id, serviceUuid, characteristicUuid };
  }

  private async step<T>(connection: JsControlConnection, context: JsHostContext, body: () => Promise<T>): Promise<T> {
    this.requireOwner(connection, context);
    // Keep the lease until an in-flight OS effect settles, even after cancellation.
    const value = await this.options.gatt(context, () => {
      this.requireOwner(connection, context);
      return body();
    });
    this.requireOwner(connection, context);
    return value;
  }

  private async decodeRead(name: string, service: string, characteristic: string,
    connection: JsControlConnection, context: JsHostContext, input: Record<string, JsValue> = {}, check?: () => void): Promise<JsValue> {
    const value = await this.step(connection, context, () => {
      check?.();
      return this.options.ports.ble.read(this.address(service, characteristic, connection), context);
    });
    const bytes = publicBytes(value);
    const decoded = this.codec(name, { ...input, bytes });
    if (name === 'decodeRecordingState' && decoded === null) throw controlError('invalid_response', 'readRecordingState');
    return decoded;
  }

  private capacity(connection: JsControlConnection): number { return connection.device.mtu - 3; }

  private canWriteRecordingGrant(connection: JsControlConnection): boolean {
    return this.capacity(connection) >= this.numberMetadata('RECORDING_GRANT_LENGTH');
  }

  assertRecordingWriteReady(device: NativeConnectedDevice, context: JsHostContext): void {
    const connection = this.capture(device, context);
    this.requireOwner(connection, context);
    if (this.uncertainRecordingReceipt === connection.generation) throw controlError('unconfirmed_transition', context.operation);
    if (!this.canWriteRecordingGrant(connection)) throw controlError('unsupported_capability', context.operation);
  }

  private codec(name: string, input: JsValue): JsValue { return this.options.core.codec(name, input); }

  private async writeEncoded(name: string, input: JsValue, service: string, characteristic: string,
    connection: JsControlConnection, context: JsHostContext): Promise<void> {
    await this.writeBytes(bytes(this.codec(name, input)), service, characteristic, connection, context);
  }

  private async writeBytes(value: Uint8Array, service: string, characteristic: string,
    connection: JsControlConnection, context: JsHostContext, beforeWrite?: () => void, timing?: RecordingTiming): Promise<void> {
    try {
      await this.step(connection, context, () => {
        beforeWrite?.();
        const write = () => this.options.ports.ble.write(this.address(service, characteristic, connection), value, true, context);
        return timed(timing, characteristic === 'CHAR_RECORDING_CONTROL' ? 'opcode_write' : 'grant_write', write);
      });
    } finally { value.fill(0); }
  }

  // Ask the native port to cancel on expiry, but keep the control lease until
  // it settles. A delayed timer must not let a late reply advance the transfer.
  private networkPhase<T>(connection: JsControlConnection, context: JsHostContext,
    request: (local: JsHostContext) => Promise<T>): Promise<T> {
    return this.factoryPhase(connection, context, 15000, async local => {
      let abort!: () => void;
      const cancelled = new Promise<never>((_, reject) => {
        abort = () => reject(controlError('cancelled', context.operation));
        local.signal.addEventListener('abort', abort, { once: true });
      });
      try { return await Promise.race([request(local), cancelled]); }
      finally { local.signal.removeEventListener('abort', abort); }
    });
  }

  private async factoryPhase<T>(connection: JsControlConnection, context: JsHostContext, timeoutMs: number,
    run: (owner: JsHostContext, check: () => void) => Promise<T>, sensitive = false): Promise<T> {
    const controller = new AbortController();
    const cancel = () => controller.abort();
    const deadline = performance.now() + timeoutMs;
    const check = () => {
      this.requireOwner(connection, context);
      if (controller.signal.aborted || performance.now() >= deadline) throw controlError('timeout', context.operation);
    };
    context.signal.addEventListener('abort', cancel, { once: true });
    const timer = setTimeout(cancel, timeoutMs);
    try {
      check();
      const result = await run({ ...context, signal: controller.signal }, check);
      check();
      return result;
    } catch (error) {
      check();
      // BLE providers can echo the submitted credential bytes in an exception.
      if (sensitive) throw controlError('certificate_installation_unconfirmed', context.operation);
      throw error;
    } finally {
      clearTimeout(timer);
      context.signal.removeEventListener('abort', cancel);
    }
  }

  private async ensureFactorySecurity(connection: JsControlConnection, context: JsHostContext): Promise<void> {
    const ble = this.options.ports.ble;
    const secure = ble.ensureSecure;
    if (!secure) throw controlError('ble_security_required', context.operation);
    // Allow the secure port its full configurable pairing window.
    await this.factoryPhase(connection, context, 120_000, (owner, check) =>
      this.step(connection, owner, () => {
        check();
        return secure.call(ble, connection.device.id, owner);
      }));
  }

  private async signFactoryChallenge(request: unknown, connection: JsControlConnection,
    context: JsHostContext): Promise<string> {
    const plan = record(this.codec('encodeFactoryChallenge', json(request)));
    await this.ensureFactorySecurity(connection, context);
    return this.factoryPhase(connection, context, this.numberMetadata('operationTimeoutMs'), async (owner, check) => {
      const write = (frame: JsValue) => this.writeBytes(bytes(frame), 'SERVICE_BOTA_AUTH',
        'CHAR_FACTORY_CHALLENGE', connection, owner, check);
      for (const chunk of array(plan.chunks)) await write(chunk);
      const pages: number[][] = [];
      for (const selector of array(plan.selectors)) {
        await write(selector);
        const value = await this.step(connection, owner, () => {
          check();
          return this.options.ports.ble.read(this.address('SERVICE_BOTA_AUTH', 'CHAR_FACTORY_SIGNATURE', connection), owner);
        });
        pages.push(publicBytes(value));
      }
      const signature = this.codec('decodeFactorySignature', { pages });
      if (typeof signature !== 'string') throw controlError('invalid_response', context.operation);
      return signature;
    });
  }

  private async installCertificate(certificate: unknown, key: unknown, connection: JsControlConnection,
    context: JsHostContext): Promise<void> {
    await this.ensureFactorySecurity(connection, context);
    const timeout = this.numberMetadata('CERTIFICATE_RECEIPT_TIMEOUT_MS');
    const poll = this.numberMetadata('CERTIFICATE_RECEIPT_POLL_MS');
    const receipt = (owner: JsHostContext, check: () => void, input: Record<string, JsValue>) =>
      this.decodeRead('decodeCertificateReceipt', 'SERVICE_BOTA_AUTH', 'CHAR_CERTIFICATE_RECEIPT', connection, owner, input, check);
    // Require receipt support before sending any part of a credential. No legacy retry.
    const ready = await this.factoryPhase(connection, context, timeout, (owner, check) => receipt(owner, check, {}));
    if (ready !== 'ready') throw controlError('unsupported_capability', context.operation);
    const plan = record(this.codec('encodeCertificateInstallation', {
      certificatePem: json(certificate), privateKeyPem: json(key), mtu: connection.device.mtu,
    }));
    const chunks = array(plan.chunks);
    try {
      // One deadline covers every fragment. Polling has its own window after the final write.
      await this.factoryPhase(connection, context, 120_000, async (owner, check) => {
        for (const chunk of chunks) {
          await this.writeBytes(bytes(chunk), 'SERVICE_BOTA_AUTH', 'CHAR_DEVICE_CERT', connection, owner, check);
        }
      }, true);
      await this.factoryPhase(connection, context, timeout, async (owner, check) => {
        for (;;) {
          const state = await receipt(owner, check, { digest: plan.digest });
          check();
          if (state === 'installed') return;
          if (state !== 'pending') throw controlError('invalid_response', context.operation);
          await this.delay(poll, owner);
        }
      }, true);
    } finally {
      for (const chunk of chunks) if (Array.isArray(chunk)) chunk.fill(0);
      if (Array.isArray(plan.digest)) plan.digest.fill(0);
    }
  }

  private async applyCountryConfiguration(value: unknown, connection: JsControlConnection, context: JsHostContext): Promise<JsValue> {
    const firmwareVersion = await this.decodeRead('decodeText', 'SERVICE_DEVICE_INFO', 'CHAR_FIRMWARE_REVISION', connection, context, { required: true });
    const prepared = record(this.codec('prepareCountryConfiguration', { delivery: json(value), firmwareVersion, mtu: connection.device.mtu }));
    if (typeof prepared.blobKind !== 'number' || typeof prepared.maximumBlobBytes !== 'number') {
      throw controlError('protocol_error', context.operation);
    }
    const document = bytes(prepared.bytes!);
    await this.transferControlBlob(document, prepared.blobKind, prepared.maximumBlobBytes, connection, context, 'country_configuration_unsupported');
    return prepared.result!;
  }

  private async deliverCloudCommandEnvelope(value: unknown, connection: JsControlConnection, context: JsHostContext): Promise<void> {
    const envelope = record(json(value));
    const expiry = typeof envelope.expiresAt === 'string' ? Date.parse(envelope.expiresAt) : NaN;
    if (envelope.profile !== 'command-grant-v1' || envelope.serialNumber !== connection.device.serialNumber ||
        typeof envelope.commandId !== 'string' || !envelope.commandId.trim() ||
        !Number.isFinite(expiry) || Date.now() >= expiry || typeof envelope.grantBlob !== 'string') {
      throw controlError('invalid_input', context.operation);
    }
    const caps = record(await this.decodeRead('decodeEncryptedUploadV2Capabilities', 'SERVICE_BOTA_STORAGE',
      'CHAR_STORAGE_TRANSFER_CAPABILITIES_V2', connection, context));
    if (typeof caps.maximum_signed_blob_bytes !== 'number' || this.capacity(connection) < 64) {
      throw controlError('unsupported_capability', context.operation);
    }
    const prepared = record(this.codec('prepareCloudCommandEnvelope', { grantBlob: envelope.grantBlob,
      maximumBlobBytes: caps.maximum_signed_blob_bytes }));
    if (typeof prepared.blobKind !== 'number' || Date.now() >= expiry) throw controlError('invalid_input', context.operation);
    await this.transferControlBlob(bytes(prepared.bytes), prepared.blobKind, caps.maximum_signed_blob_bytes, connection, context, 'unsupported_capability');
  }

  private async transferControlBlob(document: Uint8Array, kind: number, limit: number, connection: JsControlConnection,
    context: JsHostContext, unsupportedCode: string): Promise<void> {
    const exchange = new JsUploadContextExchange({ core: this.options.core, ports: this.options.ports,
      peripheralId: connection.device.id, maximumWriteBytes: Math.min(this.capacity(connection), 512), maximumSignedBlobBytes: limit,
      gatt: this.options.gatt, checkOwner: owner => this.requireOwner(connection, owner),
      onCleanupFailure: (error, owner) => this.markCleanupFailure(error, owner) });
    try {
      await exchange.sendSignedBlob(kind, document, context);
      this.requireOwner(connection, context);
    } catch (error) {
      if (!this.ownershipUncertain && error && typeof error === 'object' && 'code' in error &&
          (error.code === 'characteristic_not_found' || error.code === 'service_not_found')) {
        throw controlError(unsupportedCode, context.operation);
      }
      throw error;
    } finally {
      document.fill(0);
      try { await exchange.close(); }
      catch (error) { this.markCleanupFailure(error, context); throw error; }
    }
  }

  private async recordingControl(action: 'start' | 'stop' | 'pause' | 'resume', grant: unknown,
    connection: JsControlConnection, context: JsHostContext, timing?: RecordingTiming, check?: () => void): Promise<JsValue> {
    if (this.uncertainRecordingReceipt === connection.generation) throw controlError('unconfirmed_transition', context.operation);
    const encodedGrant = bytes(this.codec('encodeGrant', { grantBlob: json(grant), capacity: this.capacity(connection) }));
    const command = bytes(this.codec('encodeRecordingControlCommand', { action }));
    const transition = action === 'pause' || action === 'resume';
    let submitted = false;
    try {
      return await this.withResult('SERVICE_BOTA_CONTROL', 'CHAR_RECORDING_STATUS', connection, context,
        value => {
          const frame = publicBytes(value);
          const result = this.codec('decodeRecordingControlNotification', { bytes: frame, action });
          // Rust admits only exact six-byte transition receipts with zero reserved
          // bytes. Only an active device's explicit grant rejection permits renewal.
          if (transition && result !== null && frame[0] === 1 && (frame[5] === 0x04 || frame[5] === 0x05)) {
            return { ...record(result), rejectedGrant: true };
          }
          return result;
        },
        async (beginResults, dispatched) => {
          await this.writeBytes(encodedGrant, 'SERVICE_BOTA_CONTROL', 'CHAR_DEVICE_COMMAND', connection, context, check, timing);
          if (action === 'stop') await timed(timing, 'stop_delay', () => this.delay(this.numberMetadata('recordingStopDelayMs'), context));
          // Keep the existing Start/Stop admission point. For transitions, accept
          // receipts only once the binding check passes inside the actual GATT turn.
          if (!transition) beginResults();
          await this.writeBytes(command, 'SERVICE_BOTA_CONTROL', 'CHAR_RECORDING_CONTROL', connection, context, () => {
            if (transition) { check?.(); beginResults(); }
            submitted = true;
            dispatched();
          }, timing);
        }, undefined, timing, action === 'stop');
    } catch (error) {
      // Without a command ID, a late receipt could settle the next control on this link.
      if (submitted) this.uncertainRecordingReceipt = connection.generation;
      throw error;
    } finally { encodedGrant.fill(0); command.fill(0); }
  }

  private async readWiFiProvisioningVersion(connection: JsControlConnection, context: JsHostContext): Promise<JsValue> {
    const capability = await this.step(connection, context, () => this.options.ports.ble.read(
      this.address('SERVICE_BOTA_WIFI_CONFIG', 'CHAR_WIFI_GRANT', connection), context));
    return this.codec('wifiProvisioning', { Capability: { bytes: publicBytes(capability) } });
  }

  private async probeSavedWiFi(connection: JsControlConnection, context: JsHostContext): Promise<JsValue> {
    if (this.savedCapabilities?.generation === connection.generation) return { ...this.savedCapabilities.value };
    if (this.uncertainWifiScan === connection.generation) throw controlError('unconfirmed_transition', context.operation);
    this.savedSnapshot = undefined;
    this.savedCapabilities = undefined;
    const probe = record(this.codec('wifiProvisioning', 'SavedProbe'));
    const capacity = Math.min(this.capacity(connection), 512);
    let reply: JsValue;
    try {
      reply = await this.withResult('SERVICE_BOTA_WIFI_CONFIG', 'CHAR_WIFI_SCAN', connection, context,
        value => this.codec('wifiProvisioning', { SavedCapability: { bytes: publicBytes(value), capacity } }),
        begin => {
          begin();
          return this.writeBytes(bytes(probe.command!), 'SERVICE_BOTA_WIFI_CONFIG', 'CHAR_WIFI_SCAN', connection, context);
        }, Number(probe.timeoutMs));
    } catch (error) {
      if ((error as { code?: string })?.code !== 'timeout') throw error;
      return { list: false, forget: false, maxForgetSsidBytes: 0 };
    }
    this.requireOwner(connection, context);
    this.savedCapabilities = { generation: connection.generation, value: { ...record(reply) } as SavedWiFiCapabilities };
    return reply;
  }

  private async configureWiFi(ssid: JsValue, password: JsValue, grant: unknown,
    connection: JsControlConnection, context: JsHostContext,
    { useSaved, management, target, radio, reservation }: {
      reservation?: { mask: number; sequence: number; version: number; nonce: string; validate(): void };
      useSaved?: boolean; management?: 'list_saved' | 'forget'; target?: SavedWiFiTarget; radio?: boolean;
    } = {}): Promise<JsValue> {
    let authority: Record<string, JsValue>;
    try { authority = record(typeof grant === 'string' ? JSON.parse(grant) : json(grant)); }
    catch { throw controlError('invalid_input', context.operation); }
    const expiry = typeof authority.expiresAt === 'string' ? Date.parse(authority.expiresAt) : NaN;
    if (!['bota-wifi-config-v2', 'bota-wifi-config-v3'].includes(String(authority.format)) || !Number.isFinite(expiry) || expiry <= Date.now()) {
      throw controlError('invalid_input', context.operation);
    }
    if (management) {
      if (authority.action !== management || this.savedCapabilities?.generation !== connection.generation ||
          !this.savedCapabilities.value.list) throw controlError('unsupported_capability', context.operation);
      if (management === 'forget') {
        const snapshot = this.savedSnapshot;
        if (!this.savedCapabilities.value.forget || !target || !snapshot ||
            snapshot.generation !== connection.generation || snapshot.binding !== authority.bindingGeneration ||
            snapshot.snapshotId !== target.snapshotId || !snapshot.allowed.has(target.ref) ||
            snapshot.allowed.get(target.ref) !== target.ssid) {
          throw controlError('invalid_input', context.operation);
        }
      }
    } else if (authority.action !== 'set' && authority.action !== 'disconnect') {
      throw controlError('invalid_input', context.operation);
    }
    // The provisioning grant is independent of the transfer. Check readiness before
    // touching the shared nonce, then again immediately before writing the grant.
    const mask = reservation?.mask ?? 8;
    const radioSequence = reservation?.sequence ?? (radio ? await this.requireRadio(mask, connection, context) : undefined);
    // Mutations and replacement queries both retire all previous deletion references.
    this.savedSnapshot = undefined;
    const version = reservation?.version ?? await this.readWiFiProvisioningVersion(connection, context);
    if (authority.format !== `bota-wifi-config-v${version}`) {
      throw controlError('unsupported_capability', context.operation);
    }
    const nonce = reservation?.nonce ?? await this.decodeRead('decodeHex', 'SERVICE_BOTA_AUTH', 'CHAR_AUTH_NONCE', connection, context, { length: 16 });
    // An ATT MTU of 517 can carry 514 bytes, but a GATT attribute value holds at most 512.
    const capacity = Math.min(this.capacity(connection), 512);
    const prepared = record(this.codec('wifiProvisioning', { Create: {
      grant: authority, ssid, password, nonce, serial: connection.device.serialNumber, capacity,
      ...(useSaved ? { useSaved: true } : {}),
      ...(target ? { target: json(target) } : {}),
    } }));
    const id = prepared.id!;
    const credentials = bytes(prepared.credentials);
    const chunks = array(prepared.chunks).map(value => bytes(value));
    try {
      const response = await this.withResult('SERVICE_BOTA_WIFI_CONFIG', 'CHAR_WIFI_STATUS', connection, context,
        value => {
          const wire = publicBytes(value);
          // Ordinary connection-state events are not configuration receipts.
          if (wire[0] !== 0xb2) return null;
          if (wire.length > capacity) throw controlError('protocol_error', context.operation);
          return this.codec('wifiProvisioning', { Result: { id, bytes: wire } });
        }, async beginResults => {
          if (radio) await this.requireRadio(mask, connection, context, radioSequence);
          const check = () => {
            reservation?.validate();
            if (Date.now() >= expiry) throw controlError('invalid_input', context.operation);
          };
          for (const chunk of chunks) await this.writeBytes(chunk, 'SERVICE_BOTA_WIFI_CONFIG', 'CHAR_WIFI_GRANT', connection, context, check);
          await this.writeBytes(credentials, 'SERVICE_BOTA_WIFI_CONFIG', 'CHAR_WIFI_CREDENTIAL', connection, context, () => {
            check();
            beginResults();
          });
        });
      this.requireOwner(connection, context);
      if (management === 'list_saved') {
        const { list } = response as SavedWiFiResult;
        if (list) {
          const allowed = new Map<number, string>();
          for (const item of list.networks) {
            if (item.canForget && item.source === 'personal') allowed.set(item.ref, item.ssid);
          }
          this.savedSnapshot = { generation: connection.generation, binding: Number(authority.bindingGeneration),
            snapshotId: list.snapshotId, allowed };
        }
      }
      return response;
    } finally {
      credentials.fill(0); for (const chunk of chunks) chunk.fill(0);
      this.codec('wifiProvisioning', { Free: { id } });
    }
  }

  // Each command samples the current connection. The device still owns the last
  // atomic availability check immediately before applying the radio change.
  private async requireRadio(mask: number, connection: JsControlConnection, context: JsHostContext,
    expectedSequence?: number): Promise<number> {
    const address = this.address('SERVICE_BOTA_LOCAL_WIFI', 'CHAR_LOCAL_WIFI_RADIO_STATUS', connection);
    const busy = () => controlError('operation_in_progress', context.operation);
    const attempt = this.transferRadio(context.operationId);
    if (attempt.disabled) throw busy();
    return this.factoryPhase(connection, context, 3000, async (local, check) => {
      const decode = (value: JsGattValue) => {
        try { return record(this.codec('localWifiTransfer', { op: 'RadioStatus', bytes: publicBytes(value) })); }
        catch { attempt.disabled = true; throw busy(); }
      };
      let latest = 0;
      const subscription = await this.options.gatt(local, () => this.options.ports.ble.subscribe(address, value => {
        try { latest = Math.max(latest, Number(decode(value).sequence)); }
        catch { attempt.disabled = true; }
      }, local, () => { attempt.disabled = true; }));
      try {
        for (let i = 0; i < 2; i++) {
          check();
          const status = decode(await this.step(connection, local, () => this.options.ports.ble.read(address, local))
            .catch(error => { attempt.disabled = true; throw error; }));
          check();
          if (attempt.disabled || status.sequence === 0xffffffff) throw busy();
          if (Number(status.sequence) < latest) continue;
          const phase = Number(status.transfer);
          if (![2, 3, 4].includes(phase)) throw busy();
          const required = phase !== 2 && mask !== 2 ? mask | 1 : mask;
          if ((Number(status.available) & required) !== required ||
              (expectedSequence !== undefined && status.sequence !== expectedSequence)) throw busy();
          return Number(status.sequence);
        }
        throw busy();
      } finally {
        await this.removeSubscription(subscription, local);
      }
    });
  }

  private async writeTransferToggle(request: JsValue, connection: JsControlConnection, context: JsHostContext) {
    const service = 'SERVICE_BOTA_PROVISIONING', name = 'CHAR_DEVICE_SETTINGS';
    const read = async () => publicBytes(await this.step(connection, context,
      () => this.options.ports.ble.read(this.address(service, name, connection), context)));
    const before = await read();
    const plan = this.codec('planTransferToggle', { before, request });
    if (plan === null) throw controlError('operation_in_progress', context.operation);
    const desired = bytes(plan);
    const expected = Array.from(desired);
    await this.requireRadio(4, connection, context);
    let uncertain = false;
    if (before.some((value, index) => value !== expected[index])) {
      let dispatched = false;
      try {
        await this.writeBytes(desired, service, name, connection, context, () => { dispatched = true; });
      } catch (error) {
        // A lost ATT response may follow a committed mutation. Read the same
        // device once, without replaying the settings or bypassing a conflict.
        this.requireOwner(connection, context);
        const e = error as { attErrorCode?: number; code?: string };
        if (e?.attErrorCode === 0x81) {
          // A conflict is a definite rejection. Refresh availability, never
          // apply the old intent again after waiting for the radio.
          try { await this.requireRadio(4, connection, context); }
          catch { this.requireOwner(connection, context); }
          throw error;
        }
        if (!dispatched || e?.attErrorCode !== undefined || e?.code === 'characteristic_not_found' ||
            e?.code === 'service_not_found') throw error;
        uncertain = true;
      }
    }
    const after = await read();
    if (uncertain) {
      await this.decodeRead('decodeWiFiStatus', 'SERVICE_BOTA_WIFI_CONFIG', 'CHAR_WIFI_STATUS', connection, context);
    }
    if (after.length !== expected.length || after.some((v, i) => v !== expected[i])) {
      throw controlError('invalid_response', context.operation);
    }
  }

  private async scanWiFi(connection: JsControlConnection, context: JsHostContext): Promise<JsValue> {
    let pending = false;
    try {
      return await this.withResult('SERVICE_BOTA_WIFI_CONFIG', 'CHAR_WIFI_SCAN', connection, context, value => {
        try {
          const update = record(this.codec('decodeWiFiScanUpdate', { bytes: publicBytes(value) }));
          if (update.kind === 'pending') return null;
          pending = false;
          return update.result ?? update;
        } catch (error) {
          // A decoded device rejection is terminal. Malformed notifications
          // leave the command's outcome unknown.
          if ((error as { code?: string })?.code === 'protocol_rejected') pending = false;
          throw error;
        }
      }, beginResults => this.writeBytes(bytes(this.codec('encodeWiFiScanCommand', {})),
        'SERVICE_BOTA_WIFI_CONFIG', 'CHAR_WIFI_SCAN', connection, context, () => {
          pending = true;
          beginResults();
        }));
    } catch (error) {
      if (pending && (error as { attErrorCode?: number })?.attErrorCode !== 0x81) {
        this.uncertainWifiScan = connection.generation;
      }
      throw error;
    }
  }

  private requireDiagnosticsIdle(context: JsHostContext): void {
    if (this.observers.has('logs')) throw controlError('operation_in_progress', context.operation);
  }

  private async readDiagnostics(connection: JsControlConnection, context: JsHostContext): Promise<JsValue> {
    this.requireDiagnosticsIdle(context);
    const decoderId = `${context.operationId}:${connection.generation}:diagnostics`;
    const command = bytes(this.codec('encodeDiagnosticsList', {}));
    try {
      this.codec('resetDiagnostics', { decoderId });
      return await this.withResult('SERVICE_BOTA_DIAGNOSTICS', 'CHAR_DEVICE_LOG_DATA', connection, context,
        value => this.codec('decodeDiagnostics', { decoderId, bytes: publicBytes(value) }),
        async beginResults => {
          beginResults();
          await this.writeBytes(command, 'SERVICE_BOTA_DIAGNOSTICS', 'CHAR_DEVICE_LOG_CONTROL', connection, context);
        });
    } finally {
      command.fill(0);
      this.codec('resetDiagnostics', { decoderId });
    }
  }

  private async acknowledgeDiagnostics(acceptedEventIds: unknown, connection: JsControlConnection,
    context: JsHostContext): Promise<void> {
    this.requireDiagnosticsIdle(context);
    if (!Array.isArray(acceptedEventIds)) throw controlError('invalid_input', context.operation);
    const commands: Uint8Array[] = [];
    try {
      // Validate the complete caller-selected batch in Rust before acknowledging any event.
      for (const eventId of acceptedEventIds) {
        commands.push(bytes(this.codec('encodeDiagnosticsAcknowledge', { eventId: json(eventId) })));
      }
      for (const command of commands) {
        await this.writeBytes(command, 'SERVICE_BOTA_DIAGNOSTICS', 'CHAR_DEVICE_LOG_CONTROL', connection, context);
      }
    } finally { for (const command of commands) command.fill(0); }
  }

  private async withResult(service: string, characteristic: string, connection: JsControlConnection,
    context: JsHostContext, decode: (value: JsGattValue) => JsValue | null,
    command: (beginResults: () => void, dispatched: () => void) => Promise<void>,
    timeoutMs = this.numberMetadata('operationTimeoutMs'), timing?: RecordingTiming, stop = false): Promise<JsValue> {
    let accepting = false;
    const receipt = timing?.receipt();
    let resolve!: (value: JsValue) => void;
    let reject!: (error: unknown) => void;
    const result = new Promise<JsValue>((yes, no) => {
      resolve = yes;
      reject = receipt ? error => { receipt.failed(error); no(error); } : no;
    });
    // A synchronous callback may fail before a submitted command has settled.
    void result.catch(() => undefined);
    // Subscribe may synchronously deliver a stale snapshot. Ignore until command starts.
    this.requireOwner(connection, context);
    const onValue = (value: JsGattValue) => {
      if (!accepting) return;
      try {
        this.requireOwner(connection, context);
        const decoded = decode(value);
        if (decoded !== null) {
          receipt?.received(decoded);
          resolve(decoded);
        }
      } catch (error) { reject(error); }
    };
    const subscription = await timed(timing, 'subscribe', () => this.options.gatt(context, () =>
      this.subscribeControl(service, characteristic, connection, onValue, context, reject)));
    try {
      this.requireOwner(connection, context);
      await command(() => { accepting = true; }, () => receipt?.dispatched());
      return await timed(timing, 'receipt_wait', () => waitResult(result, timeoutMs, context, stop));
    } catch (error) {
      receipt?.failed(error);
      throw error;
    } finally {
      accepting = false;
      await timed(timing, 'unsubscribe', () => this.removeSubscription(subscription, context));
    }
  }

  // Recording commands, legacy observers and activity observers all use the same CCC.
  // Give the physical monitor its own lifetime until the last listener leaves.
  private async subscribeControl(service: string, characteristic: string, connection: JsControlConnection,
    value: RecordingListener['value'], context: JsHostContext, error: RecordingListener['error']): Promise<JsHostSubscription> {
    const address = this.address(service, characteristic, connection);
    const ble = this.options.ports.ble;
    if (characteristic !== 'CHAR_RECORDING_STATUS') return ble.subscribe(address, value, context, error);
    const listener = { value, error };
    let monitor = this.recordingMonitor;
    if (monitor && monitor.generation !== connection.generation) throw controlError('cancelled', context.operation);
    if (!monitor) {
      const listeners = new Set([listener]);
      const subscription = await ble.subscribe(address, bytes => {
        for (const target of [...listeners]) target.value(bytes);
      }, { ...context, signal: new AbortController().signal }, failure => {
        for (const target of [...listeners]) target.error(failure);
      });
      monitor = this.recordingMonitor = { generation: connection.generation, listeners, subscription };
    } else monitor.listeners.add(listener);
    const current = monitor;
    return { remove: async () => {
      current.listeners.delete(listener);
      if (current.listeners.size || this.recordingMonitor !== current) return;
      this.recordingMonitor = undefined;
      try { await current.subscription.remove(); }
      catch (failure) { this.recordingMonitor = current; throw failure; }
    } };
  }

  private async readFormatSettings(connection: JsControlConnection, context: JsHostContext, allowAbsent = false) {
    const address = this.address('SERVICE_BOTA_PROVISIONING', 'CHAR_DEVICE_SETTINGS', connection);
    let value: JsGattValue;
    try {
      value = await this.step(connection, context, () => this.options.ports.ble.read(address, context));
    } catch (error) {
      this.requireOwner(connection, context);
      const failure = error && typeof error === 'object' ? error as Record<string, unknown> : {};
      if (allowAbsent && failure.peripheralId === address.peripheralId && failure.serviceUuid === address.serviceUuid &&
          (failure.code === 'service_not_found' || (failure.code === 'characteristic_not_found' &&
            failure.characteristicUuid === address.characteristicUuid))) return 'legacy';
      throw error;
    }
    const format = this.codec('decodeRecordingFormat', { bytes: publicBytes(value) });
    if (format === 'legacy' || format === 'selectable' || format === 'selected') return format;
    throw controlError('invalid_response', 'readRecordingFormat');
  }

  // execute() serializes queries, observers and command checkpoints on the same physical link.
  private async ensureRecordingFormat(connection: JsControlConnection, context: JsHostContext): Promise<'legacy' | 'selected'> {
    const generation = connection.generation;
    if (this.recordingFormat?.generation === generation) {
      if (this.recordingFormat.value === 'uncertain') throw controlError('invalid_response', 'readRecordingFormat');
      return this.recordingFormat.value;
    }
    if (!connection.device.isProvisioned || connection.device.mtu < this.numberMetadata('RECORDING_FORMAT_MIN_MTU')) return 'legacy';
    const offered = await this.readFormatSettings(connection, context, true);
    if (offered === 'legacy') {
      this.recordingFormat = { generation, value: 'legacy' };
      return 'legacy';
    }
    this.recordingFormat = { generation, value: 'uncertain' };
    if (offered !== 'selectable') throw controlError('invalid_response', 'readRecordingFormat');
    // An unconfirmed write may still commit. Only a fresh connection may retry it.
    await this.writeBytes(bytes(this.metadata.recordingAtomicSelection), 'SERVICE_BOTA_PROVISIONING',
      'CHAR_DEVICE_SETTINGS', connection, context);
    const confirmed = await this.readFormatSettings(connection, context);
    if (confirmed === 'legacy') throw controlError('invalid_response', 'readRecordingFormat');
    const value = confirmed === 'selected' ? 'selected' : 'legacy';
    this.recordingFormat = { generation, value };
    return value;
  }

  private async readRecordingSnapshot(connection: JsControlConnection, context: JsHostContext): Promise<number[] | null> {
    const format = await this.ensureRecordingFormat(connection, context);
    const address = this.address('SERVICE_BOTA_CONTROL', 'CHAR_RECORDING_STATUS', connection);
    const read = async () => publicBytes(await this.step(connection, context, () => this.options.ports.ble.read(address, context)));
    const frame = await read();
    if (!isRecordingSnapshotLength(frame.length)) return null;
    if (format === 'legacy') return frame.length === 23 ? null : frame;
    if (frame.length === 23) return frame;
    // A short notification is valid. A short READ on a selected connection needs one readback.
    this.recordingFormat = { generation: connection.generation, value: 'uncertain' };
    if (await this.readFormatSettings(connection, context) !== 'selectable') return null;
    this.recordingFormat = { generation: connection.generation, value: 'legacy' };
    const fresh = await read();
    return fresh.length === 18 || fresh.length === 22 ? fresh : null;
  }

  private async readActivity(connection: JsControlConnection, context: JsHostContext, allowed = () => true): Promise<RecordingActivity | null> {
    const read = async (characteristic: string) => publicBytes(await this.step(connection, context,
      () => this.options.ports.ble.read(this.address('SERVICE_BOTA_CONTROL', characteristic, connection), context)));
    if (!allowed()) return null;
    const before = await this.readRecordingSnapshot(connection, context);
    if (!allowed() || !before) return null;
    const pauseSupported = before.length >= 22 && connection.device.isProvisioned && this.uncertainRecordingReceipt !== connection.generation &&
      this.canWriteRecordingGrant(connection) && await this.readPauseCapability(connection, context);
    if (!allowed()) return null;
    let next: RecordingActivity | null;
    if (before.length === 23) {
      next = this.codec('decodeAtomicRecordingActivity', { bytes: before, pauseSupported }) as RecordingActivity | null;
    } else {
      const status = await read('CHAR_DEVICE_STATUS');
      if (!allowed()) return null;
      const after = await read('CHAR_RECORDING_STATUS');
      if (!allowed()) return null;
      next = this.codec('matchRecordingActivity', { before, status, after, pauseSupported }) as RecordingActivity | null;
    }
    if (!next) return null;
    const previous = this.lastActivity?.generation === connection.generation ? this.lastActivity.value : null;
    if (previous && next.recordingUuid === previous.recordingUuid && previous.mediaDurationMs !== null) {
      if (next.mediaDurationMs === null) return next; // Keep the last measured lower bound.
      if (next.mediaDurationMs < previous.mediaDurationMs) return null;
    }
    this.lastActivity = { generation: connection.generation, value: { ...next } };
    return next;
  }

  private async readPauseCapability(connection: JsControlConnection, context: JsHostContext): Promise<boolean> {
    if (this.pauseCapability?.generation === connection.generation) return this.pauseCapability.supported;
    const address = this.address('SERVICE_BOTA_CONTROL', 'CHAR_RECORDING_CAPABILITIES', connection);
    let supported: boolean;
    try {
      const value = await this.step(connection, context, () => this.options.ports.ble.read(address, context));
      const decoded = this.codec('decodeRecordingPauseCapability', { bytes: publicBytes(value) });
      if (typeof decoded !== 'boolean') return false;
      supported = decoded;
    } catch (error) {
      this.requireOwner(connection, context);
      const failure = error && typeof error === 'object' ? error as Record<string, unknown> : {};
      if (failure.code !== 'characteristic_not_found' || failure.characteristicUuid !== address.characteristicUuid ||
          failure.peripheralId !== address.peripheralId) throw error;
      supported = false;
    }
    this.pauseCapability = { generation: connection.generation, supported };
    return supported;
  }

  private async watchActivity(connection: JsControlConnection, context: JsHostContext,
    listener: RecordingActivityListener, refresh: (current: () => boolean) => Promise<RecordingActivity | null>, allowed: () => boolean) {
    if (!allowed()) return null;
    // Notifications only invalidate the snapshot. Coalesce bursts and reacquire the
    // shared GATT lane for a fresh observation. Never publish a delayed notification payload.
    let owner: Observer | undefined;
    let reading = false;
    let dirty = false;
    const current = () => !!owner && !owner.closing && !this.closed && this.observers.get('activity') === owner;
    const changed = () => {
      if (!current() || !allowed()) return;
      dirty = true;
      if (reading) return;
      reading = true;
      void (async () => {
        try {
          while (dirty && current()) {
            dirty = false;
            const value = await refresh(current).catch(() => null);
            if (current() && !dirty && allowed()) listener(value);
          }
        } finally { reading = false; }
      })().catch(() => undefined);
    };
    owner = await this.observe('activity', 'SERVICE_BOTA_CONTROL', 'CHAR_RECORDING_STATUS',
      connection, context, value => {
        const length = publicBytes(value).length;
        if (isRecordingSnapshotLength(length)) changed();
      }, () => listener(null));
    try {
      const initial = await this.readActivity(connection, context, () => current() && allowed());
      if (!current()) return null;
      if (!reading && allowed()) listener(initial);
      const captured = owner;
      return { remove: () => {
        captured.closing = true;
        const removal = this.tail.catch(() => undefined).then(() => this.closeObserver('activity', captured));
        this.tail = removal;
        return removal;
      } };
    } catch (error) {
      await this.closeObserver('activity', owner);
      throw error;
    }
  }

  private async startObserver(key: string, service: string, characteristic: string,
    decoder: string, event: string, connection: JsControlConnection, context: JsHostContext): Promise<void> {
    await this.observe(key, service, characteristic, connection, context, value => {
      const bytes = publicBytes(value);
      if (key === 'recording') {
        const format = this.recordingFormat?.generation === connection.generation ? this.recordingFormat.value : 'legacy';
        if (!isRecordingSnapshotLength(bytes.length) || format === 'uncertain' || (bytes.length === 23 && format !== 'selected')) return;
      }
      const decoded = this.codec(decoder, { bytes, timestampMs: Date.now() });
      if (decoded !== null) this.options.emit(event, decoded);
    });
  }

  private async observe(key: string, service: string, characteristic: string,
    connection: JsControlConnection, context: JsHostContext, deliver: (value: JsGattValue) => void,
    interrupted?: () => void): Promise<Observer> {
    const prior = this.observers.get(key);
    if (prior) await this.closeObserver(key, prior, context);
    let owner: Observer | null = null;
    let earlyFailure: { error: unknown } | undefined;
    this.requireOwner(connection, context);
    const subscription = await this.options.gatt(context, () => this.subscribeControl(service, characteristic, connection, value => {
      if (!owner || owner.closing || this.closed) return;
      try {
        this.requireOwner(connection, context);
        deliver(value);
      } catch { void this.closeObserver(key, owner).catch(() => undefined); }
    }, context, error => {
      if (!owner) { earlyFailure = { error }; return; }
      if (owner.closing || this.closed) return;
      void this.closeObserver(key, owner).then(() => {
        if (key === 'status' && !this.closed && this.options.connection()?.generation === connection.generation) {
          this.options.onStatusInterrupted?.(connection.device.id, error);
        }
      }).catch(() => undefined);
      interrupted?.();
    }));
    owner = { connection, context, subscription, closing: false, cleanup: null, releaseSignal: () => undefined, cleanupFailed: false };
    try {
      if (earlyFailure) throw earlyFailure.error;
      this.requireOwner(connection, context);
      this.observers.set(key, owner);
      const captured = owner;
      context.signal.addEventListener('abort', () => {
        if (!captured.closing) void this.closeObserver(key, captured).catch(() => undefined);
      }, { once: true });
      return owner;
    } catch (error) { await this.removeSubscription(subscription, context); throw error; }
  }

  private async startLogs(connection: JsControlConnection, context: JsHostContext): Promise<void> {
    const prior = this.observers.get('logs');
    if (prior) await this.closeObserver('logs', prior, context);
    const decoderId = `${context.operationId}:${connection.generation}`;
    this.codec('resetDeviceLogs', { decoderId });
    let owner: Observer | null = null;
    const pending: JsGattValue[] = [];
    const deliver = (value: JsGattValue) => {
      if (!owner) { pending.push(value instanceof Uint8Array ? value.slice() : value); return; }
      if (owner.closing || this.closed) return;
      try {
        this.requireOwner(connection, context);
        for (const line of array(this.codec('decodeDeviceLogs', { bytes: publicBytes(value), decoderId }))) {
          this.options.emit('onDeviceLog', line);
        }
      } catch { void this.closeObserver('logs', owner).catch(() => undefined); }
    };
    this.requireOwner(connection, context);
    const subscription = await this.options.gatt(context, () => this.options.ports.ble.subscribe(
      this.address('SERVICE_BOTA_DIAGNOSTICS', 'CHAR_DEVICE_LOG_DATA', connection), deliver, context, () => {
        if (owner) void this.closeObserver('logs', owner).catch(() => undefined);
      }));
    owner = { connection, context, subscription, decoderId, closing: false, cleanup: null, releaseSignal: () => undefined, cleanupFailed: false };
    this.observers.set('logs', owner);
    try {
      await this.writeEncoded('encodeDeviceLogControl', { enabled: true }, 'SERVICE_BOTA_DIAGNOSTICS', 'CHAR_DEVICE_LOG_CONTROL', connection, context);
      for (const value of pending) deliver(value);
      const captured = owner;
      context.signal.addEventListener('abort', () => {
        if (!captured.closing) void this.closeObserver('logs', captured).catch(() => undefined);
      }, { once: true });
    } catch (error) { await this.closeObserver('logs', owner, context); throw error; }
  }

  private closeObserver(key: string, owner: Observer, cleanupContext?: JsHostContext): Promise<void> {
    if (owner.cleanup) return owner.cleanup;
    owner.closing = true;
    if (this.observers.get(key) === owner) this.observers.delete(key);
    owner.cleanup = (async () => {
      let failed = false;
      let failure: unknown;
      try {
        if (key === 'logs' && cleanupContext) {
          const context = { ...cleanupContext, signal: new AbortController().signal };
          const command = bytes(this.codec('encodeDeviceLogControl', { enabled: false }));
          try {
            if (this.ownsLogStop(owner.connection)) await this.options.gatt(context, async () => {
              // The scope or physical owner may retire while this cleanup waits
              // for the shared GATT lane. Only a submitted write must settle.
              if (this.ownsLogStop(owner.connection)) await this.options.ports.ble.write(
                this.address('SERVICE_BOTA_DIAGNOSTICS', 'CHAR_DEVICE_LOG_CONTROL', owner.connection), command, true, context);
            });
          } finally { command.fill(0); }
        }
      } catch (error) {
        this.markCleanupFailure(error, cleanupContext ?? owner.context);
        failed = true;
        failure = error;
      }
      try { await this.removeSubscription(owner.subscription, cleanupContext ?? owner.context); }
      catch (error) { if (!failed) failure = error; failed = true; }
      owner.releaseSignal();
      try { if (owner.decoderId) this.codec('resetDeviceLogs', { decoderId: owner.decoderId }); }
      catch (error) {
        this.markCleanupFailure(error, cleanupContext ?? owner.context);
        if (!failed) failure = error;
        failed = true;
      }
      if (failed) {
        owner.cleanupFailed = true;
        this.observers.set(key, owner);
        throw failure;
      }
    })();
    return owner.cleanup;
  }

  private ownsLogStop(connection: JsControlConnection): boolean {
    if (this.scopeInvalidated || this.scopeSignal?.aborted || this.options.ports.persistence.namespace !== this.namespace) return false;
    try { this.scopeCheck?.(); }
    catch { this.invalidateScope(); return false; }
    const current = this.options.connection();
    return !this.scopeInvalidated && !this.scopeSignal?.aborted && this.options.ports.persistence.namespace === this.namespace
      && current?.generation === connection.generation && current.device.id === connection.device.id
      && current.device.serialNumber === connection.device.serialNumber;
  }

  private markCleanupFailure(error: unknown, context?: JsHostContext): void {
    if (!this.ownershipUncertain) this.poisonedError = error;
    this.ownershipUncertain = true;
    // Keep the original OS failure even if the owner-retention callback also rejects.
    try { this.options.onCleanupFailure?.(error, context); } catch {}
  }

  private async removeSubscription(subscription: JsHostSubscription, context: JsHostContext): Promise<void> {
    try {
      await subscription.remove();
      this.failedRemovals.delete(subscription);
    } catch (error) {
      this.failedRemovals.set(subscription, context);
      this.markCleanupFailure(error, context);
      throw error;
    }
  }

  private numberMetadata(name: string): number {
    const value = this.metadata[name];
    if (typeof value !== 'number' || !Number.isFinite(value) || value < 0) {
      throw controlError('unsupported_capability', 'protocolMetadata');
    }
    return value;
  }

  private delay(milliseconds: number, context: JsHostContext): Promise<void> {
    return waitResult(new Promise<void>(resolve => setTimeout(resolve, milliseconds)),
      milliseconds + this.numberMetadata('operationTimeoutMs'), context);
  }
}

function json(value: unknown): JsValue {
  if (value === undefined) throw controlError('invalid_input', 'device_control');
  return value as JsValue;
}

function record(value: JsValue): Record<string, JsValue> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw controlError('protocol_error', 'codec');
  return value as Record<string, JsValue>;
}

function array(value: JsValue): readonly JsValue[] {
  if (!Array.isArray(value)) throw controlError('protocol_error', 'codec');
  return value;
}

function bytes(value: JsValue): Uint8Array {
  const values = array(value);
  if (values.some(item => typeof item !== 'number' || !Number.isInteger(item) || item < 0 || item > 255)) {
    throw controlError('protocol_error', 'codec');
  }
  return Uint8Array.from(values as readonly number[]);
}

function publicBytes(value: JsGattValue): number[] {
  if (!(value instanceof Uint8Array)) throw controlError('unsupported_capability', 'public_device_read');
  return Array.from(value);
}

function controlError(code: string, operation: string): Error & { code: string; operation: string; retryable: boolean } {
  return Object.assign(new Error(`${operation}: ${code}`), { code, operation, retryable: false });
}

function throwIfAborted(context: JsHostContext): void {
  if (context.signal.aborted) throw controlError('cancelled', context.operation);
}

async function waitResult<T>(promise: Promise<T>, timeoutMs: number, context: JsHostContext, stopReceipt = false): Promise<T> {
  throwIfAborted(context);
  let timer: ReturnType<typeof setTimeout> | undefined;
  let abort!: () => void;
  const interruption = new Promise<never>((_, reject) => {
    abort = () => reject(controlError('cancelled', context.operation));
    context.signal.addEventListener('abort', abort, { once: true });
    timer = setTimeout(() => {
      // Only this deadline runs after the Stop write resolved. A failed write,
      // grant, subscription or transport callback cannot carry this marker.
      const error = controlError('timeout', context.operation);
      reject(stopReceipt ? Object.assign(error, { stopReceiptTimeout: true }) : error);
    }, timeoutMs);
  });
  try { return await Promise.race([promise, interruption]); }
  finally { if (timer !== undefined) clearTimeout(timer); context.signal.removeEventListener('abort', abort); }
}
