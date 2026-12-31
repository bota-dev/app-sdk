import { BotaJsHostError } from './executor';
import type { JsLocalWifiPort } from './localWifi';
import type { JsFirmwareDiagnostic } from './firmwareDiagnostics';
/** Primitive host contracts. Implementations supply OS effects, never Bota workflows. */
export type JsValue = null | boolean | number | string | readonly JsValue[] |
  { readonly [key: string]: JsValue };
export type Decimal = string;
export type CoreCapability = 'Ble' | 'Timer' | 'Persistence' | 'SecureStorage' |
  'NetworkTransfer' | 'Progress' | 'HostMaterial' | 'RecordingSink' | 'FirmwareBlob';

export interface RawCoreEffect {
  request_id: Decimal;
  operation: string;
  cancellation_id: readonly number[];
  effect: JsValue;
}
export interface RawCoreResult {
  effects: readonly RawCoreEffect[];
  status: JsValue;
}
export type RawCoreResponse = { ok: true; result: RawCoreResult } |
  { ok: false; error: { code: string; operation: string; retryable: boolean; protocol_status?: number; detail?: string } };
export interface RawCoreRequest {
  version: 1;
  action: 'start' | 'dispatch' | 'cancel' | 'status';
  generation?: Decimal;
  operation?: string;
  cancellation_id?: readonly number[];
  command?: JsValue;
  capabilities?: readonly CoreCapability[];
  event?: { request_id: Decimal; kind: JsValue };
}
export interface RawJsCoreEngine {
  request(input: RawCoreRequest): RawCoreResponse;
  dispose(): void;
}
export interface RawJsCoreFactory {
  createEngine(): RawJsCoreEngine;
  /** Calls the generated shared Rust codec; handwritten hosts do not encode wire packets. */
  codec(name: string, input: JsValue): JsValue;
  /** Validate this exact save/ack effect in Rust. Returns its normalized checkpoint. */
  validateWindow?(request: JsValue, effect: JsValue): JsValue;
  /** Owned binary payload exists only for AppendCiphertext. Never retry a consumed END. */
  receiveWindow?(receiverId: number, frame: Uint8Array): { action: JsValue; ciphertext?: Uint8Array };
  /** Null means the frame was not consumed. Any rejection is terminal. */
  tryReceiveData?(receiverId: number, frame: Uint8Array): JsValue;
}

export interface JsHostContext {
  /** Ordinal scoped to a single firmware operation, with no device identifiers. */
  readonly firmwareCandidateOrdinal?: number;
  /** Optional observation of native Connect cancellation and its joined result. */
  readonly onConnectCancel?: (phase: 'started' | 'completed' | 'failed', error?: unknown) => void;
  /** Android system lookup found the bound GATT link for this connect only. */
  readonly retainedGatt?: boolean;
  /** Set only on the initial foreground Android auto-reconnect scan. */
  readonly lowLatencyScan?: boolean;
  /** The service-filtered system lookup has already run for this attempt. */
  readonly systemLookupAttempted?: boolean;
  readonly operationId: string;
  readonly operation: string;
  readonly requestId: Decimal;
  readonly cancellationId: string;
  readonly generation: Decimal;
  readonly signal: AbortSignal;
}
export interface JsHostSubscription { remove(): Promise<void> }
export interface GattAddress {
  subscriptionType?: 'indication';
  serviceUuid: string;
  characteristicUuid: string;
  peripheralId?: string;
}
export interface JsHostCandidate {
  /** Retrieved from the OS control-service list without an advertisement. */
  systemConnected?: true;
  peripheral_id: string;
  name: string | null;
  advertised_address: string | null;
  rssi: number;
}
export interface JsAdvertisementMetadata {
  readonly deviceType?: 'bota_pin' | 'bota_pin_4g' | 'bota_note' | 'bota_pin_pro';
  readonly serialSuffix?: string;
}
/** Scoped OS handle. Private keys remain opaque; bounded transport bytes may be internal JS values. */
export interface OpaqueHostHandle {
  readonly id: string;
  readonly kind: 'file' | 'firmware' | 'material' | 'protected_packet';
  readonly scope: string;
  /** Exact append length when this reference names a protected packet/range. */
  readonly byteLength?: Decimal;
}
export type JsGattValue = Uint8Array | OpaqueHostHandle;
export interface JsBlePort {
  /** Metadata decoded directly from the most recent manufacturer advertisement. */
  advertisementMetadata?(peripheralId: string): JsAdvertisementMetadata | undefined;
  /** Optional service-filtered system link check. Never implies local ownership. */
  isSystemConnected?(peripheralId: string): Promise<boolean>;
  /** Actual OS radio/permission state; absence remains unknown. */
  readBluetoothState?(context: JsHostContext): Promise<string>;
  observeBluetoothState?(onState: (state: string) => void, context: JsHostContext,
    onError?: (error: unknown) => void): Promise<JsHostSubscription>;
  scan(allowDuplicates: boolean, onCandidate: (candidate: JsHostCandidate) => void,
    context: JsHostContext, onError?: (error: unknown) => void): Promise<JsHostSubscription>;
  connect(peripheralId: string, context: JsHostContext, mode?: 'known'): Promise<void>;
  discoverServices(peripheralId: string, context: JsHostContext): Promise<void>;
  /** Establish and verify transport security before connection adoption or business IO. */
  ensureSecure?(peripheralId: string, context: JsHostContext): Promise<void>;
  /** Inspect the discovered GATT services of the captured local connection. */
  hasService?(peripheralId: string, serviceUuid: string, context: JsHostContext): Promise<boolean>;
  verifyDiagnosticSecurity?(peripheralId: string, context: JsHostContext): Promise<void>;
  hasDiagnosticPair?(peripheralId: string, service: string, request: string, response: string, context: JsHostContext, mode?: 'notification'): Promise<boolean>;
  disconnect(peripheralId: string, context: JsHostContext): Promise<void>;
  getMtu?(peripheralId: string, context: JsHostContext): Promise<number>;
  observeDisconnect?(peripheralId: string, onDisconnect: (error?: string) => void,
    context: JsHostContext): Promise<JsHostSubscription>;
  read(address: GattAddress, context: JsHostContext): Promise<JsGattValue>;
  write(address: GattAddress, value: Uint8Array, withResponse: boolean,
    context: JsHostContext): Promise<void>;
  subscribe(address: GattAddress, onValue: (value: JsGattValue) => void,
    context: JsHostContext, onError?: (error: unknown) => void): Promise<JsHostSubscription>;
  /** Writes a host-held protected range; framing is a shared-code primitive. */
  writeOpaque?(address: GattAddress, handle: OpaqueHostHandle, offset: Decimal,
    maximumLength: number, withResponse: boolean, context: JsHostContext): Promise<void>;
}
export interface JsPersistencePort {
  /** Non-secret identity containing account/project/user/environment scope. */
  readonly namespace: string;
  load(key: string, context: JsHostContext): Promise<JsValue | null>;
  /** Must return the committed value read from disk, never the supplied object. */
  saveAndReadBack?(key: string, value: JsValue, context: JsHostContext,
    observeCommit?: (durationsMs: readonly number[]) => void): Promise<JsValue>;
  /** Resolve only after the complete replacement is durable and readable. */
  save(key: string, value: JsValue, context: JsHostContext): Promise<void>;
  remove(key: string, context: JsHostContext): Promise<void>;
}
/** File length is for the entire durable file. SHA-256 covers only the requested prefix. */
export interface JsFilePrefixProof { durableUnits: Decimal; sha256: string }

/** Validate OS proof shape before passing the digest to the shared core for comparison. */
export function verifiedPrefix(proof: JsFilePrefixProof, expected: Decimal, exact = true): { length: string; sha256: number[] } {
  const validLength = (value: string) => typeof value === 'string' && /^(0|[1-9][0-9]{0,19})$/.test(value)
    && BigInt(value) <= 18446744073709551615n;
  if (!proof || !validLength(proof.durableUnits) || !validLength(expected)
    || (exact ? proof.durableUnits !== expected : BigInt(proof.durableUnits) < BigInt(expected))) {
    throw new BotaJsHostError('durable_file_mismatch', 'TransferRecording');
  }
  if (typeof proof.sha256 !== 'string' || !/^[0-9a-f]{64}$/.test(proof.sha256)) {
    throw new BotaJsHostError('integrity_failed', 'TransferRecording');
  }
  return { length: proof.durableUnits, sha256: proof.sha256.match(/../g)!.map(byte => parseInt(byte, 16)) };
}

export interface JsFilePort {
  /** Query durable length without reading file contents. */
  durableLength?(handle: OpaqueHostHandle, context: JsHostContext): Promise<Decimal>;
  /** Re-read [0, prefix) from storage and return lowercase SHA-256, independent of any append cache. */
  inspectPrefix?(handle: OpaqueHostHandle, prefix: Decimal, context: JsHostContext): Promise<JsFilePrefixProof>;
  /** Append at the exact offset, flush, then return the durable digest through the appended bytes. */
  appendVerified?(handle: OpaqueHostHandle, offset: Decimal, bytes: Uint8Array,
    context: JsHostContext): Promise<JsFilePrefixProof>;
  flush?(handle: OpaqueHostHandle, context: JsHostContext): Promise<void>;
  create?(kind: 'file' | 'firmware', context: JsHostContext): Promise<OpaqueHostHandle>;
  /** Reopen the same scoped logical file after process loss; create only when absent. */
  open(logicalId: string, kind: 'file' | 'firmware', context: JsHostContext): Promise<OpaqueHostHandle>;
  metadata(handle: OpaqueHostHandle, context: JsHostContext): Promise<{
    durableUnits: Decimal; localPath?: string; crc32?: number; sha256?: string;
  }>;
  append(handle: OpaqueHostHandle, offset: Decimal, value: JsGattValue,
    context: JsHostContext): Promise<{ durableUnits: Decimal }>;
  truncate(handle: OpaqueHostHandle, size: Decimal, context: JsHostContext): Promise<void>;
  read(handle: OpaqueHostHandle, offset: Decimal, maximumLength: number,
    context: JsHostContext): Promise<JsGattValue>;
  finalize(handle: OpaqueHostHandle, expectedCrc32: number | null,
    context: JsHostContext): Promise<{ durableUnits: Decimal; localPath?: string }>;
  remove(handle: OpaqueHostHandle, context: JsHostContext): Promise<void>;
}
export interface JsNetworkPort {
  registerDownload?(registrationId: Decimal, url: string, destination: OpaqueHostHandle,
    context: JsHostContext): Promise<void>;
  unregister?(registrationId: Decimal, context: JsHostContext): Promise<void>;
  /** Registrations hold the exact request/headers/file; no Bota endpoint is inferred. */
  download(registrationId: Decimal,
    onProgress: (completed: Decimal, total: Decimal | null) => void,
    context: JsHostContext): Promise<{ crc32: number;
      /** Metadata measured on the registered destination after the last write. */
      file?: { fileId: string; durableUnits: Decimal; sha256?: string };
    }>;
  upload(registrationId: Decimal, source: string,
    onProgress: (completed: Decimal, total: Decimal) => void,
    context: JsHostContext): Promise<void>;
}
export interface JsHostMaterialPort {
  prepare(kind: 'provisioning' | 'factory_reset', metadata: JsValue,
    context: JsHostContext): Promise<OpaqueHostHandle>;
  /** Only public size/generation/context evidence, never protected document bytes. */
  evidence(handle: OpaqueHostHandle, context: JsHostContext): Promise<JsValue>;
  release(handle: OpaqueHostHandle, context: JsHostContext): Promise<void>;
}
export interface JsLifecyclePort {
  /** Native clock while a bounded BLE task is running. Otherwise use the host timer. */
  waitForBlePoll?(milliseconds: number, signal: AbortSignal): Promise<void> | undefined;
  current(): 'foreground' | 'background' | 'suspended';
  observe(listener: (state: 'foreground' | 'background' | 'suspended') => void): JsHostSubscription;
  /** True only if this installed host can start/settle JS tasks in the background. */
  backgroundExecution: boolean;
}
export interface BotaJsHostPorts {
  /** Connect only to the configured Bota HTTPS API host on TCP 443. */
  readonly openResetSocket?: (context: JsHostContext) => Promise<import('./resetHttps').ResetSocket>;
  readonly apiVersion: 1;
  readonly platform: string;
  /** Permanently abort this captured scope on logout or account/project/binding change. */
  readonly signal?: AbortSignal;
  readonly checkScope?: () => void;
  readonly ble: JsBlePort;
  readonly persistence: JsPersistencePort;
  readonly randomBytes: (length: number) => Uint8Array | Promise<Uint8Array>;
  /** BLE only. Limits new requests, never changes the window of a durable resume. */
  readonly bleWindowLimit?: 16 | 32 | 64;
  /** Optional bounded, numeric SDK timings. No GATT values or recording identifiers. */
  readonly onBleWindowTimings?: (report: BleWindowReport) => void | Promise<void>;
  readonly files?: JsFilePort;
  readonly network?: JsNetworkPort;
  readonly localWifi?: JsLocalWifiPort;
  readonly material?: JsHostMaterialPort;
  readonly lifecycle?: JsLifecyclePort;
  /** Optional bounded firmware evidence. Observer failures never affect the workflow. */
  readonly onFirmwareDiagnostic?: (event: Readonly<JsFirmwareDiagnostic>) => void | Promise<void>;
}

export interface BleWindowReport {
  readonly replayedAcks?: number;
  readonly startedAtMs: number;
  readonly finishedAtMs: number;
  readonly ciphertextBytes: number;
  readonly resumeOffset: number;
  readonly partialRow?: readonly number[];
  readonly windowPackets: number;
  readonly payloadBytes: number;
  readonly reachedEof: boolean;
  readonly omitted: number;
  readonly columns: readonly string[];
  readonly rows: readonly (readonly number[])[];
}

export interface JsWorkflowOptions {
  initialAutoReconnect?: AbortSignal;
  retryAutoReconnect?: AbortSignal;
  /** A retry inside one automatic attempt may only inherit its radio-only restriction. */
  nestedAutoReconnect?: AbortSignal;
  systemCandidate?: { id: string; lookup(peripheralId: string): Promise<boolean> };
  reconnectTarget?: { address: string; peripheralId?: string };
  savedConnection?: JsValue;
  foregroundProbe?: { serial: string; storedName: string | null; storedAddress: string | null };
  /** Exact bound peripheral waiting in the system connection queue. */
  knownPeripheralId?: string;
  firmwareConfirmation?: {
    installedVersion: string;
    restartRequested: boolean;
    restoreBudget(checkpoint: JsValue | null): number;
    verifiedAt(): number;
    beforeTransfer(context: JsHostContext): Promise<void>;
  };
  firmwareRemainingMs?: () => number | undefined;
  firmwareVerify?: { peripheralId: string; serial: string; serialCharacteristic: string; identityService: string; versionCharacteristic: string; version: string; service: string; control: string; status: string };
  firmwareDownload?: { id: Decimal; handle: OpaqueHostHandle; size: number; sha256?: string };
  operation: string;
  operationId?: string;
  capabilities?: readonly CoreCapability[];
  signal?: AbortSignal;
  onNotification?: (notification: JsValue) => void;
  onProgress?: (completed: Decimal, total: Decimal) => void;
  /** Application/generation journal must settle before the core receives save acknowledgement. */
  beforeFactoryResetReceipt?: (result: JsValue, context: JsHostContext) => Promise<void>;
}
export interface JsWorkflowResult { notifications: readonly JsValue[] }

/** JS effect mechanics supplied alongside the generated core, never a native SDK workflow. */
export interface JsEffectContext extends JsHostContext {
  emit(kind: JsValue): Promise<void>;
  addCleanup(cleanup: () => Promise<void>): void;
}
export type JsEffectHandler = (effect: JsValue, context: JsEffectContext) => Promise<JsValue | null>;
