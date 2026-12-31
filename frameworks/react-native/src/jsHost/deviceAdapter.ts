import { receiveFirmwareLogs, type FirmwareLogFile, type LogCheckpoint } from './logArchive';
import { ActiveDiagnosticSession, type DiagnosticAccess } from '../activeDiagnostics';
import { DiagnosticChannel, diagnosticError } from './activeDiagnosticChannel';
import type { RecordingActivity, RecordingActivitySubscription } from '../recordingActivity';
import type { GrantControlLease, OwnedCommandControls, TransitionReceipt } from '../managers/connectionAuthorization';
import type {
  NativeConnectedDevice, NativeDiscoveredDevice, NativeDeviceRecording, NativeReconnectOptions,
  NativeEncryptedUploadV2ProfileDecision, NativeEncryptedUploadV2Recording, NativeStreamingUploadDestination,
} from '../specs/NativeBotaDeviceSDK';
import { claimPreconnection, reconnectInput, type PreconnectionClaim } from './preconnection';
import { publicDeviceType } from '../deviceModel';
import { SDK_PACKAGE, SDK_VERSION } from '../sdkIdentity';
import type { BotaDeviceAdapter } from '../runtimeAdapter';
import type { BotaJsHostPorts, GattAddress, JsHostContext, JsHostSubscription, JsValue, JsWorkflowOptions, JsWorkflowResult, RawJsCoreFactory } from './contracts';
import { BotaJsHostExecutor, BotaJsHostError } from './executor';
import { BleMonitor, type BleDiagnostics, type QueueTicket } from './bleDiagnostics';
import { JsDeviceControls } from './deviceControls';
import { checkLocalWifiMarkers } from './localWifiMarkers';
import { relayResetStream, type ResetClaim } from './resetHttps';
import { readUploadCapabilities } from './capabilityReader';
import type { JsControlConnection, ResolveBoundDeviceModel } from './deviceControls';
import { JsFileEffects } from './fileEffects';
import { JsEncryptedUploadV2Catalog, JsEncryptedUploadV2Host, JsUploadContextExchange } from './encryptedUploadV2';
import type { JsEncryptedUploadV2Material } from './encryptedUploadV2';
import { bleResumeWriteBytes, bleSource, checkpointCoversRecording, planBleCheckpoint, planWifiProposal, readTransferCheckpoint, useWifiForTransfer } from './transferCheckpoint';
import { JsMaterialEffects } from './materialEffects';
import { JsStreamingEffects } from './streamingEffects';
import { validateJsHostPorts } from './ports';
import { JsRecordingUploads } from './recordingUploads';
import type { JsRecordingUploadTarget } from './recordingUploads';
import type { JsV2Fetch } from './uploadBackendV2';
import type { OpaqueHostHandle } from './contracts';
declare const performance: { now(): number };

export interface JsDeviceAdapterOptions {
  recordingAccess?(serialNumber: string, nonce: string, signal: AbortSignal): Promise<{
    envelope: string; bindingGeneration: number; deviceId: string; isCurrent(): boolean;
    acknowledge(signature: string): Promise<string>;
  }>;
  preconnection?: PreconnectionClaim;
  bleDiagnostics?: BleDiagnostics;
  earlyReconnectProbe?: boolean;
  isGattConnected?(peripheralId: string): Promise<boolean>;
  backgroundReconnect?: () => boolean;
  onStatusInterrupted?: (id: string, error: unknown) => void;
  resolveBoundDeviceModel?: ResolveBoundDeviceModel;
  resolveBoundDeviceMac?(serialNumber: string): string | null;
  fetch?: JsV2Fetch;
  uploadFile?(target: JsRecordingUploadTarget, file: OpaqueHostHandle, context: JsHostContext,
    progress?: (completedBytes: string, totalBytes: string) => void): Promise<void>;
  /** May shorten the shared core's post-verification recovery deadline. */
  firmwareRecoveryTimeoutMs?: number;
  upload?(destination: Readonly<NativeStreamingUploadDestination>, body: Uint8Array, context: JsHostContext): Promise<void>;
  /** Joins captured provider jobs, including an already submitted POST after cancellation. */
  drainMaterial?(operationId: string, context: JsHostContext): Promise<void>;
}
type RecoveryResponse = { action:string; document_id?:string; envelope_base64?:string; recording_id?:string };
export type RecoverRecording = (serial:string, deviceId:string, signal:AbortSignal,
  resolve:(accessId:string, generation:number, ack?:{ id:string; signature:string; markerHex?:string }) => Promise<RecoveryResponse>,
) => Promise<{ action:'upload'|'waiting' } | { action:'confirmed'; recordingId:string }>;

export type JsDeviceAdapter = BotaDeviceAdapter & {
  exportFirmwareLogs(target: {id:string; serialNumber:string}, file: FirmwareLogFile, signal: AbortSignal): Promise<void>;
  openActiveDiagnostics(device: {id:string; serialNumber:string}, access:DiagnosticAccess, signal:AbortSignal): Promise<ActiveDiagnosticSession>;
  withCommandGrant: GrantControlLease;
  reconnectKnown(serial: string, id: string, signal: AbortSignal): Promise<NativeConnectedDevice>;
  readDiagnosticModel(target: {id:string; serialNumber:string}, signal:AbortSignal): Promise<string>;
  supportsLocalWifiHandoff(target: { id: string; serialNumber: string }, signal: AbortSignal, markersRequired?: boolean): Promise<boolean>;
  readInstalledFirmwareVersion(serialNumber: string): Promise<string>;
  readNonce(operationId: string): Promise<string>;
  registerMaterial(operationId: string, material: JsEncryptedUploadV2Material): string;
  context(operationId: string, signal?: AbortSignal): JsHostContext;
  profileContext(operationId: string, signal?: AbortSignal): JsHostContext;
  deliverRebind(operationId: string, accessId: string, document: string): Promise<void>;
  recoverRecording: RecoverRecording;
  recordingBinding(serial: string, deviceId: string): { generation: number; accessId: string } | undefined;
  checkOperation(operationId: string): void;
  markCleanupFailed(error: unknown): void;
};
interface OperationLease {
  device: NativeConnectedDevice;
  physicalGeneration: string;
  scope: string;
  context?: JsHostContext;
  cancelled: boolean;
  providerDrained?: boolean;
  grantReserved?: boolean;
  handoverDispatched?: boolean;
}
interface ProfileRequest {
  operationId: string;
  lease: OperationLease;
  resolve(value: NativeEncryptedUploadV2ProfileDecision): void;
  reject(error: unknown): void;
}
const transferControls = new Set([
  'readStatus', 'readRecordingState', 'readRecordingActivity', 'readFindCapabilities', 'readFindStatus', 'readFindChallenge',
  'readFindBindingChallenge', 'confirmFindBinding', 'requestFindDevice',
]);

interface QueuedControl {
  duringTransfer?: boolean;
  needsGrant?: boolean;
  diagnostic?: QueueTicket;
  name: string;
  args: readonly unknown[];
  owner: JsDeviceControls;
  connection: JsControlConnection | null;
  epoch: number;
  namespace: string;
  body?: (context: JsHostContext) => Promise<unknown>;
  signal?: AbortSignal;
  workflow?: { operationId: string; lease: OperationLease; start(ticket?: QueueTicket): Promise<unknown> };
  resolve(value: unknown): void;
  reject(error: unknown): void;
}

const controls = [
  'signFactoryChallenge', 'writeDeviceCertificateWithReceipt',
  'applyCountryConfiguration', 'deliverCloudCommandEnvelope',
  'readRegulatoryCapabilities', 'readRegulatoryStatus', 'readRegulatoryChallenge', 'applyRegulatoryConfiguration',
  'readStatus', 'isProvisioned', 'readPublicKey', 'readAuthNonce', 'setApiEndpoint',
  'deliverCertificate', 'deliverBackendPublicKey', 'writeGrant', 'syncTime',
  'requestStartRecording', 'requestStopRecording', 'readRecordingState', 'readRecordingActivity',
  'readFindChallenge', 'readFindBindingChallenge', 'confirmFindBinding', 'readFindCapabilities', 'readFindStatus', 'requestFindDevice',
  'startRecordingStateUpdates', 'stopRecordingStateUpdates', 'configureSecureWiFi', 'configureWiFi', 'connectSavedWiFi', 'disconnectWiFi',
  'readConnectionSettings', 'writeConnectionSettings', 'readWiFiStatus', 'readWiFiProvisioningVersion', 'scanWiFiNetworks',
  'readSavedWiFiCapabilities', 'listSavedWiFi', 'forgetWiFi',
  'startStatusUpdates', 'stopStatusUpdates', 'startWiFiStatusUpdates', 'stopWiFiStatusUpdates',
  'startDeviceLogs', 'stopDeviceLogs',
  'readDiagnosticEvents', 'acknowledgeDiagnosticEvents',
] as const;
const eventNames = [
  'onDeviceDiscovered', 'onDeviceDisconnected', 'onDeviceStatusUpdated', 'onRecordingStateUpdated',
  'onProvisioningMaterialRequested', 'onFactoryResetGrantRequested', 'onFactoryResetResultPersistenceRequested',
  'onRecordingTransferProgress', 'onEncryptedUploadV2ProfileRequested', 'onEncryptedUploadV2Progress',
  'onRecordingUploadProgress', 'onStreamingProgress', 'onStreamingChunkDestinationRequested',
  'onStreamingFinalizeRequested', 'onUploadOwnershipProgress', 'onFirmwareUpdateProgress',
  'onDeviceLog', 'onWiFiStatusUpdated',
] as const;

/** Compatibility API mapping. All workflows execute the generated core over primitive ports. */
export function createJsDeviceAdapter(core: RawJsCoreFactory, ports: BotaJsHostPorts,
  options: JsDeviceAdapterOptions = {}): JsDeviceAdapter {
  validateJsHostPorts(ports);
  const rawPorts = ports;
  let pending = options.preconnection;
  const discard = async () => {
    const claim = pending;
    if (!claim) return;
    await claim.handle.cancel();
    if (pending === claim) pending = undefined;
  };
  const metadata = object(core.codec('protocolMetadata', {}));
  const earlyReconnectProbe = options.earlyReconnectProbe !== false;
  const resolveBoundDeviceMac = options.resolveBoundDeviceMac;
  const androidGattLookup = options.isGattConnected?.bind(options);
  const diagnostics = options.bleDiagnostics && new BleMonitor(options.bleDiagnostics, metadata, controls);
  // Local Wi-Fi also spreads this port bag. Preserve all optional capabilities
  // and the original receiver for class-backed methods.
  if (diagnostics) ports = {
    ...ports, apiVersion: ports.apiVersion, platform: ports.platform, persistence: ports.persistence,
    signal: ports.signal, randomBytes: ports.randomBytes.bind(ports), checkScope: ports.checkScope?.bind(ports),
    network: ports.network, material: ports.material, files: ports.files, lifecycle: ports.lifecycle, localWifi: ports.localWifi,
    onFirmwareDiagnostic: ports.onFirmwareDiagnostic?.bind(ports), ble: diagnostics.wrap(ports.ble),
  };
  const executor = new BotaJsHostExecutor(core, ports, diagnostics);
  let connection: JsControlConnection | null = null;
  let connectionGeneration = 0n;
  let exportingLogs = false;
  let diagnosticOwner: AbortController | undefined;
  let diagnosticTx = 0;
  let configured = false;
  let destroyed = false;
  let closing = false;
  let disconnecting = false;
  let lostLinkCleanup: Promise<void> | undefined;
  let lostLinkGeneration: string | undefined;
  let closingLink: { generation: string; lost: boolean } | undefined;
  let controlEpoch = 0;
  const controlQueue: QueuedControl[] = [];
  let activeControl: { operationId?: string; workflow?: QueuedControl['workflow']; settled: Promise<void>; diagnostic?: QueueTicket } | undefined;
  let transferControl: { needsGrant: boolean; settled: Promise<void> } | undefined;
  const predecessor = () => controlQueue[controlQueue.length - 1]?.diagnostic ?? activeControl?.diagnostic;
  let destroyPromise: Promise<void> | undefined;
  let scanPromise: Promise<unknown> | undefined;
  let disconnectObserver: JsHostSubscription | undefined;
  let presenceSequence = 0;
  let presenceSession = '';
  let registration = 0n;
  let firmwareOperation: { controller: AbortController; work: Promise<void> } | undefined;
  const listeners = new Map<string, Set<(value: unknown) => void>>();
  const operationLeases = new Map<string, OperationLease>();
  const profiles = new Map<string, ProfileRequest>();
  const materials = new Map<string, { operationId: string; material: JsEncryptedUploadV2Material }>();
  const v2Hosts = new Map<string, JsEncryptedUploadV2Host>();
  const retiredPhysicalGenerations = new Set<string>();
  let recordingUploads: JsRecordingUploads | undefined;
  let recordingContext: ((operation: string, operationId: string) => Promise<JsHostContext>) | undefined;
  const emit = (event: string, value: unknown) => {
    for (const listener of listeners.get(event) ?? []) listener(value);
  };
  let deviceControls = new JsDeviceControls({ ports, core, connection: () => connection,
    onStatusInterrupted: options.onStatusInterrupted, resolveBoundDeviceModel: options.resolveBoundDeviceModel,
    emit, gatt: (context, body) => executor.gatt(context, body),
    onCleanupFailure: error => executor.markCleanupFailed(error) });
  const fileEffects = ports.files ? new JsFileEffects(ports.files, ports.persistence.namespace,
    handle => recordingUploads?.acquireWritable(handle) ?? (() => {}), ports.onFirmwareDiagnostic) : undefined;
  const checkLease = (lease: OperationLease, operation: string) => {
    const offline = lease.handoverDispatched && !connection && retiredPhysicalGenerations.has(lease.physicalGeneration);
    if ((!offline && (connection?.generation !== lease.physicalGeneration || connection.device.id !== lease.device.id ||
        connection.device.serialNumber !== lease.device.serialNumber)) || ports.persistence.namespace !== lease.scope ||
        ports.signal?.aborted || destroyed) throw new BotaJsHostError('identity_mismatch', operation);
    ports.checkScope?.();
  };
  const checkWorkflowOwner = (context: JsHostContext, serialNumber: string) => {
    executor.check(context);
    const lease = operationLeases.get(context.operationId);
    if (!lease || lease.device.serialNumber !== serialNumber) throw new BotaJsHostError('stale_host_owner', context.operation);
    checkLease(lease, context.operation);
    lease.context = context;
  };
  const materialEffects = new JsMaterialEffects({ core, emit, checkOwner: checkWorkflowOwner });
  executor.registerHandler('HostMaterial', materialEffects.handler);
  const streamingEffects = ports.files && options.upload ? new JsStreamingEffects({ core, files: ports.files,
    namespace: ports.persistence.namespace, emit, checkOwner: checkWorkflowOwner, upload: options.upload }) : undefined;
  if (fileEffects) {
    executor.registerHandler('RecordingSink', streamingEffects ? streamingEffects.recordingSink(fileEffects.recordingSink) : fileEffects.recordingSink);
    executor.registerHandler('FirmwareBlob', fileEffects.firmwareBlob);
  }
  executor.registerHandler('EncryptedUploadV2', (effect, context) => {
    const host = v2Hosts.get(context.operationId);
    if (!host) throw new BotaJsHostError('missing_primitive:EncryptedUploadV2', context.operation);
    return host.handle(effect, context);
  });
  const ready = () => {
    if (!configured || destroyed || closing) throw new BotaJsHostError('not_configured', 'Configure');
  };
  const captured = (device?: NativeConnectedDevice): NativeConnectedDevice => {
    ready();
    if (!connection) throw new BotaJsHostError('not_connected', 'Connect');
    if (device && (device.id !== connection.device.id || device.serialNumber !== connection.device.serialNumber)) {
      throw new BotaJsHostError('identity_mismatch', 'Connect');
    }
    return connection.device;
  };
  const direct = <T>(operation: string, body: (context: JsHostContext) => Promise<T>) => {
    ready();
    return executor.direct(operation, body);
  };
  const cancelQueuedControls = (code = 'operation_cancelled') => {
    controlEpoch++;
    for (const queued of controlQueue.splice(0)) queued.reject(new BotaJsHostError(code, queued.name));
  };
  const scopeChanged = () => { void discard().catch(() => {}); diagnosticOwner?.abort(); cancelQueuedControls('scope_changed'); };
  ports.signal?.addEventListener('abort', scopeChanged, { once: true });
  const checkQueuedControl = (queued: QueuedControl, duringTransfer = false) => {
    ready();
    if (queued.signal?.aborted || disconnecting || queued.epoch !== controlEpoch) throw new BotaJsHostError('operation_cancelled', queued.name);
    if (queued.owner !== deviceControls || queued.namespace !== ports.persistence.namespace ||
        queued.connection?.generation !== connection?.generation ||
        queued.connection?.device.id !== connection?.device.id ||
        queued.connection?.device.serialNumber !== connection?.device.serialNumber) {
      throw new BotaJsHostError('identity_mismatch', queued.name);
    }
    if (!duringTransfer) executor.checkControlAdmission(queued.name);
  };
  const executeControl = (queued: QueuedControl, context: JsHostContext) =>
    queued.body ? queued.body(context) : queued.owner.execute(queued.name, queued.args, context);
  const pumpControls = () => {
    if (transferControl) return;
    if (activeControl?.workflow) {
      const { operationId: id, lease } = activeControl.workflow;
      if (!lease.context || lease.cancelled || !executor.canControlFileTransfer(id)) return;
      const index = controlQueue.findIndex(q => q.duringTransfer && !(q.needsGrant && lease.grantReserved));
      if (index < 0) return;
      const queued = controlQueue.splice(index, 1)[0]!;
      if (queued.diagnostic) diagnostics!.admit(queued.diagnostic);
      const work = executor.duringFileTransfer(id, ctx => {
        checkQueuedControl(queued, true);
        return executeControl(queued, ctx);
      }, queued.signal);
      const settled = work.then(queued.resolve, queued.reject);
      transferControl = { needsGrant: !!queued.needsGrant, settled };
      void settled.then(() => { transferControl = undefined; pumpControls(); });
      return;
    }
    while (!activeControl && controlQueue.length) {
      const queued = controlQueue.shift()!;
      try { checkQueuedControl(queued); }
      catch (error) { queued.reject(error); continue; }
      const diagnostic = queued.diagnostic;
      if (diagnostic) diagnostics!.admit(diagnostic);
      const work = queued.workflow ? queued.workflow.start(diagnostic)
        : executor.direct(queued.name, context => {
          if (diagnostic) diagnostics!.bind(diagnostic, context);
          return executeControl(queued, context);
        }, { signal: queued.signal });
      const active = { operationId: executor.activeOperationId, workflow: queued.workflow, settled: Promise.resolve(), diagnostic };
      activeControl = active;
      active.settled = work.then(queued.resolve, queued.reject).then(() => {
        if (activeControl === active) activeControl = undefined;
        pumpControls();
      });
    }
  };
  const queueControl = async (name: string, args: readonly unknown[],
    body?: (context: JsHostContext) => Promise<unknown>, signal?: AbortSignal, traceId?: string): Promise<unknown> => {
    ready();
    const removingObserver = [
      'stopStatusUpdates', 'stopRecordingStateUpdates', 'stopWiFiStatusUpdates', 'stopDeviceLogs',
    ].includes(name);
    if (!connection && lostLinkCleanup && removingObserver) return lostLinkCleanup;
    if (disconnecting) throw new BotaJsHostError('operation_cancelled', name);
    const needsGrant = (name === 'readAuthNonce' && body !== undefined) ||
      name === 'requestStartRecording' || name === 'requestStopRecording' || name === 'deliverCloudCommandEnvelope';
    const duringTransfer = needsGrant || transferControls.has(name);
    try {
      const lease = activeControl?.workflow?.lease;
      if (duringTransfer && lease) checkLease(lease, name);
      else executor.checkControlAdmission(name, activeControl?.operationId);
    }
    catch (error) {
      if (error instanceof BotaJsHostError && error.code === 'operation_in_progress') {
        const removal = deviceControls.releasePassiveObserver(name);
        if (removal) return removal;
      }
      throw error;
    }
    if (controlQueue.length >= 32) throw new BotaJsHostError('operation_in_progress', name);
    const owner = deviceControls;
    const physical = connection ? { device: { ...connection.device }, generation: connection.generation } : null;
    if (!physical && !name.startsWith('stop')) throw new BotaJsHostError('not_connected', name);
    // No caller-owned object may retarget a queued device, settings frame or grant.
    const capturedArgs = args.map(value => value === undefined ? undefined : JSON.parse(JSON.stringify(value)) as unknown);
    return new Promise((resolve, reject) => {
      const diagnostic = diagnostics?.control(traceId ? 'RecordingControl' : name, predecessor(), traceId);
      const queued: QueuedControl = { name, duringTransfer, needsGrant, args: capturedArgs, body, owner, connection: physical, epoch: controlEpoch,
        namespace: ports.persistence.namespace, signal, diagnostic,
        resolve(value) { signal?.removeEventListener('abort', withdraw); resolve(value); },
        reject(error) {
          if (diagnostic) diagnostics!.reject(diagnostic, error);
          signal?.removeEventListener('abort', withdraw);
          reject(error);
        },
      };
      const withdraw = () => {
        const index = controlQueue.indexOf(queued);
        if (index < 0) return; // The executor owns cleanup of an active operation.
        controlQueue.splice(index, 1);
        queued.reject(new BotaJsHostError('operation_cancelled', name));
      };
      controlQueue.push(queued);
      signal?.addEventListener('abort', withdraw, { once: true });
      if (signal?.aborted) withdraw();
      pumpControls();
    }).catch((error: unknown) => {
      // Loss can cancel a queued removal or invalidate the active executor
      // after native removal. Join the cleanup for that exact physical link.
      // Explicit disconnect, scope changes and writes retain their rejection.
      if (removingObserver && physical && physical.generation === lostLinkGeneration && lostLinkCleanup &&
          error instanceof BotaJsHostError && error.operation === name &&
          (error.code === 'operation_cancelled' || error.code === 'stale_host_owner')) return lostLinkCleanup;
      throw error;
    });
  };
  const queueWorkflow = <T>(lease: OperationLease, operationId: string, start: (ticket?: QueueTicket) => Promise<T>): Promise<T> => {
    ready();
    if (disconnecting) throw new BotaJsHostError('operation_cancelled', 'TransferRecording');
    executor.checkControlAdmission('TransferRecording', activeControl?.operationId);
    if (activeControl?.workflow || controlQueue.some(queued => queued.workflow) || controlQueue.length >= 32) {
      throw new BotaJsHostError('operation_in_progress', 'TransferRecording');
    }
    return new Promise((resolve, reject) => {
      const diagnostic = diagnostics?.control('TransferRecording', predecessor());
      controlQueue.push({ name: 'TransferRecording', args: [], owner: deviceControls, diagnostic,
        connection: connection ? { device: { ...connection.device }, generation: connection.generation } : null,
        epoch: controlEpoch, namespace: ports.persistence.namespace,
        workflow: { operationId, lease, start }, resolve(value) { resolve(value as T); }, reject(error) {
          if (diagnostic) diagnostics!.reject(diagnostic, error);
          reject(error);
        } });
      pumpControls();
    });
  };
  // A completed-file upload and recording can use the same nonce and signed-blob
  // characteristic. Hold the transfer reservation from nonce read to grant consumption.
  const reserveTransferGrant = async (lease: OperationLease) => {
    lease.grantReserved = true;
    if (transferControl?.needsGrant) await transferControl.settled;
    checkLease(lease, 'TransferRecording');
  };
  const address = (device: NativeConnectedDevice, service: string, characteristic: string): GattAddress => ({
    peripheralId: device.id, serviceUuid: text(metadata[service]), characteristicUuid: text(metadata[characteristic]),
  });
  let access: { generation: string; serial: string; id: string; binding: number; accessId: string; expiry: number; isCurrent(): boolean } | undefined;
  const protectedSerials = new Set<string>();
  const authorizeRecording = async (device: NativeConnectedDevice, context: JsHostContext, lease?: OperationLease) => {
    const link = connection;
    const check = () => {
      executor.check(context);
      if (lease) checkLease(lease, context.operation);
      if (!link || link.generation !== connection?.generation || device.id !== link.device.id ||
          device.serialNumber !== link.device.serialNumber) throw new BotaJsHostError('identity_mismatch', context.operation);
    };
    check();
    if (access?.generation === link!.generation && access.isCurrent() && access.expiry > performance.now()) {
      return access.binding;
    }
    const endpoint = address(device, 'SERVICE_BOTA_UPLOAD_EXTENSIONS', 'CHAR_RECORDING_ACCESS_CHALLENGE');
    if (lease) await reserveTransferGrant(lease);
    try {
      let challenge;
      try { challenge = await executor.gatt(context, () => ports.ble.read(endpoint, context)); }
      catch (error) {
        check();
        const absent = error as Partial<GattAddress> & { code?: string };
        if (!protectedSerials.has(device.serialNumber) && absent?.peripheralId === device.id &&
            ((absent.code === 'characteristic_not_found' && absent.characteristicUuid === endpoint.characteristicUuid) ||
             (absent.code === 'service_not_found' && absent.serviceUuid === endpoint.serviceUuid))) return;
        throw error;
      }
      protectedSerials.add(device.serialNumber);
      check();
      if (!options.recordingAccess) throw new BotaJsHostError('unsupported_capability', context.operation);
      if (!(challenge instanceof Uint8Array)) throw new BotaJsHostError('invalid_capability_value', context.operation);
      const nonce = text(object(core.codec('recordingAccessChallenge', { bytes: Array.from(challenge) })).nonce);
      const expiry = performance.now() + 45000;
      const grant = await options.recordingAccess(device.serialNumber, nonce, context.signal);
      check();
      if (!grant.isCurrent() || !grant.deviceId || !Number.isSafeInteger(grant.bindingGeneration) ||
          grant.bindingGeneration < 1 || performance.now() >= expiry) throw new BotaJsHostError('identity_mismatch', context.operation);
      await deviceControls.deliverRecordingAccess(grant.envelope, link!, context);
      check();
      if (!grant.isCurrent() || performance.now() >= expiry) throw new BotaJsHostError('identity_mismatch', context.operation);
      const ack = await executor.gatt(context, () => ports.ble.read(endpoint, context));
      check();
      if (!grant.isCurrent() || !(ack instanceof Uint8Array)) throw new BotaJsHostError('identity_mismatch', context.operation);
      const signature = text(core.codec('decodeHex', { bytes: Array.from(ack), length: 64 }));
      const accessId = await grant.acknowledge(signature);
      check();
      if (!grant.isCurrent() || performance.now() >= expiry || !/^[0-9a-f]{64}$/.test(accessId)) {
        throw new BotaJsHostError('identity_mismatch', context.operation);
      }
      access = { accessId, generation: link!.generation, serial: device.serialNumber, id: grant.deviceId,
        binding: grant.bindingGeneration, expiry, isCurrent: grant.isCurrent };
      return access.binding;
    } finally {
      if (lease) { lease.grantReserved = false; pumpControls(); }
    }
  };
  const uploadCapabilities = (device: NativeConnectedDevice, context: JsHostContext) => readUploadCapabilities(
    endpoint => executor.gatt(context, () => ports.ble.read(endpoint, context)),
    address(device, 'SERVICE_BOTA_STORAGE', 'CHAR_STORAGE_TRANSFER_CAPABILITIES_V2'),
    address(device, 'SERVICE_BOTA_UPLOAD_EXTENSIONS', 'CHAR_STORAGE_TRANSFER_CAPABILITIES_EXT'));
  const readLocalWifiCapability = async (device: NativeConnectedDevice, context: JsHostContext) => {
    const value = await executor.gatt(context, () => ports.ble.read(
      address(device, 'SERVICE_BOTA_LOCAL_WIFI', 'CHAR_LOCAL_WIFI_CAPABILITIES'), context));
    if (!(value instanceof Uint8Array)) throw new BotaJsHostError('invalid_capability_value', context.operation);
    core.codec('localWifiTransfer', { op: 'Capabilities', bytes: Array.from(value), att_mtu: device.mtu });
    return value;
  };
  const readLocalWifiMarkers = async (device: NativeConnectedDevice, context: JsHostContext) => {
    const endpoint = address(device, 'SERVICE_BOTA_LOCAL_WIFI', 'CHAR_LOCAL_WIFI_MARKERS');
    let value: unknown;
    try {
      value = await executor.gatt(context, () => ports.ble.read(endpoint, context));
    } catch (error) {
      const failure = error as Partial<GattAddress> & { code?: string };
      if (failure?.code !== 'characteristic_not_found' || failure.peripheralId !== endpoint.peripheralId ||
          failure.characteristicUuid !== endpoint.characteristicUuid) throw error;
    }
    return checkLocalWifiMarkers(core, value, context);
  };
  const closeControls = async (context: JsHostContext) => {
    await deviceControls.close(context);
    deviceControls = new JsDeviceControls({ ports, core, connection: () => connection,
      onStatusInterrupted: options.onStatusInterrupted, resolveBoundDeviceModel: options.resolveBoundDeviceModel,
      emit, gatt: (lease, body) => executor.gatt(lease, body),
      onCleanupFailure: error => executor.markCleanupFailed(error) });
  };
  const clearConnection = async (context: JsHostContext) => {
    diagnosticOwner?.abort();
    await closeControls(context);
    const link = connection;
    const device = link?.device;
    if (link && device) {
      const attempt = { generation: link.generation, lost: false };
      closingLink = attempt;
      try {
        await executor.gatt(context, () => ports.ble.disconnect(device.id, context));
      } catch (error) {
        if (!attempt.lost) throw error;
      } finally {
        closingLink = undefined;
      }
      retiredPhysicalGenerations.add(link.generation);
      if (connection === link) executor.didDisconnect(device.id);
    }
    try { await disconnectObserver?.remove(); } catch (error) { executor.markCleanupFailed(error); throw error; }
    disconnectObserver = undefined;
    connection = null;
    presenceSession = '';
    connectionGeneration++;
    return device !== undefined;
  };
  const adoptConnection = (initial: NativeConnectedDevice, operation: string,
    expectedVersion?: string, signal?: AbortSignal): Promise<NativeConnectedDevice> =>
    executor.direct(operation, async context => {
      const generation = (++connectionGeneration).toString();
      try {
        // These monitors belonged to the earlier physical connection. Close their
        // captured subscriptions without issuing commands to that departed link.
        await deviceControls.close();
        try { await disconnectObserver?.remove(); } catch (error) { executor.markCleanupFailed(error); throw error; }
        disconnectObserver = undefined;
        deviceControls = new JsDeviceControls({ ports, core, connection: () => connection,
          onStatusInterrupted: options.onStatusInterrupted, resolveBoundDeviceModel: options.resolveBoundDeviceModel,
          emit, gatt: (lease, body) => executor.gatt(lease, body),
          onCleanupFailure: error => executor.markCleanupFailed(error) });
        if (ports.ble.ensureSecure) {
          await executor.gatt(context, () => ports.ble.ensureSecure!(initial.id, context));
          executor.check(context);
        }
        connection = { device: initial, generation };
        presenceSession = '';
        const identity = await deviceControls.execute('readIdentity', [initial], context) as Partial<NativeConnectedDevice>;
        if (identity.serialNumber !== initial.serialNumber ||
            (expectedVersion !== undefined && identity.firmwareVersion !== expectedVersion)) {
          throw new BotaJsHostError('identity_mismatch', operation);
        }
        const mtu = ports.ble.getMtu ? await executor.gatt(context, () => ports.ble.getMtu!(initial.id, context)) : 23;
        if (!Number.isInteger(mtu) || mtu < 23 || mtu > 517) throw new BotaJsHostError('invalid_mtu', operation);
        const adoption = object(core.codec('planConnectionAdoption', {}));
        if (adoption.initializeTimeSync === true) {
          try { await deviceControls.execute('syncTime', [initial], context); }
          catch (error) {
            executor.check(context);
            if (adoption.continueOnTimeSyncFailure !== true) throw error;
          }
        }
        const provisioned = await deviceControls.execute('isProvisioned', [initial], context) as boolean;
        const wifiUpload = ports.ble.hasService
          ? await executor.gatt(context, () => ports.ble.hasService!(initial.id, text(metadata.SERVICE_BOTA_WIFI_CONFIG), context))
          : false;
        const device = { ...initial, ...identity, mtu, isProvisioned: provisioned,
          capabilities: { bleSync: true, wifiUpload, lteUpload: identity.deviceType === 'bota_pin_4g', remoteRecord: true } };
        const random = await ports.randomBytes(16);
        if (!(random instanceof Uint8Array) || random.length !== 16) throw new BotaJsHostError('invalid_entropy', operation);
        // The API accepts only a dashed UUID here, so format the random bytes as version 4.
        const session = Array.from(random, (byte, index) =>
          (index === 6 ? byte & 0x0f | 0x40 : index === 8 ? byte & 0x3f | 0x80 : byte).toString(16).padStart(2, '0'))
          .join('').replace(/^(.{8})(.{4})(.{4})(.{4})(.{12})$/, '$1-$2-$3-$4-$5');
        if (ports.ble.observeDisconnect) disconnectObserver = await ports.ble.observeDisconnect(device.id, error => {
          if (connection?.generation !== generation) return;
          if (closingLink?.generation === generation) {
            closingLink.lost = true;
            return;
          }
          cancelQueuedControls();
          retiredPhysicalGenerations.add(generation);
          diagnosticOwner?.abort();
          connection = null;
          presenceSession = '';
          connectionGeneration++;
          lostLinkGeneration = generation;
          lostLinkCleanup = Promise.all([deviceControls.close(), executor.peripheralDisconnected(device.id)])
            .then(() => {});
          void lostLinkCleanup.catch(failure => executor.markCleanupFailed(failure));
          emit('onDeviceDisconnected', error ? { error } : {});
        }, context);
        executor.check(context);
        if (connection?.generation !== generation || executor.connectedPeripheralId !== initial.id) {
          throw new BotaJsHostError('identity_mismatch', operation);
        }
        connection = { device, generation };
        presenceSession = session;
        presenceSequence = 0;
        return device;
      } catch (error) {
        const cleanup = { ...context, signal: new AbortController().signal };
        try { await disconnectObserver?.remove(); disconnectObserver = undefined; }
        catch (failure) { executor.markCleanupFailed(failure); }
        if (executor.connectedPeripheralId === initial.id) {
          try {
            await executor.gatt(cleanup, () => ports.ble.disconnect(initial.id, cleanup));
            executor.didDisconnect(initial.id);
          } catch (failure) { executor.markCleanupFailed(failure); }
        }
        connection = null;
        presenceSession = '';
        connectionGeneration++;
        throw error;
      }
    }, { ...(signal ? { signal } : {}) });
  const establishLink = async (command: JsValue, operation: 'Connect' | 'Reconnect',
    connectionOptions?: { knownPeripheralId: string; signal: AbortSignal } |
      Pick<JsWorkflowOptions, 'initialAutoReconnect' | 'retryAutoReconnect' | 'nestedAutoReconnect' | 'foregroundProbe' | 'savedConnection' | 'systemCandidate' | 'reconnectTarget'> &
        { signal?: never }): Promise<NativeConnectedDevice> => {
    ready();
    if (connection) {
      const retired = await direct('Disconnect', clearConnection);
      if (retired) emit('onDeviceDisconnected', {});
    }
    const result = await executor.run(command, { operation, ...connectionOptions });
    return finishEstablish(result, operation, connectionOptions?.signal);
  };
  const finishEstablish = async (result: JsWorkflowResult, operation: 'Connect' | 'Reconnect', signal?: AbortSignal) => {
    const notification = result.notifications.map(value => object(value).ConnectionEstablished).find(value => value !== undefined);
    if (!notification) throw new BotaJsHostError('connection_not_verified', operation);
    const fields = object(notification);
    const candidate = object(fields.candidate!);
    const initial: NativeConnectedDevice = { id: text(candidate.peripheral_id), serialNumber: text(fields.device),
      deviceType: 'unknown', firmwareVersion: '', isProvisioned: false, connectionState: 'connected', mtu: 23 };
    // Once Rust hands us the physical link, complete adoption or its cleanup
    // even if the caller cancels between the two executor leases.
    const device = await adoptConnection(initial, 'ReadIdentity');
    if (signal?.aborted) {
      await direct('Disconnect', clearConnection);
      throw new BotaJsHostError('operation_cancelled', operation);
    }
    return device;
  };
  const establish = (...args: Parameters<typeof establishLink>) => {
    // Scan-based and known-device reconnects both end after secure adoption.
    // Explicit connects have no connection options and retain their own timings.
    const finish = args[2] && diagnostics?.startReconnect();
    const work = establishLink(...args);
    if (finish) void work.then(() => finish(), finish);
    return work;
  };
  const adapter: JsDeviceAdapter = {
    async exportFirmwareLogs({ id, serialNumber }, file, signal) {
      if (exportingLogs || diagnosticOwner) throw diagnosticError('operation_in_progress');
      exportingLogs = true;
      const namespace = ports.persistence.namespace;
      let checkpoint: LogCheckpoint | undefined;
      let reconnects = 0;
      const scope = () => {
        ready();
        if (signal.aborted || ports.signal?.aborted || namespace !== ports.persistence.namespace)
          throw diagnosticError('interrupted');
      };
      try {
        while (true) {
          scope();
          const link = connection;
          if (!link || link.device.id !== id || link.device.serialNumber !== serialNumber || !link.device.isProvisioned)
            throw diagnosticError('not_connected');
          try {
            await queueControl('FirmwareLogs', [], ctx => receiveFirmwareLogs({
              id, mtu: link.device.mtu ?? 23, file, checkpoint, ble: ports.ble,
              codec: core.codec.bind(core), metadata,
              gatt: work => executor.gatt(ctx, work),
              check() { scope(); executor.check(ctx); },
              cancel() { void executor.cancel(ctx.operationId).catch(error => executor.markCleanupFailed(error)); },
              cleanupFailed: error => executor.markCleanupFailed(error),
            }, ctx, value => { checkpoint = value; }), signal);
            return;
          } catch (error) {
            scope();
            if (link.generation !== lostLinkGeneration || ++reconnects > 3) throw error;
            // Let the existing connection manager reconnect outside the control queue.
            const deadline = Date.now() + 30000;
            while (!presenceSession) {
              scope();
              if (Date.now() >= deadline) throw diagnosticError('not_connected');
              await new Promise<void>(resolve => setTimeout(resolve, 200));
            }
          }
        }
      } finally { exportingLogs = false; }
    },
    async openActiveDiagnostics(target, access, signal) {
      ready();
      if (signal.aborted) throw diagnosticError('interrupted');
      if (diagnosticOwner || exportingLogs) throw diagnosticError('operation_in_progress');
      const link = connection;
      if (!link || link.device.id !== target.id || link.device.serialNumber !== target.serialNumber) throw diagnosticError('not_connected');
      const controller = new AbortController();
      const check = () => {
        ready();
        if (controller.signal.aborted || link.generation !== connection?.generation ||
            connection.device.id !== target.id || connection.device.serialNumber !== target.serialNumber) throw diagnosticError('interrupted');
      };
      const channel = new DiagnosticChannel({
        deviceId: target.id, mtu: link.device.mtu ?? 23, check, nextTx: () => {
          if (++diagnosticTx > 0xffffffff) throw diagnosticError('transaction_exhausted');
          return diagnosticTx;
        },
        queue: <T>(work: (ctx:JsHostContext)=>Promise<T>, local:AbortSignal) =>
          queueControl('ActiveDiagnostics', [], async ctx=>{ check(); return work(ctx); },local) as Promise<T>,
        gatt: (ctx, work) => executor.gatt(ctx,work), ble:ports.ble, codec:core.codec.bind(core),
        cleanupFailed:error=>executor.markCleanupFailed(error),
      }, access.profile);
      const cancel = () => controller.abort();
      const release = () => {
        signal.removeEventListener('abort',cancel);
        controller.signal.removeEventListener('abort',stop);
        if (diagnosticOwner===controller) diagnosticOwner=undefined;
      };
      const session = new ActiveDiagnosticSession(channel,async()=>{
        check(); const bytes=await ports.randomBytes(16); check();
        if(bytes.length!==16 || !bytes.some(Boolean)) throw diagnosticError('entropy_unavailable');
        return Array.from(bytes,b=>b.toString(16).padStart(2,'0')).join('');
      },check,controller.signal,release);
      const stop = () => { void session.close().catch(e=>executor.markCleanupFailed(e)); };
      diagnosticOwner=controller;
      signal.addEventListener('abort',cancel,{once:true});
      controller.signal.addEventListener('abort',stop,{once:true});
      try { await session.open(access); check(); return session; }
      catch(error) { await session.close(); throw error; }
    },
    markCleanupFailed(error) { executor.markCleanupFailed(error); },
    async recoverRecording(serial, deviceId, signal, resolve) {
      const device = captured();
      if (device.serialNumber !== serial) throw new BotaJsHostError('identity_mismatch', 'TransferRecording');
      return executor.direct('TransferRecording', async context => {
        await deviceControls.execute('readIdentity', [device], context);
        const binding = await authorizeRecording(device, context);
        if (binding === undefined) return { action:'upload' as const };
        const owner = access;
        const link = connection;
        function check() {
          executor.check(context);
          if (!link || connection !== link || !owner || owner !== access || owner.serial !== serial ||
              owner.generation !== link.generation || owner.id !== deviceId || signal.aborted ||
              !owner.isCurrent() || owner.expiry <= performance.now()) throw new BotaJsHostError('identity_mismatch', context.operation);
        }
        check();
        const decision = await resolve(owner!.accessId, binding);
        check();
        if (decision.action === 'upload') return { action:'upload' as const };
        if (decision.action === 'waiting') return { action:'waiting' as const };
        const id = decision.document_id;
        if ((decision.action !== 'confirm' && decision.action !== 'markers') ||
            !id || !/^[0-9a-f]{64}$/.test(id) || !decision.envelope_base64) {
          throw new BotaJsHostError('identity_mismatch', context.operation);
        }
        await deviceControls.deliverRecordingAccess(decision.envelope_base64, link!, context);
        const endpoint = address(device, 'SERVICE_BOTA_UPLOAD_EXTENSIONS', 'CHAR_RECORDING_ACCESS_CHALLENGE');
        const read = async (command:number) => {
          check();
          const bytes = await executor.gatt(context, () => ports.ble.read(endpoint, context));
          check();
          if (!(bytes instanceof Uint8Array)) throw new BotaJsHostError('invalid_input',context.operation);
          return text(object(core.codec('recordingAccessReply',{command,bytes:Array.from(bytes)})).hex);
        };
        const signature = await read(2);
        const chunks:string[] = [];
        if (decision.action === 'markers') {
          for (let i=0; i<=4096; i++) {
            const chunk = await read(3+i);
            if (!chunk) break;
            if (i === 4096) throw new BotaJsHostError('invalid_input',context.operation);
            chunks.push(chunk);
          }
          if (!chunks.length) throw new BotaJsHostError('invalid_input',context.operation);
        }
        check();
        const result = await resolve(owner!.accessId,binding,{id,signature,...(chunks.length ? {markerHex:chunks.join('')} : {})});
        check();
        if (decision.action === 'confirm' && result.action === 'confirmed' && result.recording_id) {
          return { action:'confirmed' as const, recordingId:result.recording_id };
        }
        if (decision.action === 'markers' && result.action === 'waiting') return { action:'waiting' as const };
        throw new BotaJsHostError('identity_mismatch',context.operation);
      },{ signal });
    },
    recordingBinding(serial, deviceId) {
      if (!protectedSerials.has(serial)) return;
      if (access?.serial !== serial || access.generation !== connection?.generation) {
        throw new BotaJsHostError('identity_mismatch', 'TransferRecording');
      }
      if (access.id !== deviceId || !access.isCurrent() || access.expiry <= performance.now()) throw new BotaJsHostError('identity_mismatch', 'TransferRecording');
      return { generation: access.binding, accessId: access.accessId };
    },
    checkOperation(operationId) {
      const lease = operationLeases.get(operationId);
      if (!lease) throw new BotaJsHostError('stale_material_request', 'TransferRecording');
      if (lease.cancelled || lease.context?.signal.aborted) throw new BotaJsHostError('operation_cancelled', lease.context?.operation ?? 'TransferRecording');
      checkLease(lease, lease.context?.operation ?? 'TransferRecording');
    },
    context(operationId, signal) {
      const lease = operationLeases.get(operationId);
      if (!lease) throw new BotaJsHostError('stale_material_request', 'TransferRecording');
      if (signal) checkLease(lease, lease.context?.operation ?? 'TransferRecording');
      else adapter.checkOperation(operationId);
      const context = lease.context;
      if (!context) throw new BotaJsHostError('stale_material_request', 'TransferRecording');
      return signal ? Object.freeze({ ...context, signal }) : context;
    },
    profileContext(operationId, signal) { return adapter.context(operationId, signal); },
    async withCommandGrant<T>(device: Parameters<GrantControlLease>[0], attempt: Parameters<GrantControlLease>[1],
      work: (controls: OwnedCommandControls) => Promise<T>, traceId?: string): Promise<T> {
      const physical = { ...captured(device) };
      const owner = deviceControls;
      // Reserve the adapter, including the HTTP gap: Wi-Fi, reset, and protected
      // uploads use the same physical nonce and cannot interleave a separate read.
      return await queueControl('readAuthNonce', [physical], async context => {
        context.signal.addEventListener('abort', attempt.cancel, { once: true });
        try {
          if (context.signal.aborted) attempt.cancel();
          return await work({
            assertRecordingWriteReady: () => owner.assertRecordingWriteReady(physical, context),
            nonce: check => owner.execute('readAuthNonce', [physical, check], context) as Promise<string | null>,
            record: (action, grant, timing) => owner.execute(action === 'start' ? 'requestStartRecording' : 'requestStopRecording',
              [physical, grant], context, timing) as ReturnType<OwnedCommandControls['record']>,
            transitions: {
              activity: () => owner.execute('readRecordingActivity', [physical], context) as Promise<RecordingActivity | null>,
              send: (action, grant, check, timing) => owner.execute(action === 'pause' ? 'requestPauseRecording' : 'requestResumeRecording',
                [physical, grant, check], context, timing) as Promise<TransitionReceipt>,
            },
            relay: async envelope => { await owner.execute('deliverCloudCommandEnvelope', [physical, envelope], context); },
          });
        } finally { context.signal.removeEventListener('abort', attempt.cancel); }
      }, attempt.signal, traceId) as T;
    },
    async subscribeToRecordingActivity(device, listener, shouldRefresh = () => true) {
      const physical = { ...captured(device) };
      const owner = deviceControls;
      const allowed = () => owner === deviceControls && shouldRefresh();
      const refresh = async (current: () => boolean) => {
        if (!current() || !allowed()) return null;
        return queueControl('readRecordingActivity', [physical], async context =>
          current() && allowed() ? owner.execute('readRecordingActivity', [physical, () => current() && allowed()], context) : null);
      };
      return await queueControl('subscribeToRecordingActivity', [physical], context =>
        allowed() ? owner.execute('subscribeToRecordingActivity', [physical, listener, refresh, allowed], context) : Promise.resolve(null)
      ) as RecordingActivitySubscription | null;
    },
    async readDiagnosticModel(target, signal) {
      const device = captured();
      if (device.id !== target.id || device.serialNumber !== target.serialNumber) throw diagnosticError('not_connected');
      return await queueControl('readIdentity', [device], async context => {
        const identity = await deviceControls.execute('readIdentity', [device], context) as Partial<NativeConnectedDevice>;
        if (identity.serialNumber !== target.serialNumber) throw diagnosticError('binding_changed');
        const model=String(identity.deviceType).trim().toLowerCase().replace(/[ -]/g,'_');
        if (['bota_pin_pro','pin_pro'].includes(model)) return 'bota_pin_pro';
        if (['bota_pin','bota_pin_4g'].includes(model)) return 'bota_pin';
        return model==='bota_note' ? model : 'bota_unknown';
      }, signal) as string;
    },
    async supportsLocalWifiHandoff(target, signal, markersRequired = false) {
      const device = captured();
      if (device.id !== target.id || device.serialNumber !== target.serialNumber) {
        throw new BotaJsHostError('identity_mismatch', 'TransferRecording');
      }
      if (!ports.files?.flush || !ports.localWifi || device.mtu < 185) return false;
      return await queueControl('readLocalWifiCapability', [device], async context => {
        const storage = await uploadCapabilities(device, context);
        if (!(storage instanceof Uint8Array)) return false;
        const { flags } = object(core.codec('nativeEncryptedUploadV2Capability', { bytes: Array.from(storage) }));
        // ENCRYPTED_UPLOAD_V2_CAP_RECOVERY_REQUIRED_MASK for signed channel changes.
        const recoveryMask = 0x37f;
        if (typeof flags !== 'number' || (flags & recoveryMask) !== recoveryMask) return false;
        await readLocalWifiCapability(device, context);
        if (markersRequired) {
          try { await readLocalWifiMarkers(device, context); }
          catch (error) {
            if (error instanceof BotaJsHostError && error.code === 'BOTA_UPLOAD_WIFI_MARKERS_UNSUPPORTED') return false;
            throw error;
          }
        }
        return true;
      }, signal) as boolean;
    },
    async readInstalledFirmwareVersion(serialNumber) {
      const device = captured();
      if (device.serialNumber !== serialNumber) throw new BotaJsHostError('identity_mismatch', 'readIdentity');
      return await queueControl('readIdentity', [device], async context => {
        const identity = await deviceControls.execute('readIdentity', [device], context) as Partial<NativeConnectedDevice>;
        if (identity.serialNumber !== serialNumber || !identity.firmwareVersion) {
          throw new BotaJsHostError('identity_mismatch', 'readIdentity');
        }
        const saved = await ports.persistence.load('workflow/firmware', context);
        if (saved) {
          const checkpoint = object(saved);
          if (checkpoint.workflow === 'FirmwareUpdate' && checkpoint.operation === 'UpdateFirmware' &&
              checkpoint.phase === 'Reconnecting' && checkpoint.device === serialNumber &&
              checkpoint.firmware_version === identity.firmwareVersion) {
            await ports.persistence.remove('workflow/firmware', context);
          }
        }
        return identity.firmwareVersion;
      }) as string;
    },
    async deliverRebind(operationId, accessId, document) {
      const context = adapter.context(operationId);
      const lease = operationLeases.get(operationId)!;
      const validate = () => {
        checkLease(lease, context.operation);
        if (!connection || !access || accessId !== access.accessId || !access.isCurrent() ||
            access.generation !== connection.generation || performance.now() >= access.expiry) {
          throw new BotaJsHostError('identity_mismatch', context.operation);
        }
        return connection;
      };
      await reserveTransferGrant(lease);
      await deviceControls.deliverRecordingAccess(document, validate(), context);
      validate();
    },
    async readNonce(operationId) {
      const context = adapter.context(operationId);
      await reserveTransferGrant(operationLeases.get(operationId)!);
      executor.check(context);
      const value = await deviceControls.execute('readAuthNonce', [operationLeases.get(operationId)!.device], context);
      if (typeof value !== 'string') throw new BotaJsHostError('authorization_required', context.operation);
      return value;
    },
    registerMaterial(operationId, material) {
      const context = adapter.context(operationId);
      executor.check(context);
      const request = [...profiles.values()].find(value => value.operationId === operationId);
      if (!request || request.lease.cancelled) throw new BotaJsHostError('stale_material_request', context.operation);
      const id = `js-material/${++registration}`;
      materials.set(id, { operationId, material });
      return id;
    },
    async configure() { if (destroyed || closing) throw new BotaJsHostError('runtime_destroyed', 'Configure'); configured = true; },
    async getState() { return destroyed ? 'uninitialized' : configured ? 'ready' : 'uninitialized'; },
    async getCapabilities() { return { platform: ports.platform, bluetooth: true, nativeFileTransfer: false,
      backgroundScan: false, backgroundReconnect: options.backgroundReconnect?.() === true }; },
    async nextClientPresence(deviceId) {
      if (!connection || connection.device.id !== deviceId || !presenceSession) return null;
      return { schemaVersion: 1, sessionId: presenceSession, sequence: ++presenceSequence,
        platform: ports.platform, sdkPackage: SDK_PACKAGE, sdkVersion: SDK_VERSION };
    },
    async startScan(timeoutMs, allowDuplicates) {
      if (pending) await discard();
      ready();
      let resolveStarted!: () => void;
      let rejectStarted!: (error: unknown) => void;
      const started = new Promise<void>((resolve, reject) => { resolveStarted = resolve; rejectStarted = reject; });
      // Scan continues after the public start call, matching the subscription API.
      scanPromise = executor.run({ DiscoverDevices: { timeout_ms: String(timeoutMs), allow_duplicates: allowDuplicates } }, {
        operation: 'Discover', operationId: 'scan', onNotification(value) {
          if (object(value).Started) resolveStarted();
          const discovered = object(value).DeviceDiscovered;
          if (!discovered) return;
          const candidate = object(object(discovered).candidate!);
          const name = candidate.name ?? undefined;
          const advertised = ports.ble?.advertisementMetadata?.(text(candidate.peripheral_id));
          emit('onDeviceDiscovered', { id: text(candidate.peripheral_id), name,
            deviceType: publicDeviceType(advertised?.deviceType),
            rssi: candidate.rssi, macAddress: candidate.advertised_address ?? undefined, discoveredAtMs: Date.now() });
        },
      });
      void scanPromise.then(() => resolveStarted(), rejectStarted);
      await started;
    },
    async stopScan() { await executor.cancel('scan'); await scanPromise?.catch(() => {}); scanPromise = undefined; },
    async connectSelected(device: NativeDiscoveredDevice) {
      if (pending) await discard();
      return establish({ ConnectSelected: { candidate: { peripheral_id: device.id, name: device.name ?? null,
        advertised_address: device.macAddress ?? null, rssi: device.rssi } } }, 'Connect');
    },
    async reconnectKnown(serialNumber, id, signal) {
      if (pending) await discard();
      await lostLinkCleanup;
      ready();
      if (signal.aborted || connection) throw new BotaJsHostError('operation_cancelled', 'Connect');
      return establish({ Connect: { device: serialNumber, candidate: {
        peripheral_id: id, name: null, advertised_address: null, rssi: -127,
      } } }, 'Connect', { knownPeripheralId: id, signal });
    },
    async reconnect(serialNumber: string, options: NativeReconnectOptions & Pick<JsWorkflowOptions, 'initialAutoReconnect' | 'retryAutoReconnect' | 'nestedAutoReconnect'>) {
      await lostLinkCleanup;
      ready();
      if (pending && options.initialAutoReconnect && !connection) {
        const claim = pending;
        const result = await claimPreconnection(claim, { executor, ports: rawPorts, serial: serialNumber,
          mac: resolveBoundDeviceMac?.(serialNumber), signal: options.initialAutoReconnect });
        if (pending === claim) pending = undefined;
        if (result) return finishEstablish(result, 'Reconnect', options.initialAutoReconnect);
        if (options.initialAutoReconnect.aborted) throw new BotaJsHostError('operation_cancelled', 'Reconnect');
      } else if (pending) await discard();
      ready();
      const hint = await direct('LoadConnection', context => ports.persistence.load(`connection/${serialNumber}`, context));
      const input = reconnectInput(ports, serialNumber, resolveBoundDeviceMac?.(serialNumber), hint, options, androidGattLookup);
      return establish(input.command, 'Reconnect', { ...input.options, initialAutoReconnect: options.initialAutoReconnect,
        retryAutoReconnect: options.retryAutoReconnect, nestedAutoReconnect: options.nestedAutoReconnect,
        foregroundProbe: !input.address && options.initialAutoReconnect && earlyReconnectProbe ? {
          serial: serialNumber, storedName: input.name, storedAddress: null,
        } : undefined });
    },
    async disconnect() {
      if (pending) await discard();
      disconnecting = true;
      executor.retireTransferControl();
      cancelQueuedControls();
      try {
        const active = executor.activeOperationId;
        const lease = active ? operationLeases.get(active) : undefined;
        if (active && lease?.handoverDispatched) {
          const handled = await executor.disconnectHandover(active, async context => {
            checkLease(lease, 'Disconnect');
            if (!connection) { await lostLinkCleanup; return; }
            if (await clearConnection(context)) emit('onDeviceDisconnected', {});
          });
          if (!handled) throw new BotaJsHostError('stale_host_owner', 'Disconnect');
          return;
        }
        if (active) await executor.cancel(active);
        await activeControl?.settled;
        await direct('Disconnect', clearConnection);
        emit('onDeviceDisconnected', {});
      } finally { disconnecting = false; }
    },
    destroy() {
      closing = true;
      executor.retireTransferControl();
      diagnosticOwner?.abort();
      cancelQueuedControls();
      if (!destroyPromise) destroyPromise = (async () => {
        let failure: unknown;
        const active = executor.activeOperationId;
        const stopped = await Promise.allSettled([active ? executor.cancel(active) : Promise.resolve(), recordingUploads?.close(), pending && discard()]);
        for (const result of stopped) if (result.status === 'rejected') failure ??= result.reason;
        await activeControl?.settled;
        try { await deviceControls.close(); } catch (error) { failure ??= error; }
        try { await disconnectObserver?.remove(); } catch (error) { executor.markCleanupFailed(error); failure ??= error; }
        try { await executor.destroy(); } catch (error) { failure ??= error; }
        connection = null;
        presenceSession = '';
        destroyed = true;
        configured = false;
        listeners.clear();
        ports.signal?.removeEventListener('abort', scopeChanged);
        if (failure) throw failure;
      })();
      return destroyPromise;
    },
    async listRecordings(device) {
      captured(device);
      return direct('ListRecordings', async context => {
        await deviceControls.execute('readIdentity', [device], context);
        await authorizeRecording(device, context);
        const value = await response(context, address(device, 'SERVICE_BOTA_STORAGE', 'CHAR_RECORDING_LIST'),
          () => executor.gatt(context, () => ports.ble.write(address(device, 'SERVICE_BOTA_STORAGE', 'CHAR_TRANSFER_CONTROL'),
            packet(core.codec('encodeRecordingListCommand', {})), true, context)));
        const entries = core.codec('decodeRecordingList', { bytes: Array.from(value) }) as readonly JsValue[];
        return entries as unknown as NativeDeviceRecording[];
      });
    },
    async confirmRecording(device, recordingUuid) {
      captured(device);
      await direct('ConfirmRecording', async context => {
        await deviceControls.execute('readIdentity', [device], context);
        await authorizeRecording(device, context);
        await executor.gatt(context, () => ports.ble.write(address(device, 'SERVICE_BOTA_STORAGE', 'CHAR_TRANSFER_CONTROL'),
          packet(core.codec('encodeRecordingConfirm', { recordingUuid })), true, context));
      });
    },
    async loadCompatibilityUploadQueue() {
      if (recordingUploads && recordingContext) return recordingUploads.loadQueue(await recordingContext('LoadUploadQueue', 'upload-queue'));
      return direct('LoadUploadQueue', async context => {
        if (recordingUploads) return recordingUploads.loadQueue(context);
        const value = await ports.persistence.load('compatibility/upload-queue', context);
        executor.check(context);
        return JSON.stringify(core.codec('sanitizeCompatibilityUploadQueue', { tasks: value ?? [] }));
      });
    },
    async saveCompatibilityUploadQueue(serialized) {
      if (recordingUploads && recordingContext) return recordingUploads.saveQueue(serialized, await recordingContext('SaveUploadQueue', 'upload-queue'));
      await direct('SaveUploadQueue', async context => {
        if (recordingUploads) return recordingUploads.saveQueue(serialized, context);
        const value = core.codec('sanitizeCompatibilityUploadQueue', { tasks: JSON.parse(serialized) as JsValue });
        await ports.persistence.save('compatibility/upload-queue', value, context);
        executor.check(context);
        const readback = await ports.persistence.load('compatibility/upload-queue', context);
        executor.check(context);
        if (JSON.stringify(core.codec('sanitizeCompatibilityUploadQueue', { tasks: readback ?? [] })) !== JSON.stringify(value)) {
          throw new BotaJsHostError('persistence_failed', context.operation);
        }
      });
    },
    async stopAllRecordingOperations() {
      const active = executor.activeOperationId;
      const stopped = await Promise.allSettled([active ? executor.cancel(active) : Promise.resolve(), recordingUploads?.cancelAll()]);
      for (const result of stopped) if (result.status === 'rejected') throw result.reason;
    },
    async observeUploadOwnership(device, request) {
      captured(device);
      const result = await executor.run({ UploadRecording: { device: device.serialNumber, recording: uuidBytes(request.recordingUuid),
        upload_id: request.uploadId, destination_id: request.destinationId } }, { operation: 'Upload',
        onProgress(completed, total) { emit('onUploadOwnershipProgress', { completedUnits: safeNumber(completed), totalUnits: safeNumber(total) }); } });
      for (const notification of result.notifications) {
        const fields = object(notification);
        if (fields.DeviceUploadPreserved) return { kind: 'device_upload_preserved', uploadId: request.uploadId };
        if (fields.BleFallbackReady) return { kind: 'bluetooth_fallback', recordingUuid: request.recordingUuid,
          uploadId: request.uploadId, destinationId: request.destinationId };
      }
      if (result.notifications.some(value => object(value).Completed)) return { kind: 'device_upload_completed' };
      throw new BotaJsHostError('invalid_upload_result', 'Upload');
    },
  };
  for (const event of eventNames) {
    (adapter as Record<string, unknown>)[event] = (listener: (value: unknown) => void) => {
      const set = listeners.get(event) ?? new Set(); listeners.set(event, set); set.add(listener);
      return { remove() { set.delete(listener); } };
    };
  }
  for (const name of controls) (adapter as Record<string, unknown>)[name] = (...args: unknown[]) => {
    return queueControl(name, args);
  };

  adapter.listPendingRecordings = async device => {
    device = { ...captured(device) };
    return queueControl('ListPendingRecordings', [], async context => {
      await deviceControls.execute('readIdentity', [device], context);
      await authorizeRecording(device, context);
      const legacyValue = await response(context, address(device, 'SERVICE_BOTA_STORAGE', 'CHAR_RECORDING_LIST'),
        () => executor.gatt(context, () => ports.ble.write(address(device, 'SERVICE_BOTA_STORAGE', 'CHAR_TRANSFER_CONTROL'),
          packet(core.codec('encodeRecordingListCommand', {})), true, context)));
      const legacy = core.codec('decodeRecordingList', { bytes: Array.from(legacyValue) });
      const capabilityAddress = address(device, 'SERVICE_BOTA_STORAGE', 'CHAR_STORAGE_TRANSFER_CAPABILITIES_V2');
      let value;
      try { value = await uploadCapabilities(device, context); }
      catch (error) {
        const failure = error && typeof error === 'object' ? error as Record<string, unknown> : {};
        if (failure.code === 'characteristic_not_found' && failure.characteristicUuid === capabilityAddress.characteristicUuid &&
            failure.peripheralId === device.id) return core.codec('mergePendingRecordings', { legacy, encrypted: [] }) as unknown as
          Awaited<ReturnType<NonNullable<BotaDeviceAdapter['listPendingRecordings']>>>;
        throw error;
      }
      if (!(value instanceof Uint8Array)) throw new BotaJsHostError('invalid_capability_value', context.operation);
      core.codec('decodeEncryptedUploadV2Capabilities', { bytes: Array.from(value) });
      const physicalGeneration = connection!.generation;
      const catalog = new JsEncryptedUploadV2Catalog({ core, ports, peripheralId: device.id,
        checkOwner(lease) {
          executor.check(lease);
          if (connection?.generation !== physicalGeneration) throw new BotaJsHostError('identity_mismatch', lease.operation);
        }, gatt: (lease, body) => executor.gatt(lease, body),
        onCleanupFailure: error => executor.markCleanupFailed(error) });
      const result = object(await catalog.read(context, (++registration).toString()));
      if (!Array.isArray(result.entries)) throw new BotaJsHostError('invalid_catalog_result', context.operation);
      return core.codec('mergePendingRecordings', { legacy, encrypted: result.entries }) as unknown as
        Awaited<ReturnType<NonNullable<BotaDeviceAdapter['listPendingRecordings']>>>;
    }) as ReturnType<NonNullable<BotaDeviceAdapter['listPendingRecordings']>>;
  };
  adapter.resolveProvisioningMaterial = (requestId, value) => materialEffects.resolveProvisioningMaterial(requestId, value);
  adapter.resolveFactoryResetGrant = (requestId, value) => materialEffects.resolveFactoryResetGrant(requestId, value);
  adapter.resolveFactoryResetResultPersistence = requestId => materialEffects.resolveFactoryResetResultPersistence(requestId);
  adapter.rejectApplicationMaterial = (requestId, message) => materialEffects.rejectApplicationMaterial(requestId, message);
  adapter.provision = async device => {
    const operationId = `provision/${++registration}`;
    const lease = await prepareLease(device, operationId, 'VerifyProvisionIdentity');
    materialEffects.registerProvisioning(operationId, { serialNumber: device.serialNumber });
    try {
      checkLease(lease, 'Provision');
      await executor.run({ Provision: { device: device.serialNumber, material_id: operationId } }, { operation: 'Provision', operationId });
      if (connection?.generation === lease.physicalGeneration) connection = { ...connection,
        device: { ...connection.device, isProvisioned: true } };
    } finally { materialEffects.release(operationId); operationLeases.delete(operationId); }
  };
  adapter.deprovision = async (device, grantBlob) => {
    captured(device);
    return direct('Deprovision', async context => {
      await deviceControls.execute('readIdentity', [device], context);
      // The grant and canonical non-destructive opcode share the captured command lane.
      const result = await response(context, address(device, 'SERVICE_BOTA_PROVISIONING', 'CHAR_PROVISIONING_RESULT'), async () => {
        await deviceControls.execute('writeGrant', [device, grantBlob], context);
        await executor.gatt(context, () => ports.ble.write(address(device, 'SERVICE_BOTA_CONTROL', 'CHAR_DEVICE_COMMAND'),
          packet(core.codec('encodeDeprovisionCommand', {})), true, context));
      });
      return core.codec('decodeDeprovisionResult', { bytes: Array.from(result) }) as unknown as
        Awaited<ReturnType<NonNullable<BotaDeviceAdapter['deprovision']>>>;
    });
  };
  let resetSid = 0;
  const resetHttps = async (requested: NativeConnectedDevice, claim?: ResetClaim | null) => {
    const device = captured(requested);
    const generation = connection!.generation;
    const check = () => {
      captured(device);
      if (generation !== connection?.generation) throw new BotaJsHostError('identity_mismatch', 'FactoryReset');
      ports.checkScope?.();
    };
    return direct('ResetHttps', async context => {
      const endpoint = address(device, 'SERVICE_BOTA_RESET_HTTPS', 'CHAR_RESET_HTTPS');
      const gatt = <T>(work: () => Promise<T>) => executor.gatt(context, work);
      check();
      if (ports.ble.hasService && !await gatt(() => ports.ble.hasService!(device.id, endpoint.serviceUuid, context))) {
        if (claim === undefined) return null;
        throw new BotaJsHostError('reset_transport_unavailable', context.operation);
      }
      if (!ports.openResetSocket) throw new BotaJsHostError('reset_transport_unavailable', context.operation);
      if (!ports.ble.ensureSecure) throw new BotaJsHostError('secure_link_required', context.operation);
      await gatt(() => ports.ble.ensureSecure!(device.id, context));
      const identity = await deviceControls.execute('readIdentity', [device], context) as { serialNumber: string };
      check();
      if (identity.serialNumber !== device.serialNumber) throw new BotaJsHostError('identity_mismatch', context.operation);
      const value = await gatt(() => ports.ble.read(endpoint, context));
      if (!(value instanceof Uint8Array)) throw new BotaJsHostError('invalid_capability_value', context.operation);
      const cap = Array.from(value);
      const state = core.codec('resetHttps', { op: 'state', cap }) as number;
      check();
      if (claim !== undefined) {
        const mtu = ports.ble.getMtu ? await gatt(() => ports.ble.getMtu!(device.id, context)) : device.mtu;
        resetSid = resetSid === 0xffffffff ? 1 : resetSid + 1;
        await relayResetStream(core, ports, context, endpoint, gatt, check, cap, resetSid, mtu, claim,
          error => executor.markCleanupFailed(error));
      }
      return state;
    });
  };
  adapter.readResetHttpsState = device => resetHttps(device);
  adapter.relayResetHttps = async (device, claim) => {
    if (claim === undefined) throw new BotaJsHostError('invalid_reset_mode', 'FactoryReset');
    await resetHttps(device, claim && { ...claim });
  };
  adapter.factoryReset = async (device, commandId, bindingGeneration, applicationPersistence) => {
    const operationId = `factory-reset/${++registration}`;
    const lease = await prepareLease(device, operationId, 'VerifyFactoryResetIdentity');
    try {
      await direct('VerifyFactoryResetJournal', async context => {
        checkLease(lease, context.operation);
        const journal = validateResetJournal(await ports.persistence.load(resetOwnerKey(device), context), device, bindingGeneration);
        if (journal !== null && object(journal).commandId !== commandId) throw new BotaJsHostError('stable_identity_mismatch', 'FactoryReset');
      });
      materialEffects.registerFactoryReset(operationId, { serialNumber: device.serialNumber, commandId, bindingGeneration });
      await executor.run({ FactoryReset: { device: device.serialNumber, command_id: commandId, grant_id: operationId } }, {
        operation: 'FactoryReset', operationId,
        beforeFactoryResetReceipt: (result, context) => saveResetOwner(device, commandId, bindingGeneration, result, context, applicationPersistence),
      });
      await clearResetOwner(device, commandId, bindingGeneration, lease);
      return { commandId, bindingGeneration };
    } finally { materialEffects.release(operationId); operationLeases.delete(operationId); }
  };
  adapter.resumePendingFactoryReset = async (device, bindingGeneration, applicationPersistence) => {
    const operationId = `resume-reset/${++registration}`;
    const lease = await prepareLease(device, operationId, 'VerifyFactoryResetIdentity');
    try {
      const journal = await direct('LoadFactoryResetJournal', async context => {
        checkLease(lease, context.operation);
        return validateResetJournal(await ports.persistence.load(resetOwnerKey(device), context), device, bindingGeneration);
      });
      if (journal === null && !applicationPersistence) return null;
      const commandId = journal === null ? `rn-resume/${registration}` : text(object(journal).commandId);
      const expected = journal === null ? null : object(journal).result!;
      await executor.run({ ResumeFactoryReset: { device: device.serialNumber, command_id: commandId, expected_result: expected } }, {
        operation: 'FactoryReset', operationId,
        beforeFactoryResetReceipt: (result, context) => saveResetOwner(device, commandId, bindingGeneration, result, context, applicationPersistence),
      });
      await clearResetOwner(device, commandId, bindingGeneration, lease);
      return { commandId, bindingGeneration };
    } finally { operationLeases.delete(operationId); }
  };
  adapter.resolveEncryptedUploadV2Profile = async (requestId, decision) => {
    const request = profiles.get(requestId);
    if (!request || request.lease.cancelled || !request.lease.context) throw new BotaJsHostError('stale_material_request', 'TransferRecording');
    checkLease(request.lease, 'TransferRecording');
    executor.check(request.lease.context);
    const selected = materials.get(decision.materialRegistrationId);
    if (!selected || selected.operationId !== request.operationId) throw new BotaJsHostError('material_identity_mismatch', 'TransferRecording');
    profiles.delete(requestId);
    request.resolve({ ...decision });
  };
  adapter.rejectEncryptedUploadV2Profile = async (requestId, _errorCode) => {
    const request = profiles.get(requestId);
    request?.reject(new BotaJsHostError('application_material_rejected', 'TransferRecording'));
  };
  adapter.releaseEncryptedUploadV2Material = async id => { materials.delete(id); };
  adapter.cancelEncryptedRecordingV2 = async operationId => {
    const lease = operationLeases.get(operationId);
    if (!lease) return;
    lease.cancelled = true;
    const queued = controlQueue.findIndex(value => value.workflow?.operationId === operationId);
    if (queued !== -1) controlQueue.splice(queued, 1)[0]!.reject(new BotaJsHostError('operation_cancelled', 'TransferRecording'));
    for (const request of profiles.values()) if (request.operationId === operationId) request.reject(new BotaJsHostError('operation_cancelled', 'TransferRecording'));
    await executor.cancel(lease.context?.operationId ?? operationId);
  };
  if (ports.files?.flush) {
    const syncV2 = async (device: NativeConnectedDevice, recording: NativeEncryptedUploadV2Recording,
      operationId: string, localWifi: boolean) => {
      if (!operationId || operationId.length > 256 || operationLeases.has(operationId)) throw new BotaJsHostError('invalid_operation_id', 'TransferRecording');
      device = { ...captured(device) };
      recording = { ...recording };
      const lease: OperationLease = { device, physicalGeneration: connection!.generation,
        scope: ports.persistence.namespace, cancelled: false };
      operationLeases.set(operationId, lease);
      let journalKey = '';
      const onProgress = (completed: string, total: string) => emit('onEncryptedUploadV2Progress', {
        operationId, recordingUuid: recording.uuid, phase: 'transfer', completedBytes: completed, totalBytes: total,
      });
      let host: JsEncryptedUploadV2Host | undefined;
      let cleanupPromise: Promise<void> | undefined;
      const cleanup = () => cleanupPromise ??= (async () => {
        let cleanupError: unknown;
        try { await host?.close(); } catch (error) { cleanupError = error; }
        if (lease.context) {
          const context = { ...lease.context, signal: new AbortController().signal };
          if (!host) for (const value of materials.values()) if (value.operationId === operationId) {
            try { await value.material.cancel?.(context); } catch (error) { cleanupError ??= error; }
          }
          if (!lease.providerDrained) {
            try { await options.drainMaterial?.(operationId, context); } catch (error) { cleanupError ??= error; }
          }
        }
        if (cleanupError) throw cleanupError;
      })();
      try {
        await queueWorkflow(lease, operationId, async ticket => {
          await executor.run(async context => {
            if (ticket) diagnostics!.bind(ticket, context);
            lease.context = context;
            pumpControls();
            try {
              checkLease(lease, context.operation);
              await deviceControls.execute('readIdentity', [device], context);
              checkLease(lease, context.operation);
              const binding = await authorizeRecording(device, context, lease);
              checkLease(lease, context.operation);
              const capture = {
                ...(binding ? { recordingBinding: binding } : {}),
                scope: lease.scope, serialNumber: device.serialNumber, recording: recording as unknown as JsValue,
              };
              const localIdentity = object(core.codec('encryptedUploadV2LocalIdentity', capture));
              journalKey = text(localIdentity.journalKey);
              const capability = await uploadCapabilities(device, context);
              if (!(capability instanceof Uint8Array)) throw new BotaJsHostError('invalid_capability_value', context.operation);
              const nativeCapability = { ...object(core.codec('nativeEncryptedUploadV2Capability', { bytes: Array.from(capability) })) };
              const saved = await readTransferCheckpoint(core, ports.persistence, capture, context, true);
              checkLease(lease, context.operation);
              let localCapability: Uint8Array | undefined;
              let localWifiMarkersVersion: number | undefined;
              const readWifi = async () => {
                if (!ports.localWifi || device.mtu < 185) {
                  throw new BotaJsHostError('unsupported_capability', context.operation);
                }
                await ports.localWifi.preflight(device.id, context,
                  !checkpointCoversRecording(saved, recording.ciphertextLength));
                checkLease(lease, context.operation);
                localCapability = await readLocalWifiCapability(device, context);
                if (recording.markersRequired) localWifiMarkersVersion = await readLocalWifiMarkers(device, context);
                checkLease(lease, context.operation);
                nativeCapability.localWifiRawValueHex = Array.from(localCapability, value => value.toString(16).padStart(2, '0')).join('');
              };
              if (localWifi) await readWifi();
              const decision = await requestProfile(operationId, lease, recording, nativeCapability, localWifi ? null : saved?.native ?? null, context);
              if (lease.cancelled) throw new BotaJsHostError('operation_cancelled', context.operation);
              const selected = materials.get(decision.materialRegistrationId);
              if (!selected || selected.operationId !== operationId) throw new BotaJsHostError('material_identity_mismatch', context.operation);
              // A published receipt is bound to the already admitted owner. The
              // caller need not remember that owner's transport to finish it.
              const useWifi = useWifiForTransfer(localWifi, selected.material.transfer, saved, recording.ciphertextLength);
              if (useWifi && !localCapability) await readWifi();
              const source = useWifi ? undefined : bleSource(saved, selected.material.transfer);
              const checkpoint = source?.native ?? null;
              checkLease(lease, context.operation);
              let transportSessionId = (++registration).toString();
              const proposal = saved?.journal.bleProposal;
              while ((checkpoint && object(checkpoint).transportSessionId === transportSessionId)
                || saved?.priorBle?.checkpoint.transport_session_id === transportSessionId
                || (proposal && object(object(proposal).point!).transport_session_id === transportSessionId)) {
                transportSessionId = (++registration).toString();
              }
              const plannedCheckpoint = !useWifi && proposal
                ? planWifiProposal(core, capture, proposal, decision, transportSessionId)
                : planBleCheckpoint(checkpoint, selected.material.transfer, decision, transportSessionId);
              const maximumWriteBytes = plannedCheckpoint === null ? device.mtu - 3 :
                await bleResumeWriteBytes(plannedCheckpoint, nativeCapability, decision, device.mtu,
                  ports.ble.getMtu ? () => executor.gatt(context, () => ports.ble.getMtu!(device.id, context)) : undefined);
              checkLease(lease, context.operation);
              if (lease.cancelled || context.signal.aborted) throw new BotaJsHostError('operation_cancelled', context.operation);
              const request = core.codec('planEncryptedUploadV2Request', { serialNumber: device.serialNumber,
                recording: recording as unknown as JsValue, capabilityBytes: Array.from(capability),
                decision: decision as unknown as JsValue, transportSessionId,
                sinkId: text(localIdentity.sinkId), maximumWriteBytes, checkpoint: plannedCheckpoint,
                ...(!useWifi && ports.bleWindowLimit !== undefined ? { bleWindowLimit: ports.bleWindowLimit } : {}),
                ...(useWifi ? { localWifi: true, localWifiCapabilityBytes: Array.from(localCapability!) } : {}),
                ...(useWifi && localWifiMarkersVersion !== undefined ? { localWifiMarkersVersion } : {}),
              });
              const sink = await ports.files!.open(text(object(request).sink_id), 'file', context);
              checkLease(lease, context.operation);
              host = new JsEncryptedUploadV2Host({ core, ports, request, journalKey, sink,
                peripheralId: device.id, maximumWriteBytes, material: selected.material,
                withTransferGrant: async work => {
                  await reserveTransferGrant(lease);
                  try { return await work(); }
                  finally { lease.grantReserved = false; pumpControls(); }
                },
                priorCheckpoint: checkpoint === null ? null : source!.checkpoint,
                savedTransfer: saved, allowHotspotJoin: localWifi,
                onTransferProgress: onProgress,
                expectedMarkersRequired: recording.markersRequired === true,
                checkOwner: owner => checkWorkflowOwner(owner, device.serialNumber),
                onHandoverDispatch: owner => {
                  checkWorkflowOwner(owner, device.serialNumber);
                  executor.handoverDispatched(owner);
                  lease.handoverDispatched = true;
                },
                isLinkRetired: () => retiredPhysicalGenerations.has(lease.physicalGeneration),
                gatt: (owner, body) => executor.gatt(owner, body), onCleanupFailure: error => executor.markCleanupFailed(error) });
              v2Hosts.set(operationId, host);
              return { TransferEncryptedRecording: { request } };
            } catch (error) {
              if (options.drainMaterial) {
                await options.drainMaterial(operationId, { ...context, signal: new AbortController().signal });
                lease.providerDrained = true;
              }
              throw error;
            }
          }, {
            operation: 'TransferRecording', operationId,
            capabilities: ['Ble', 'Persistence', 'Progress', 'HostMaterial', 'RecordingSink', 'NetworkTransfer'],
            onProgress,
          }, cleanup);
          emit('onEncryptedUploadV2Progress', { operationId, recordingUuid: recording.uuid, phase: 'completed',
            completedBytes: recording.ciphertextLength, totalBytes: recording.ciphertextLength });
        });
      } finally {
        try { await cleanup(); } finally {
          v2Hosts.delete(operationId);
          operationLeases.delete(operationId);
          for (const [id, material] of materials) if (material.operationId === operationId) materials.delete(id);
        }
      }
    };
    adapter.syncEncryptedRecordingV2 = (device, recording, operationId) => syncV2(device, recording, operationId, false);
    if (ports.localWifi) {
      adapter.syncEncryptedRecordingV2LocalWifi = (device, recording, operationId) => syncV2(device, recording, operationId, true);
    }
  }
  if (streamingEffects) {
    adapter.startStreaming = async (device, request) => {
      const operationId = `streaming/${request.sessionId}`;
      const lease = await prepareLease(device, operationId, 'VerifyStreamingIdentity');
      try {
        streamingEffects.register(operationId, { ...request, serialNumber: device.serialNumber });
        checkLease(lease, 'TransferRecording');
        await executor.run({ StreamRecording: { device: device.serialNumber, recording: uuidBytes(request.recordingUuid), sink_id: request.sessionId } }, {
          operation: 'TransferRecording', operationId, onProgress(completed) { emit('onStreamingProgress', {
            sessionId: request.sessionId, state: 'streaming', bytesReceived: safeNumber(completed), chunksUploaded: 0 }); },
          onNotification(notification) {
            const completed = object(notification).StreamingCompleted;
            if (completed) emit('onStreamingProgress', { sessionId: request.sessionId, state: 'completed',
              bytesReceived: safeNumber(object(completed).total_units), chunksUploaded: safeNumber(object(completed).uploaded_chunks) });
          },
        });
        return streamingEffects.result(request.sessionId);
      } finally { try { await streamingEffects.release(request.sessionId); } finally { operationLeases.delete(operationId); } }
    };
    adapter.abortStreaming = sessionId => executor.cancel(`streaming/${sessionId}`);
    adapter.resolveStreamingChunkDestination = (requestId, destination) => streamingEffects.resolveStreamingChunkDestination(requestId, destination);
    adapter.rejectStreamingChunkDestination = (requestId, message) => streamingEffects.rejectStreamingChunkDestination(requestId, message);
    adapter.resolveStreamingFinalize = requestId => streamingEffects.resolveStreamingFinalize(requestId);
    adapter.rejectStreamingFinalize = (requestId, message) => streamingEffects.rejectStreamingFinalize(requestId, message);
  }
  if (fileEffects && ports.files) {
    adapter.syncRecording = async (device, recording, sinkId) => {
      const physical = { ...captured(device) };
      const lease: OperationLease = { device: physical, physicalGeneration: connection!.generation,
        scope: ports.persistence.namespace, cancelled: false };
      const operationId = `recording/${sinkId}`;
      const request = { device: physical.serialNumber, recording: uuidBytes(recording.uuid),
        sink_id: sinkId, total_units: String(recording.fileSize), confirm_on_completion: false };
      const result = await queueWorkflow(lease, operationId, ticket => executor.run(async context => {
        if (ticket) diagnostics!.bind(ticket, context);
        checkLease(lease, context.operation);
        await deviceControls.execute('readIdentity', [physical], context);
        await authorizeRecording(physical, context, lease);
        checkLease(lease, context.operation);
        lease.context = context;
        pumpControls();
        return { TransferRecording: request };
      }, {
        operation: 'TransferRecording', operationId,
        onProgress(completed, total) { emit('onRecordingTransferProgress', { completedUnits: safeNumber(completed), totalUnits: safeNumber(total) }); },
      }));
      const file = fileEffects.peek(sinkId);
      if (!file?.localPath) throw new BotaJsHostError('missing_file_path', 'TransferRecording');
      const completion = result.notifications.map(value => object(value).RecordingTransferCompleted).find(value => value !== undefined);
      if (!completion) throw new BotaJsHostError('invalid_transfer_result', 'TransferRecording');
      const fields = object(completion);
      return { localPath: file.localPath, fileSizeBytes: safeNumber(file.durableUnits), e2eEncrypted: fields.encrypted === true,
        ...(Array.isArray(fields.sha256) ? { contentSha256: packet(fields.sha256).reduce((hex, byte) => hex + byte.toString(16).padStart(2, '0'), '') } : {}) };
    };
    const namespace = ports.persistence.namespace;
    const signal = ports.signal;
    const scopeCheck = ports.checkScope;
    const fileContext = async (operation: string, operationId: string): Promise<JsHostContext> => {
      ready();
      const random = await ports.randomBytes(16);
      if (!(random instanceof Uint8Array) || random.length !== 16) throw new BotaJsHostError('invalid_entropy', operation);
      const context = { operation, operationId, requestId: '0', generation: (++registration).toString(),
        cancellationId: Array.from(random, value => value.toString(16).padStart(2, '0')).join(''),
        signal: signal ?? new AbortController().signal };
      checkFileContext(context);
      return context;
    };
    const checkFileContext = (context: JsHostContext) => {
      ready();
      if (context.signal.aborted || signal?.aborted || ports.persistence.namespace !== namespace) {
        throw new BotaJsHostError('operation_cancelled', context.operation);
      }
      scopeCheck?.();
    };
    recordingContext = fileContext;
    recordingUploads = new JsRecordingUploads({ core, files: ports.files, persistence: ports.persistence,
      fetch: options.fetch ?? (() => Promise.reject(new BotaJsHostError('missing_primitive:http', 'UploadRecording'))),
      uploadFile: (target, handle, progress, context) => options.uploadFile ? options.uploadFile(target, handle, context, progress)
        : Promise.reject(new BotaJsHostError('missing_primitive:uploadFile', 'UploadRecording')),
      checkOwner: checkFileContext, onProgress: progress => emit('onRecordingUploadProgress', progress),
      async lookup(taskId, localPath, context, identity) {
        checkFileContext(context);
        const tasks = await ports.persistence.load('compatibility/upload-queue', context);
        checkFileContext(context);
        const admitted = object(core.codec('recordingFileLookupAdmission', { tasks: tasks ?? [], taskId, localPath,
          ...(identity ?? {}), journalWriteUncertain: false }));
        const originalId = text(object(admitted.task!).id);
        const file = fileEffects.findByPath(localPath) ?? await fileEffects.reopen(originalId, context);
        checkFileContext(context);
        if (file.localPath !== localPath) throw new BotaJsHostError('foreign_file_handle', context.operation);
        return { handle: file.handle, localPath, durableUnits: file.durableUnits };
      } });
    adapter.releaseRecordingFile = async (taskId, localPath) => {
      await recordingUploads!.release(taskId, localPath, await fileContext('ReleaseRecording', taskId));
      fileEffects.forgetPath(localPath);
    };
    if (options.uploadFile && options.fetch) {
      adapter.uploadRecordingFile = async request => recordingUploads!.upload(request,
        await fileContext('UploadRecording', request.taskId));
      adapter.cancelRecordingUpload = taskId => recordingUploads!.cancel(taskId);
    }
  }
  if (fileEffects && ports.files && ports.network?.registerDownload) {
    adapter.updateFirmware = (device, image) => {
      captured(device);
      if (firmwareOperation) throw new BotaJsHostError('operation_in_progress', 'UpdateFirmware');
      const downloadId = (++registration).toString();
      const operation = { controller: new AbortController(), work: Promise.resolve() };
      firmwareOperation = operation;
      operation.work = (async () => {
        let registrationContext: JsHostContext | undefined;
        let fileRegistered = false;
        let registrationAttempted = false;
        let cleanupPromise: Promise<void> | undefined;
        let recoveryDeadline: number | undefined;
        let discardOldConfirmation = false;
        let verifiedAtMs: number | undefined;
        let deadlineExpired = false;
        let recoveryTimer: ReturnType<typeof setTimeout> | undefined;
        let completedProgress: { phase: string; completedUnits: number; totalUnits: number } | undefined;
        const canonicalBudget = safeNumber(metadata.firmwareRecoveryTimeoutMs);
        const budget = options.firmwareRecoveryTimeoutMs ?? canonicalBudget;
        if (!Number.isSafeInteger(budget) || budget < 1 || budget > canonicalBudget) {
          throw new BotaJsHostError('invalid_core_deadline', 'UpdateFirmware');
        }
        const cleanupRegistration = (context: JsHostContext) => cleanupPromise ??= (async () => {
          const cleanup = { ...context, signal: new AbortController().signal };
          try {
            if (registrationAttempted) await ports.network!.unregister?.(downloadId, cleanup);
            if (fileRegistered) fileEffects.releaseFirmware(downloadId);
          } catch (error) { executor.markCleanupFailed(error); throw error; }
        })();
        try {
          const { destination, installedVersion, savedConnection } = await executor.direct('RegisterFirmware', async context => {
            registrationContext = context;
            try {
              const identity = await deviceControls.execute('readIdentity', [device], context).catch(error => {
                executor.check(context);
                if (error instanceof BotaJsHostError && error.code === 'identity_mismatch') throw error;
                throw new BotaJsHostError('connection_failed', 'RegisterFirmware', true, undefined, 'firmware_version_unavailable');
              }) as Partial<NativeConnectedDevice>;
              if (identity.serialNumber !== device.serialNumber || !identity.firmwareVersion) {
                throw new BotaJsHostError('identity_mismatch', 'RegisterFirmware');
              }
              // A prior identity is a hint only for the currently verified serial and OS ID.
              const saved = await ports.persistence.load(`connection/${device.serialNumber}`, context);
              executor.check(context);
              const candidate = saved && typeof saved === 'object' && 'device' in saved &&
                saved.device === device.serialNumber ? saved.candidate : null;
              const savedConnection = candidate && typeof candidate === 'object' && 'peripheral_id' in candidate &&
                candidate.peripheral_id === device.id ? saved : null;
              const handle = await ports.files!.open(`firmware/${downloadId}`, 'firmware', context);
              fileEffects.registerFirmware(downloadId, handle);
              fileRegistered = true;
              executor.check(context);
              registrationAttempted = true;
              await ports.network!.registerDownload!(downloadId, image.url, handle, context);
              executor.check(context);
              return { destination: handle, installedVersion: identity.firmwareVersion, savedConnection };
            } catch (error) { await cleanupRegistration(context); throw error; }
          }, { signal: operation.controller.signal });
          const reconnect = reconnectInput(ports, device.serialNumber, resolveBoundDeviceMac?.(device.serialNumber),
            savedConnection, { scanTimeoutMs: 5000, connectionTimeoutMs: 10000 });
          await executor.run({ UpdateFirmware: { device: device.serialNumber,
            image: { version: image.version, size_bytes: image.sizeUnits, crc32: image.crc32 }, download_id: downloadId,
            reconnect_hint: { ...reconnect.command.Reconnect.hint, stored_peripheral_id: device.id, stored_name: null } } }, {
            operation: 'UpdateFirmware', operationId: 'firmware', signal: operation.controller.signal,
            reconnectTarget: reconnect.address ? { address: reconnect.address, peripheralId: device.id } : undefined,
            savedConnection: reconnect.options.reconnectTarget?.peripheralId === device.id ? savedConnection : undefined,
            firmwareConfirmation: {
              installedVersion,
              restartRequested: image.restartRequested === true,
              verifiedAt: () => verifiedAtMs ??= Date.now(),
              async beforeTransfer(context) {
                const grant = typeof image.grantBlob === 'function' ? await image.grantBlob() : image.grantBlob;
                executor.check(context);
                if (image.grantBlob !== undefined) {
                  if (!grant) throw new BotaJsHostError('authorization_required', 'UpdateFirmware');
                  await deviceControls.execute('writeGrant', [device, grant], context);
                }
                if (discardOldConfirmation) await ports.persistence.remove('workflow/firmware', context);
              },
              restoreBudget(checkpoint) {
                if (!checkpoint) return 0;
                const saved = object(checkpoint);
                const started = saved.verified_at_ms;
                if (saved.workflow !== 'FirmwareUpdate' || saved.operation !== 'UpdateFirmware' ||
                    saved.device !== device.serialNumber || saved.firmware_version !== image.version ||
                    saved.phase !== 'Reconnecting') return 0;
                discardOldConfirmation = image.restartRequested === true;
                if (!image.sha256 || !/^[0-9a-f]{64}$/i.test(image.sha256) || typeof saved.package_sha256 !== 'string' ||
                    saved.package_sha256.toLowerCase() !== image.sha256.toLowerCase() ||
                    typeof saved.verification_attempt !== 'string' || !/^[a-f0-9]{32}$/i.test(saved.verification_attempt) ||
                    typeof started !== 'number' || !Number.isSafeInteger(started)) return 0;
                const elapsed = Date.now() - started;
                if (elapsed < 0 || elapsed >= budget) return 0;
                verifiedAtMs = started;
                recoveryDeadline = performance.now() + budget - elapsed;
                return budget - elapsed;
              },
            },
            firmwareRemainingMs: () => recoveryDeadline === undefined ? undefined :
              Math.max(0, Math.ceil(recoveryDeadline - performance.now())),
            firmwareVerify: { peripheralId: device.id, serial: device.serialNumber, serialCharacteristic: text(metadata.CHAR_SERIAL_NUMBER),
              identityService: text(metadata.SERVICE_DEVICE_INFO), versionCharacteristic: text(metadata.CHAR_FIRMWARE_REVISION),
              version: image.version, service: text(metadata.SERVICE_BOTA_STORAGE),
              control: text(metadata.CHAR_TRANSFER_CONTROL), status: text(metadata.CHAR_TRANSFER_STATUS) },
            firmwareDownload: { id: downloadId, handle: destination, size: image.sizeUnits, sha256: image.sha256 },
            onNotification(value) {
              const notification = object(value).FirmwareProgress;
              if (!notification) return;
              const progress = object(object(notification).progress!);
              const phase = firmwarePhase(progress.phase);
              if (phase === 'reconnecting' && connection?.device.id === device.id) {
                // The core retired this physical link. A delayed observer from it
                // must not invalidate a replacement that reuses the OS identifier.
                connection = null;
                presenceSession = '';
                connectionGeneration++;
                emit('onDeviceDisconnected', {});
              }
              if (!recoveryTimer && (phase === 'rebooting' || phase === 'reconnecting')) {
                // Generated core notifications are consumed in this executor: the
                // first verified phase starts one budget shared with readback.
                // Download and transfer time must not consume recovery time.
                verifiedAtMs ??= Date.now();
                recoveryDeadline ??= performance.now() + budget;
                recoveryTimer = setTimeout(() => { deadlineExpired = true; operation.controller.abort(); },
                  Math.max(0, recoveryDeadline - performance.now()));
              }
              const event = { phase, completedUnits: safeNumber(progress.completed_bytes), totalUnits: safeNumber(progress.total_bytes) };
              if (phase === 'complete') completedProgress = event;
              else emit('onFirmwareUpdateProgress', event);
            },
          }, cleanupRegistration);
          if (installedVersion === image.version && completedProgress) {
            captured(device);
            emit('onFirmwareUpdateProgress', completedProgress);
            return;
          }
          const peripheralId = executor.connectedPeripheralId;
          if (!peripheralId || recoveryDeadline === undefined) throw new BotaJsHostError('connection_not_verified', 'UpdateFirmware');
          const remaining = recoveryDeadline - performance.now();
          if (remaining <= 0) throw new BotaJsHostError('timeout', 'UpdateFirmware', true, undefined, 'firmware_version_confirmation_timeout');
          await adoptConnection({ ...device, id: peripheralId, firmwareVersion: '', connectionState: 'connected' },
            'VerifyFirmwareConnection', image.version, operation.controller.signal);
          if (completedProgress) emit('onFirmwareUpdateProgress', completedProgress);
        } catch (error) {
          if (deadlineExpired && error instanceof BotaJsHostError &&
              ['operation_cancelled', 'stale_host_owner'].includes(error.code)) {
            throw new BotaJsHostError('timeout', 'UpdateFirmware', true, undefined, 'firmware_version_confirmation_timeout');
          }
          throw error;
        } finally {
          if (recoveryTimer) clearTimeout(recoveryTimer);
          if (registrationContext && !cleanupPromise) await cleanupRegistration(registrationContext);
        }
      })().finally(() => { if (firmwareOperation === operation) firmwareOperation = undefined; });
      return operation.work;
    };
    adapter.cancelFirmwareUpdate = async () => {
      const operation = firmwareOperation;
      operation?.controller.abort();
      await executor.cancel('firmware');
      await operation?.work.catch(() => {});
    };
  }

  async function prepareLease(device: NativeConnectedDevice, operationId: string, operation: string): Promise<OperationLease> {
    captured(device);
    if (operationLeases.has(operationId)) throw new BotaJsHostError('operation_in_progress', operation);
    const lease: OperationLease = { device, physicalGeneration: connection!.generation,
      scope: ports.persistence.namespace, cancelled: false };
    operationLeases.set(operationId, lease);
    try {
      await direct(operation, async context => {
        lease.context = context;
        checkLease(lease, operation);
        await deviceControls.execute('readIdentity', [device], context);
        checkLease(lease, operation);
        if (operation === 'VerifyStreamingIdentity') await authorizeRecording(device, context, lease);
      });
      return lease;
    } catch (error) { operationLeases.delete(operationId); throw error; }
  }
  function resetOwnerKey(device: NativeConnectedDevice): string { return `reset-owner/${device.serialNumber}`; }
  function validateResetJournal(journal: JsValue | null, device: NativeConnectedDevice, generation: number): JsValue {
    return core.codec('validateFactoryResetJournal', { journal, serialNumber: device.serialNumber,
      currentBindingGeneration: String(generation) });
  }
  async function saveResetOwner(device: NativeConnectedDevice, commandId: string, bindingGeneration: number,
    durable: JsValue, context: JsHostContext, applicationPersistence: boolean): Promise<void> {
    checkWorkflowOwner(context, device.serialNumber);
    const result = object(durable).result!;
    const journal = validateResetJournal({ serialNumber: device.serialNumber, commandId,
      bindingGeneration: String(bindingGeneration), result }, device, bindingGeneration);
    const existing = validateResetJournal(await ports.persistence.load(resetOwnerKey(device), context), device, bindingGeneration);
    if (existing !== null && object(existing).commandId !== commandId) throw new BotaJsHostError('stable_identity_mismatch', 'FactoryReset');
    await ports.persistence.save(resetOwnerKey(device), journal, context);
    checkWorkflowOwner(context, device.serialNumber);
    const readback = validateResetJournal(await ports.persistence.load(resetOwnerKey(device), context), device, bindingGeneration);
    if (JSON.stringify(readback) !== JSON.stringify(journal)) throw new BotaJsHostError('persistence_failed', 'FactoryReset');
    if (applicationPersistence) await materialEffects.requestFactoryResetPersistence(device.serialNumber,
      safeNumber(object(result).deleted_recording_count), context);
  }
  async function clearResetOwner(device: NativeConnectedDevice, commandId: string, generation: number,
    lease: OperationLease): Promise<void> {
    await direct('ClearFactoryResetJournal', async context => {
      checkLease(lease, context.operation);
      const journal = validateResetJournal(await ports.persistence.load(resetOwnerKey(device), context), device, generation);
      if (journal === null || object(journal).commandId !== commandId) throw new BotaJsHostError('stable_identity_mismatch', 'FactoryReset');
      await ports.persistence.remove(resetOwnerKey(device), context);
    });
  }
  async function requestProfile(operationId: string, lease: OperationLease, recording: NativeEncryptedUploadV2Recording,
    capability: JsValue, checkpoint: JsValue, context: JsHostContext): Promise<NativeEncryptedUploadV2ProfileDecision> {
    const requestId = `profile:${operationId}:${context.generation}:${++registration}`;
    let abort!: () => void;
    try {
      return await new Promise((resolve, reject) => {
        abort = () => reject(new BotaJsHostError('operation_cancelled', context.operation));
        profiles.set(requestId, { operationId, lease, resolve, reject });
        context.signal.addEventListener('abort', abort, { once: true });
        if (context.signal.aborted || lease.cancelled) { abort(); return; }
        try { emit('onEncryptedUploadV2ProfileRequested', { requestId, operationId, recording,
          capability, ...(checkpoint === null ? {} : { checkpoint }) }); }
        catch (error) { reject(error); }
      });
    } finally { profiles.delete(requestId); context.signal.removeEventListener('abort', abort); }
  }

  async function response(context: JsHostContext, source: GattAddress, write: () => Promise<void>): Promise<Uint8Array> {
    let resolve!: (value: Uint8Array) => void;
    let reject!: (error: unknown) => void;
    const result = new Promise<Uint8Array>((yes, no) => { resolve = yes; reject = no; });
    void result.catch(() => {});
    const abort = () => reject(new BotaJsHostError('cancelled', context.operation));
    const timer = setTimeout(() => reject(new BotaJsHostError('timeout', context.operation)), 30_000);
    context.signal.addEventListener('abort', abort, { once: true });
    let subscription: JsHostSubscription | undefined;
    let accepting = false;
    let transportFailed = false;
    let transportError: unknown;
    const generation = connection?.generation;
    try {
      subscription = await executor.gatt(context, () => ports.ble.subscribe(source, value => {
        if (!accepting || context.signal.aborted) return;
        if (connection?.generation !== generation) { reject(new BotaJsHostError('identity_mismatch', context.operation)); return; }
        if (!(value instanceof Uint8Array)) { reject(new BotaJsHostError('opaque_packet_requires_protected_port', context.operation)); return; }
        resolve(value);
      }, context, error => { transportFailed = true; transportError = error; reject(error); }));
      if (transportFailed) throw transportError;
      accepting = true;
      await write();
      return await result;
    } finally {
      clearTimeout(timer);
      context.signal.removeEventListener('abort', abort);
      accepting = false;
      try { await subscription?.remove(); } catch (error) { executor.markCleanupFailed(error); throw error; }
    }
  }
  return adapter;
}

/** Preserve the public phase names when translating the Rust enum. */
function firmwarePhase(value: JsValue | undefined): string {
  switch (value) {
    case 'Downloading': return 'downloading';
    case 'AwaitingDevice': return 'awaiting_device';
    case 'Transferring': return 'transferring';
    case 'Verifying': return 'verifying';
    case 'Rebooting': return 'rebooting';
    case 'Reconnecting': return 'reconnecting';
    case 'Complete': return 'complete';
    default: throw new BotaJsHostError('invalid_core_result', 'UpdateFirmware');
  }
}

function object(value: JsValue | undefined): { readonly [key: string]: JsValue } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new BotaJsHostError('invalid_core_result', 'Validate');
  return value as { readonly [key: string]: JsValue };
}
function text(value: JsValue | undefined): string {
  if (typeof value !== 'string') throw new BotaJsHostError('invalid_core_result', 'Validate');
  return value;
}
function packet(value: JsValue): Uint8Array {
  if (!Array.isArray(value) || value.some(byte => typeof byte !== 'number' || !Number.isInteger(byte) || byte < 0 || byte > 255)) {
    throw new BotaJsHostError('invalid_core_packet', 'Validate');
  }
  return Uint8Array.from(value as number[]);
}
function safeNumber(value: JsValue | undefined): number {
  const result = Number(value);
  if (!Number.isSafeInteger(result) || result < 0) throw new BotaJsHostError('public_number_out_of_range', 'Validate');
  return result;
}
function uuidBytes(value: string): number[] {
  const compact = value.replaceAll('-', '');
  if (!/^[a-f0-9]{32}$/i.test(compact)) throw new BotaJsHostError('invalid_recording_uuid', 'Validate');
  return compact.match(/../g)!.map(byte => parseInt(byte, 16));
}
