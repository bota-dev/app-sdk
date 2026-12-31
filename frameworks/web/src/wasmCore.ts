import initWasm, {
  recordingAccessField,
  encodeUploadContextBegin,
  decodeUploadContextSnapshot,
  validateUploadContextDocument,
  decodeUploadAuthorizationIdentity,
  admittedManifestLength, validateRecipientMaterial,
  WebCoreBridge as GeneratedWebCoreBridge,
  WebIntegrityHasher as GeneratedWebIntegrityHasher,
  decodeConnectionSettings as decodeGeneratedConnectionSettings,
  decodeDeprovisionResult as decodeGeneratedDeprovisionResult,
  decodeDeviceStatus as decodeGeneratedDeviceStatus,
  decodeEncryptedUploadV2Capabilities as decodeGeneratedCapabilities,
  decodeEncryptedUploadV2SignedBlobResult as decodeGeneratedEncryptedUploadV2SignedBlobResult,
  decodeEncryptedUploadV2Status as decodeGeneratedEncryptedUploadV2Status,
  decodeEncryptedUploadV2Transfer as decodeGeneratedEncryptedUploadV2Transfer,
  decodeRecordingControlResult as decodeGeneratedRecordingControlResult,
  decodeRecordingList as decodeGeneratedRecordingList,
  decodeWiFiConfigResult as decodeGeneratedWiFiConfigResult,
  decodeWiFiScanUpdate as decodeGeneratedWiFiScanUpdate,
  decodeWiFiStatus as decodeGeneratedWiFiStatus,
  encodeConnectionSettings as encodeGeneratedConnectionSettings,
  encodeDeprovisionCommand as encodeGeneratedDeprovisionCommand,
  encodeEncryptedUploadV2SignedBlob as encodeGeneratedEncryptedUploadV2SignedBlob,
  encodeEncryptedUploadV2Transfer as encodeGeneratedEncryptedUploadV2Transfer,
  encodeRecordingConfirm as encodeGeneratedRecordingConfirm,
  encodeRecordingControlCommand as encodeGeneratedRecordingControlCommand,
  encodeRecordingListCommand as encodeGeneratedRecordingListCommand,
  encodeWiFiCredentials as encodeGeneratedWiFiCredentials,
  encodeWiFiGrant as encodeGeneratedWiFiGrant,
  encodeWiFiScanCommand as encodeGeneratedWiFiScanCommand,
} from './generated/bota_device_sdk_core.js'

import type {
  CoreBridge,
  CoreCheckpointPhase,
  CoreConnectionSettings,
  CoreDecodedConnectionSettings,
  CoreDeviceCandidate,
  CoreDeviceRecording,
  CoreEffect,
  CoreEffectEnvelope,
  CoreEncryptedUploadV2Checkpoint,
  CoreEncryptedUploadV2Evidence,
  CoreEncryptedUploadV2Input,
  CoreEncryptedUploadV2OutboundTransferFrame,
  CoreEncryptedUploadV2SignedBlobFrame,
  CoreEncryptedUploadV2SignedBlobResult,
  CoreEncryptedUploadV2Status,
  CoreEncryptedUploadV2TransferFrame,
  CoreHostEvent,
  CoreIntegrityHasher,
  CoreOperationResult,
  CoreNotification,
  CoreOperation,
  CoreWorkflowCheckpoint,
  CoreWorkflowKind,
  CoreWorkflowStatus,
  CoreWiFiScanUpdate,
  CoreWiFiStatusInfo,
} from './core.ts'
import { createCoreLoader } from './core.ts'
import {
  BotaSDKError,
  normalizeCoreError,
  normalizePrivateCoreError,
} from './errors.ts'
import type {
  DeviceState,
  DeviceStatus,
  EncryptedUploadV2Capabilities,
  ModemInfo,
} from './models.ts'

type UnknownRecord = Record<string, unknown>

export async function createWasmCore(moduleInput?: unknown): Promise<CoreBridge> {
  try {
    if (moduleInput === undefined) {
      await initWasm()
    } else {
      await initWasm({ module_or_path: moduleInput as WebAssembly.Module })
    }
    return new WasmCoreAdapter(new GeneratedWebCoreBridge())
  } catch (error) {
    throw normalizeCoreError(error, 'initialize')
  }
}

export const loadDefaultCore = createCoreLoader(() => createWasmCore())

class WasmCoreAdapter implements CoreBridge {
  readonly recordingAccessField = recordingAccessField
  private readonly generated: GeneratedWebCoreBridge

  constructor(generated: GeneratedWebCoreBridge) {
    this.generated = generated
  }

  startExactConnection(
    input: Parameters<CoreBridge['startExactConnection']>[0],
  ): CoreEffectEnvelope[] {
    try {
      return normalizeEffects(this.generated.startExactConnection(
        input.expectedSerialNumber,
        input.peripheralId,
        input.name,
        input.cancellationId,
      ))
    } catch (error) {
      throw normalizeCoreError(error, 'connect')
    }
  }

  startSelectedConnection(
    input: Parameters<CoreBridge['startSelectedConnection']>[0],
  ): CoreEffectEnvelope[] {
    try {
      return normalizeEffects(this.generated.startSelectedConnection(
        input.peripheralId,
        input.name,
        input.cancellationId,
      ))
    } catch (error) {
      throw normalizeCoreError(error, 'connect')
    }
  }

  startReconnect(
    input: Parameters<CoreBridge['startReconnect']>[0],
  ): CoreEffectEnvelope[] {
    try {
      return normalizeEffects(this.generated.startReconnect({
        expected_serial: input.expectedSerialNumber,
        hint: rawReconnectHint(input.hint),
        cancellation_id: rawBytes(input.cancellationId),
      }))
    } catch (error) {
      throw normalizePrivateCoreError(error, 'reconnect')
    }
  }

  startProvisioning(
    input: Parameters<CoreBridge['startProvisioning']>[0],
  ): CoreEffectEnvelope[] {
    try {
      return normalizeEffects(this.generated.startProvisioning({
        serial_number: input.serialNumber,
        material_id: input.materialId,
        cancellation_id: rawBytes(input.cancellationId),
      }))
    } catch (error) {
      throw normalizePrivateCoreError(error, 'provision')
    }
  }

  startRecordingTransfer(
    input: Parameters<CoreBridge['startRecordingTransfer']>[0],
  ): CoreEffectEnvelope[] {
    try {
      return normalizeEffects(this.generated.startRecordingTransfer({
        serial_number: input.serialNumber,
        recording_uuid: input.recordingUuid,
        sink_id: input.sinkId,
        total_units: input.totalUnits,
        cancellation_id: rawBytes(input.cancellationId),
      }))
    } catch (error) {
      throw normalizePrivateCoreError(error, 'transfer_recording')
    }
  }

  startEncryptedUploadV2(
    input: CoreEncryptedUploadV2Input,
  ): CoreEffectEnvelope[] {
    try {
      return normalizeEffects(this.generated.startEncryptedUploadV2({
        serial_number: input.serialNumber,
        recording_uuid: input.recordingUuid,
        recording_generation: input.recordingGeneration,
        storage_format: input.storageFormat,
        upload_session_id: input.uploadSessionId,
        owner_revision: input.ownerRevision,
        transport_session_id: input.transportSessionId,
        material_id: input.materialId,
        sink_id: input.sinkId,
        policy: rawUploadPolicy(input.policy),
        capabilities: rawCapabilities(input.capabilities),
        window_packets: input.windowPackets,
        data_payload_bytes: input.dataPayloadBytes,
        ciphertext_length: input.ciphertextLength,
        ciphertext_sha256: rawBytes(input.ciphertextSha256),
        cancellation_id: rawBytes(input.cancellationId),
      }))
    } catch (error) {
      throw normalizePrivateCoreError(error, 'transfer_recording')
    }
  }

  startFirmwareUpdate(
    input: Parameters<CoreBridge['startFirmwareUpdate']>[0],
  ): CoreEffectEnvelope[] {
    try {
      return normalizeEffects(this.generated.startFirmwareUpdate({
        serial_number: input.serialNumber,
        version: input.version,
        size_bytes: input.sizeBytes,
        crc32: input.crc32,
        download_id: input.downloadId,
        reconnect_hint: rawReconnectHint(input.reconnectHint),
        cancellation_id: rawBytes(input.cancellationId),
      }))
    } catch (error) {
      throw normalizePrivateCoreError(error, 'update_firmware')
    }
  }

  startDeviceLogs(
    input: Parameters<CoreBridge['startDeviceLogs']>[0],
  ): CoreEffectEnvelope[] {
    try {
      return normalizeEffects(this.generated.startDeviceLogs({
        serial_number: input.serialNumber,
        cancellation_id: rawBytes(input.cancellationId),
      }))
    } catch (error) {
      throw normalizePrivateCoreError(error, 'read_device_logs')
    }
  }

  cancel(cancellationId: Uint8Array): CoreEffectEnvelope[] {
    try {
      return normalizeEffects(this.generated.cancel(cancellationId))
    } catch (error) {
      throw normalizePrivateCoreError(error, 'unknown')
    }
  }

  dispatch(event: CoreHostEvent): CoreEffectEnvelope[] {
    const rawEvent = rawHostEvent(event)
    try {
      return normalizeEffects(this.generated.dispatch(rawEvent))
    } catch (error) {
      throw normalizePrivateCoreError(error, 'unknown')
    } finally {
      scrubBridgeBytes(rawEvent)
    }
  }

  status(): CoreWorkflowStatus {
    try {
      return normalizeStatus(this.generated.status())
    } catch (error) {
      throw normalizePrivateCoreError(error, 'unknown')
    }
  }

  decodeDeviceStatus(bytes: Uint8Array): DeviceStatus {
    try {
      return normalizeDeviceStatus(decodeGeneratedDeviceStatus(bytes))
    } catch (error) {
      throw normalizeCoreError(error, 'read_snapshot')
    }
  }

  decodeEncryptedUploadV2Capabilities(
    bytes: Uint8Array,
  ): EncryptedUploadV2Capabilities {
    try {
      return normalizeCapabilities(decodeGeneratedCapabilities(bytes))
    } catch (error) {
      throw normalizeCoreError(error, 'read_snapshot')
    }
  }

  supportsEncryptedUploadV2Batch(
    capabilities: EncryptedUploadV2Capabilities,
  ): boolean {
    try {
      return this.generated.supportsEncryptedUploadV2Batch(
        rawCapabilities(capabilities),
      )
    } catch (error) {
      throw normalizeCoreError(error, 'transfer_recording')
    }
  }

  validateEncryptedUploadV2Profile(
    capabilities: EncryptedUploadV2Capabilities,
    recordingGeneration: number,
    storageFormat: number,
  ): void {
    try {
      this.generated.validateEncryptedUploadV2Profile(
        rawCapabilities(capabilities),
        recordingGeneration,
        storageFormat,
      )
    } catch (error) {
      throw normalizeCoreError(error, 'transfer_recording')
    }
  }

  decodeRecordingList(bytesValue: Uint8Array): CoreDeviceRecording[] {
    try {
      return normalizeRecordingList(decodeGeneratedRecordingList(bytesValue))
    } catch (error) {
      throw normalizePrivateCoreError(error, 'decode')
    }
  }

  encodeRecordingListCommand(): Uint8Array {
    try {
      return bytes(encodeGeneratedRecordingListCommand())
    } catch (error) {
      throw normalizePrivateCoreError(error, 'encode')
    }
  }

  encodeRecordingConfirm(recordingUuid: string): Uint8Array {
    try {
      return bytes(encodeGeneratedRecordingConfirm(recordingUuid))
    } catch (error) {
      throw normalizePrivateCoreError(error, 'encode')
    }
  }

  encodeDeprovisionCommand(): Uint8Array {
    try {
      return bytes(encodeGeneratedDeprovisionCommand())
    } catch (error) {
      throw normalizePrivateCoreError(error, 'encode')
    }
  }

  decodeDeprovisionResult(bytesValue: Uint8Array): CoreOperationResult {
    try {
      return normalizeOperationResult(decodeGeneratedDeprovisionResult(bytesValue))
    } catch (error) {
      throw normalizePrivateCoreError(error, 'decode')
    }
  }

  decodeConnectionSettings(bytesValue: Uint8Array): CoreDecodedConnectionSettings {
    try {
      return normalizeConnectionSettings(decodeGeneratedConnectionSettings(bytesValue))
    } catch (error) {
      throw normalizePrivateCoreError(error, 'decode')
    }
  }

  encodeConnectionSettings(
    settings: CoreConnectionSettings,
    model: Parameters<CoreBridge['encodeConnectionSettings']>[1],
  ): Uint8Array {
    try {
      return bytes(encodeGeneratedConnectionSettings(settings, model))
    } catch (error) {
      throw normalizePrivateCoreError(error, 'encode')
    }
  }

  encodeWiFiGrant(grant: string, capacity: number): Uint8Array {
    try {
      return bytes(encodeGeneratedWiFiGrant(grant, capacity))
    } catch (error) {
      throw normalizePrivateCoreError(error, 'encode')
    }
  }

  encodeWiFiCredentials(ssid: string, password: string): Uint8Array {
    try {
      return bytes(encodeGeneratedWiFiCredentials(ssid, password))
    } catch (error) {
      throw normalizePrivateCoreError(error, 'encode')
    }
  }

  encodeWiFiScanCommand(): Uint8Array {
    try {
      return bytes(encodeGeneratedWiFiScanCommand())
    } catch (error) {
      throw normalizePrivateCoreError(error, 'encode')
    }
  }

  decodeWiFiConfigResult(bytesValue: Uint8Array): CoreOperationResult {
    try {
      return normalizeOperationResult(decodeGeneratedWiFiConfigResult(bytesValue))
    } catch (error) {
      throw normalizePrivateCoreError(error, 'decode')
    }
  }

  decodeWiFiStatus(bytesValue: Uint8Array): CoreWiFiStatusInfo {
    try {
      return normalizeWiFiStatus(decodeGeneratedWiFiStatus(bytesValue))
    } catch (error) {
      throw normalizePrivateCoreError(error, 'decode')
    }
  }

  decodeWiFiScanUpdate(bytesValue: Uint8Array): CoreWiFiScanUpdate {
    try {
      return normalizeWiFiScanUpdate(decodeGeneratedWiFiScanUpdate(bytesValue))
    } catch (error) {
      throw normalizePrivateCoreError(error, 'decode')
    }
  }

  encodeRecordingControlCommand(action: 'start' | 'stop'): Uint8Array {
    try {
      return bytes(encodeGeneratedRecordingControlCommand(action))
    } catch (error) {
      throw normalizePrivateCoreError(error, 'encode')
    }
  }

  decodeRecordingControlResult(bytesValue: Uint8Array): CoreOperationResult {
    try {
      return normalizeOperationResult(decodeGeneratedRecordingControlResult(bytesValue))
    } catch (error) {
      throw normalizePrivateCoreError(error, 'decode')
    }
  }

  decodeEncryptedUploadV2Transfer(
    bytesValue: Uint8Array,
  ): CoreEncryptedUploadV2TransferFrame {
    try {
      return normalizeEncryptedUploadV2Transfer(
        decodeGeneratedEncryptedUploadV2Transfer(bytesValue),
      )
    } catch (error) {
      throw normalizePrivateCoreError(error, 'decode')
    }
  }

  encodeEncryptedUploadV2Transfer(
    frame: CoreEncryptedUploadV2OutboundTransferFrame,
  ): Uint8Array {
    try {
      return bytes(encodeGeneratedEncryptedUploadV2Transfer(rawCodecFrame(frame)))
    } catch (error) {
      throw normalizePrivateCoreError(error, 'encode')
    }
  }

  decodeEncryptedUploadV2Status(
    bytesValue: Uint8Array,
  ): CoreEncryptedUploadV2Status {
    try {
      return normalizeEncryptedUploadV2Status(
        decodeGeneratedEncryptedUploadV2Status(bytesValue),
      )
    } catch (error) {
      throw normalizePrivateCoreError(error, 'decode')
    }
  }

  encodeEncryptedUploadV2SignedBlob(
    frame: CoreEncryptedUploadV2SignedBlobFrame,
  ): Uint8Array {
    try {
      return bytes(encodeGeneratedEncryptedUploadV2SignedBlob(rawCodecFrame(frame)))
    } catch (error) {
      throw normalizePrivateCoreError(error, 'encode')
    }
  }

  decodeEncryptedUploadV2SignedBlobResult(
    bytesValue: Uint8Array,
  ): CoreEncryptedUploadV2SignedBlobResult {
    try {
      const value = record(
        decodeGeneratedEncryptedUploadV2SignedBlobResult(bytesValue),
      )
      return {
        blobKind: signedBlobKind(number(value.kind)),
        writeId: number(value.writeId),
        result: number(value.result),
      }
    } catch (error) {
      throw normalizePrivateCoreError(error, 'decode')
    }
  }

  createIntegrityHasher(): CoreIntegrityHasher {
    return new GeneratedWebIntegrityHasher()
  }

  encodeUploadContextBegin(attemptId: number): Uint8Array {
    try { return bytes(encodeUploadContextBegin(attemptId)) }
    catch (error) { throw normalizePrivateCoreError(error, 'encode') }
  }

  decodeUploadContextSnapshot(input: Uint8Array) {
    try {
      const value = record(decodeUploadContextSnapshot(input))
      return { state: number(value.state), attemptId: number(value.attemptId), result: number(value.result), payload: bytes(value.payload) }
    } catch (error) { throw normalizePrivateCoreError(error, 'decode') }
  }

  validateUploadContextDocument(kind: 3 | 4, value: Uint8Array): void {
    try { validateUploadContextDocument(kind, value) }
    catch (error) { throw normalizePrivateCoreError(error, 'decode') }
  }

  admittedManifestLength(input: Uint8Array, capabilities: EncryptedUploadV2Capabilities) {
    try { return admittedManifestLength(input, capabilities.flags, capabilities.maximumSignedBlobBytes, capabilities.maximumManifestBytes) }
    catch (error) { throw normalizePrivateCoreError(error, 'decode') }
  }

  validateRecipientMaterial(authorization: Uint8Array, manifest: Uint8Array, receipt = new Uint8Array()) {
    try { return validateRecipientMaterial(authorization, manifest, receipt) }
    catch (error) { throw normalizePrivateCoreError(error, 'decode') }
  }

  decodeUploadAuthorizationIdentity(input: Uint8Array) {
    try {
      const value = record(decodeUploadAuthorizationIdentity(input))
      return {
        profile: number(value.profile), storageFormat: number(value.storageFormat),
        policy: number(value.policy), channels: number(value.channels), flags: number(value.flags),
        ownerRevision: number(value.ownerRevision), recordingGeneration: number(value.recordingGeneration),
        minimumCiphertextLength: bigint(value.minimumCiphertextLength),
        maximumCiphertextLength: bigint(value.maximumCiphertextLength),
        uploadSessionId: string(value.uploadSessionId), recordingUuid: string(value.recordingUuid),
        ciphertextSha256: bytes(value.ciphertextSha256),
      }
    } catch (error) { throw normalizePrivateCoreError(error, 'decode') }
  }
}

function rawReconnectHint(
  hint: Parameters<CoreBridge['startReconnect']>[0]['hint'],
): UnknownRecord {
  return {
    stored_peripheral_id: hint.storedPeripheralId ?? undefined,
    advertised_address: hint.advertisedAddress ?? undefined,
    stored_name: hint.storedName ?? undefined,
    scan_timeout_ms: hint.scanTimeoutMs,
    connection_timeout_ms: hint.connectionTimeoutMs,
  }
}

function rawCapabilities(capabilities: EncryptedUploadV2Capabilities): UnknownRecord {
  return {
    flags: capabilities.flags,
    maximum_signed_blob_bytes: capabilities.maximumSignedBlobBytes,
    maximum_manifest_bytes: capabilities.maximumManifestBytes,
    maximum_data_payload_bytes: capabilities.maximumDataPayloadBytes,
    maximum_window_packets: capabilities.maximumWindowPackets,
    durable_checkpoint_interval_blocks: capabilities.durableCheckpointIntervalBlocks,
    maximum_missing_sequences: capabilities.maximumMissingSequences,
  }
}

function signedBlobKind(value: number): import('./core.ts').CoreSignedBlobKind {
  if (value === 1) return 'authorization'
  if (value === 2) return 'receipt'
  if (value === 3) return 'context_challenge'
  if (value === 4) return 'context_result'
  if (value === 10) return 'recording_access'
  throw internalBridgeError()
}

function rawUploadPolicy(policy: CoreEncryptedUploadV2Input['policy']): string {
  switch (policy) {
    case 'legacy_allowed': return 'LegacyAllowed'
    case 'v2_preferred': return 'V2Preferred'
    case 'v2_required': return 'V2Required'
    default: throw internalBridgeError()
  }
}

function rawCodecFrame(value: object): UnknownRecord {
  return Object.fromEntries(
    Object.entries(value).map(([key, item]) => [key, rawCodecValue(item)]),
  )
}

function rawCodecValue(value: unknown): unknown {
  if (value instanceof Uint8Array) return rawBytes(value)
  if (Array.isArray(value)) return value.map(rawCodecValue)
  if (value !== null && typeof value === 'object') return rawCodecFrame(value)
  return value
}

function normalizeRecordingList(value: unknown): CoreDeviceRecording[] {
  if (!Array.isArray(value)) throw internalBridgeError()
  return value.map((item) => {
    const recording = record(item)
    const codec = stringUnion(recording.codec, [
      'pcm_16k',
      'pcm_8k',
      'opus_16k',
      'opus_8k',
      'unknown',
    ] as const)
    const normalized: CoreDeviceRecording = {
      uuid: string(recording.uuid),
      startedAtTimestampSeconds: number(recording.startedAtTimestampSeconds),
      durationMilliseconds: bigint(recording.durationMilliseconds),
      fileSizeBytes: bigint(recording.fileSizeBytes),
      codec,
      encrypted: boolean(recording.encrypted),
    }
    const codecRaw = optionalNumber(recording.codecRaw)
    if (codecRaw !== null) normalized.codecRaw = byte(codecRaw)
    return normalized
  })
}

function normalizeOperationResult(value: unknown): CoreOperationResult {
  const raw = record(value)
  const result: CoreOperationResult = { success: boolean(raw.success) }
  const error = optionalString(raw.error)
  const errorRaw = optionalNumber(raw.errorRaw)
  if (error !== null) result.error = error
  if (errorRaw !== null) result.errorRaw = byte(errorRaw)
  return result
}

function normalizeConnectionSettings(value: unknown): CoreDecodedConnectionSettings {
  const raw = record(value)
  const enabled = record(raw.enabledConnections)
  const heartbeat = record(raw.heartbeatEnabledConnections)
  const power = record(raw.powerManagement)
  if (!Array.isArray(raw.uploadNetworkPreference)) throw internalBridgeError()
  return {
    enabledConnections: {
      wifi: boolean(enabled.wifi),
      cellular: boolean(enabled.cellular),
    },
    heartbeatEnabledConnections: {
      wifi: boolean(heartbeat.wifi),
      cellular: boolean(heartbeat.cellular),
    },
    uploadNetworkPreference: raw.uploadNetworkPreference.map((connection) =>
      stringUnion(connection, ['wifi', 'ble', 'cellular', 'unknown'] as const)
    ),
    powerManagement: {
      cellularIdleTimeoutSeconds: number(power.cellularIdleTimeoutSeconds),
      wifiIdleTimeoutSeconds: number(power.wifiIdleTimeoutSeconds),
    },
    streamingEnabled: boolean(raw.streamingEnabled),
    streamingFlushIntervalSeconds: byte(raw.streamingFlushIntervalSeconds),
    supportedVersion: boolean(raw.supportedVersion),
  }
}

function normalizeWiFiStatus(value: unknown): CoreWiFiStatusInfo {
  const raw = record(value)
  const result: CoreWiFiStatusInfo = {
    status: stringUnion(raw.status, [
      'idle',
      'connecting',
      'connected',
      'failed',
      'disconnected',
      'unknown',
    ] as const),
    statusRaw: byte(raw.statusRaw),
  }
  const signalStrength = optionalNumber(raw.signalStrength)
  const ssid = optionalString(raw.ssid)
  const lastError = optionalString(raw.lastError)
  if (signalStrength !== null) result.signalStrength = byte(signalStrength)
  if (ssid !== null) result.ssid = ssid
  if (lastError !== null) result.lastError = lastError
  return result
}

function normalizeWiFiScanUpdate(value: unknown): CoreWiFiScanUpdate {
  const raw = record(value)
  const kind = string(raw.kind)
  if (kind === 'pending') {
    return { kind, statusRaw: byte(raw.statusRaw) }
  }
  if (kind === 'done') {
    if (!Array.isArray(raw.networks)) throw internalBridgeError()
    return {
      kind,
      networks: raw.networks.map((item) => {
        const network = record(item)
        return {
          ssid: string(network.ssid),
          quality: byte(network.quality),
          isCurrent: boolean(network.isCurrent),
          isOpen: boolean(network.isOpen),
        }
      }),
      currentSsid: optionalString(raw.currentSsid),
    }
  }
  throw internalBridgeError()
}

function normalizeEncryptedUploadV2Status(
  value: unknown,
): CoreEncryptedUploadV2Status {
  const raw = record(value)
  return {
    phase: byte(raw.phase),
    result: u16(raw.result),
    transportSessionId: bigint(raw.transportSessionId),
    durableCiphertextBytes: bigint(raw.durableCiphertextBytes),
    progressPercent: byte(raw.progressPercent),
    transportProfile: byte(raw.transportProfile),
  }
}

function normalizeEncryptedUploadV2Transfer(
  value: unknown,
): CoreEncryptedUploadV2TransferFrame {
  const raw = record(value)
  const common = {
    flags: u16(raw.flags),
    transportSessionId: bigint(raw.transportSessionId),
  }
  switch (string(raw.kind)) {
    case 'list':
      return { kind: 'list', ...common }
    case 'recording_entry':
      return {
        kind: 'recording_entry',
        ...common,
        recordingUuid: string(raw.recordingUuid),
        recordingGeneration: u32(raw.recordingGeneration),
        storageFormat: byte(raw.storageFormat),
        completionState: byte(raw.completionState),
        startedAt: bigint(raw.startedAt),
        durationSeconds: u32(raw.durationSeconds),
        plaintextLength: bigint(raw.plaintextLength),
        ciphertextLength: bigint(raw.ciphertextLength),
        ciphertextSha256: bytes(raw.ciphertextSha256, 32),
      }
    case 'recording_list_end':
      return {
        kind: 'recording_list_end',
        ...common,
        count: u32(raw.count),
        listRevision: u32(raw.listRevision),
        listSha256: bytes(raw.listSha256, 32),
      }
    case 'start':
      return {
        kind: 'start',
        ...common,
        uploadSessionUuid: string(raw.uploadSessionUuid),
        recordingUuid: string(raw.recordingUuid),
        recordingGeneration: u32(raw.recordingGeneration),
        authorizationSha256: bytes(raw.authorizationSha256, 32),
        checkpointRevision: u32(raw.checkpointRevision),
        nextCiphertextOffset: bigint(raw.nextCiphertextOffset),
        prefixSha256: bytes(raw.prefixSha256, 32),
        windowPackets: u16(raw.windowPackets),
        dataPayloadBytes: u16(raw.dataPayloadBytes),
      }
    case 'start_ack':
      return {
        kind: 'start_ack',
        ...common,
        uploadSessionUuid: string(raw.uploadSessionUuid),
        recordingUuid: string(raw.recordingUuid),
        recordingGeneration: u32(raw.recordingGeneration),
        ciphertextLength: bigint(raw.ciphertextLength),
        ciphertextSha256: bytes(raw.ciphertextSha256, 32),
        windowPackets: u16(raw.windowPackets),
        dataPayloadBytes: u16(raw.dataPayloadBytes),
        checkpointIntervalBlocks: u32(raw.checkpointIntervalBlocks),
        checkpointRevision: u32(raw.checkpointRevision),
        nextCiphertextOffset: bigint(raw.nextCiphertextOffset),
        prefixSha256: bytes(raw.prefixSha256, 32),
      }
    case 'data':
      return {
        kind: 'data',
        ...common,
        sequence: u32(raw.sequence),
        offset: bigint(raw.offset),
        data: bytes(raw.data),
      }
    case 'window_end':
      return {
        kind: 'window_end',
        ...common,
        windowIndex: u32(raw.windowIndex),
        firstSequence: u32(raw.firstSequence),
        lastSequence: u32(raw.lastSequence),
        nextCiphertextOffset: bigint(raw.nextCiphertextOffset),
        prefixSha256: bytes(raw.prefixSha256, 32),
        checkpointRevision: u32(raw.checkpointRevision),
      }
    case 'window_ack':
      return {
        kind: 'window_ack',
        ...common,
        windowIndex: u32(raw.windowIndex),
        highestContiguousSequence: u32(raw.highestContiguousSequence),
        nextCiphertextOffset: bigint(raw.nextCiphertextOffset),
        prefixSha256: bytes(raw.prefixSha256, 32),
        checkpointRevision: u32(raw.checkpointRevision),
        missingSequences: numbers(raw.missingSequences).map(u32Value),
      }
    case 'manifest_chunk':
      return {
        kind: 'manifest_chunk',
        ...common,
        totalManifestLength: u16(raw.totalManifestLength),
        chunkOffset: u16(raw.chunkOffset),
        manifestSha256: bytes(raw.manifestSha256, 32),
        chunk: bytes(raw.chunk),
      }
    case 'eof':
      return {
        kind: 'eof',
        ...common,
        finalSequence: u32(raw.finalSequence),
        blockCount: u32(raw.blockCount),
        ciphertextLength: bigint(raw.ciphertextLength),
        ciphertextSha256: bytes(raw.ciphertextSha256, 32),
        manifestSha256: bytes(raw.manifestSha256, 32),
      }
    case 'resume_request':
      return normalizeResumeFrame('resume_request', raw, common)
    case 'resume_accept':
      return normalizeResumeFrame('resume_accept', raw, common)
    case 'resume_reject':
      return {
        kind: 'resume_reject',
        ...common,
        reason: u16(raw.reason),
        checkpointRevision: u32(raw.checkpointRevision),
        nextCiphertextOffset: bigint(raw.nextCiphertextOffset),
        prefixSha256: bytes(raw.prefixSha256, 32),
      }
    case 'confirm':
      return {
        kind: 'confirm',
        ...common,
        uploadSessionUuid: string(raw.uploadSessionUuid),
        recordingUuid: string(raw.recordingUuid),
        recordingGeneration: u32(raw.recordingGeneration),
        ownerRevision: u32(raw.ownerRevision),
        receiptSha256: bytes(raw.receiptSha256, 32),
      }
    case 'abort':
      return { kind: 'abort', ...common, reason: u16(raw.reason) }
    case 'error':
      return {
        kind: 'error',
        ...common,
        result: u16(raw.result),
        failedMessageType: byte(raw.failedMessageType),
        checkpointRevision: u32(raw.checkpointRevision),
      }
    default:
      throw internalBridgeError()
  }
}

function normalizeResumeFrame(
  kind: 'resume_request' | 'resume_accept',
  raw: UnknownRecord,
  common: { flags: number; transportSessionId: bigint },
): CoreEncryptedUploadV2TransferFrame {
  return {
    kind,
    ...common,
    uploadSessionUuid: string(raw.uploadSessionUuid),
    recordingUuid: string(raw.recordingUuid),
    recordingGeneration: u32(raw.recordingGeneration),
    checkpointRevision: u32(raw.checkpointRevision),
    nextCiphertextOffset: bigint(raw.nextCiphertextOffset),
    prefixSha256: bytes(raw.prefixSha256, 32),
    windowPackets: u16(raw.windowPackets),
    dataPayloadBytes: u16(raw.dataPayloadBytes),
  }
}

function normalizeEffects(value: unknown): CoreEffectEnvelope[] {
  try {
    if (!Array.isArray(value)) throw internalBridgeError()
    return value.map((item) => {
      const request = record(item)
      return {
        requestId: bigint(request.request_id),
        operation: normalizeOperation(request.operation),
        cancellationId: bytes(request.cancellation_id, 16),
        effect: normalizeEffect(request.effect),
      }
    })
  } finally {
    scrubBridgeBytes(value)
  }
}

function normalizeEffect(value: unknown): CoreEffect {
  const effect = record(value)
  if ('Notify' in effect) {
    return { kind: 'notify', notification: normalizeNotification(effect.Notify) }
  }

  if ('Ble' in effect) return normalizeBleEffect(effect.Ble)

  if ('Timer' in effect) {
    const timer = record(effect.Timer)
    if ('Schedule' in timer) {
      const schedule = record(timer.Schedule)
      return {
        kind: 'timer_schedule',
        timerId: bigint(schedule.timer_id),
        delayMs: bigint(schedule.delay_ms),
      }
    }
    if ('Cancel' in timer) {
      return {
        kind: 'timer_cancel',
        timerId: bigint(record(timer.Cancel).timer_id),
      }
    }
  }

  if ('Persistence' in effect) return normalizePersistenceEffect(effect.Persistence)

  if ('Network' in effect) {
    const network = record(effect.Network)
    if ('Download' in network) {
      return {
        kind: 'network_download',
        downloadId: bigint(record(network.Download).download_id),
      }
    }
  }

  if ('Progress' in effect) {
    const progress = record(effect.Progress)
    return {
      kind: 'progress',
      completedUnits: bigint(progress.completed_units),
      totalUnits: bigint(progress.total_units),
    }
  }

  if ('HostMaterial' in effect) {
    const host = record(effect.HostMaterial)
    if ('PrepareProvisioning' in host) {
      const prepare = record(host.PrepareProvisioning)
      return {
        kind: 'host_material_prepare_provisioning',
        materialId: string(prepare.material_id),
        serialNumber: string(prepare.device),
        nonce: bytes(prepare.nonce, 16),
        devicePublicKey: bytes(prepare.device_public_key),
      }
    }
  }

  if ('RecordingSink' in effect) return normalizeRecordingSinkEffect(effect.RecordingSink)

  if ('FirmwareBlob' in effect) {
    const firmware = record(effect.FirmwareBlob)
    if ('ReadChunk' in firmware) {
      const chunk = record(firmware.ReadChunk)
      return {
        kind: 'firmware_blob_read_chunk',
        downloadId: bigint(chunk.download_id),
        offset: bigint(chunk.offset),
        maxLength: number(chunk.max_length),
      }
    }
  }

  if ('EncryptedUploadV2' in effect) {
    return normalizeEncryptedUploadV2Effect(effect.EncryptedUploadV2)
  }

  throw internalBridgeError()
}

function normalizeBleEffect(value: unknown): CoreEffect {
  if (value === 'StopScan') return { kind: 'ble_stop_scan' }
  const ble = record(value)
  if ('StartScan' in ble) {
    return {
      kind: 'ble_start_scan',
      allowDuplicates: boolean(record(ble.StartScan).allow_duplicates),
    }
  }
  if ('Connect' in ble) {
    return {
      kind: 'ble_connect',
      peripheralId: string(record(ble.Connect).peripheral_id),
    }
  }
  if ('DiscoverServices' in ble) {
    return {
      kind: 'ble_discover_services',
      peripheralId: string(record(ble.DiscoverServices).peripheral_id),
    }
  }
  if ('Disconnect' in ble) {
    return {
      kind: 'ble_disconnect',
      peripheralId: string(record(ble.Disconnect).peripheral_id),
    }
  }
  if ('Read' in ble) {
    const read = record(ble.Read)
    return {
      kind: 'ble_read',
      serviceUuid: string(read.service_uuid),
      characteristicUuid: string(read.characteristic_uuid),
    }
  }
  if ('Write' in ble) {
    const write = record(ble.Write)
    return {
      kind: 'ble_write',
      serviceUuid: string(write.service_uuid),
      characteristicUuid: string(write.characteristic_uuid),
      payload: bytes(write.payload),
      withResponse: boolean(write.with_response),
    }
  }
  if ('Subscribe' in ble) {
    const subscribe = record(ble.Subscribe)
    return {
      kind: 'ble_subscribe',
      serviceUuid: string(subscribe.service_uuid),
      characteristicUuid: string(subscribe.characteristic_uuid),
    }
  }
  if ('Unsubscribe' in ble) {
    const unsubscribe = record(ble.Unsubscribe)
    return {
      kind: 'ble_unsubscribe',
      serviceUuid: string(unsubscribe.service_uuid),
      characteristicUuid: string(unsubscribe.characteristic_uuid),
    }
  }
  throw internalBridgeError()
}

function normalizePersistenceEffect(value: unknown): CoreEffect {
  if (value === 'LoadCheckpoint') return { kind: 'persistence_load_checkpoint' }
  if (value === 'DeleteCheckpoint') return { kind: 'persistence_delete_checkpoint' }
  const persistence = record(value)
  if ('SaveCheckpoint' in persistence) {
    return {
      kind: 'persistence_save_checkpoint',
      checkpoint: normalizeWorkflowCheckpoint(record(persistence.SaveCheckpoint).checkpoint),
    }
  }
  if ('SaveConnectionIdentity' in persistence) {
    const save = record(persistence.SaveConnectionIdentity)
    return {
      kind: 'persistence_save_connection_identity',
      serialNumber: string(save.device),
      candidate: normalizeCandidate(save.candidate),
    }
  }
  throw internalBridgeError()
}

function normalizeRecordingSinkEffect(value: unknown): CoreEffect {
  const sink = record(value)
  if ('Truncate' in sink) {
    const truncate = record(sink.Truncate)
    return {
      kind: 'recording_sink_truncate',
      sinkId: string(truncate.sink_id),
      completedUnits: bigint(truncate.completed_units),
    }
  }
  if ('Append' in sink) {
    const append = record(sink.Append)
    return {
      kind: 'recording_sink_append',
      sinkId: string(append.sink_id),
      sequence: number(append.sequence),
      payload: bytes(append.payload),
    }
  }
  if ('Finalize' in sink) {
    const finalize = record(sink.Finalize)
    return {
      kind: 'recording_sink_finalize',
      sinkId: string(finalize.sink_id),
      expectedCrc32: optionalNumber(finalize.expected_crc32),
    }
  }
  if ('Discard' in sink) {
    return {
      kind: 'recording_sink_discard',
      sinkId: string(record(sink.Discard).sink_id),
    }
  }
  throw internalBridgeError()
}

function normalizeEncryptedUploadV2Effect(value: unknown): CoreEffect {
  const encrypted = record(value)
  if ('LoadCheckpoint' in encrypted) {
    const load = record(encrypted.LoadCheckpoint)
    return {
      kind: 'encrypted_upload_v2_load_checkpoint',
      serialNumber: string(load.device),
      recordingUuid: bytes(load.recording, 16),
      recordingGeneration: number(load.recording_generation),
      uploadSessionId: bytes(load.upload_session_uuid, 16),
      ownerRevision: number(load.owner_revision),
    }
  }
  if ('DeleteCheckpoint' in encrypted) {
    return {
      kind: 'encrypted_upload_v2_delete_checkpoint',
      uploadSessionId: bytes(record(encrypted.DeleteCheckpoint).upload_session_uuid, 16),
    }
  }
  if ('TruncateSink' in encrypted) {
    const truncate = record(encrypted.TruncateSink)
    return {
      kind: 'encrypted_upload_v2_truncate_sink',
      sinkId: string(truncate.sink_id),
      nextCiphertextOffset: bigint(truncate.next_ciphertext_offset),
    }
  }
  if ('PrepareSession' in encrypted) {
    return {
      kind: 'encrypted_upload_v2_prepare_session',
      materialId: string(record(encrypted.PrepareSession).material_id),
    }
  }
  if ('StartTransfer' in encrypted) {
    const start = record(encrypted.StartTransfer)
    const request = record(start.request)
    const selection = record(request.selection)
    if (selection.profile !== 'EncryptedUploadV2') throw internalBridgeError()
    return {
      kind: 'encrypted_upload_v2_start_transfer',
      serialNumber: string(request.device),
      recordingUuid: bytes(request.recording, 16),
      recordingGeneration: number(request.recording_generation),
      storageFormat: number(request.storage_format),
      uploadSessionId: bytes(request.upload_session_uuid, 16),
      ownerRevision: number(request.owner_revision),
      transportSessionId: bigint(request.transport_session_id),
      materialId: string(request.material_id),
      sinkId: string(request.sink_id),
      policy: normalizeUploadPolicy(selection.policy),
      capabilities: normalizeCapabilities(request.capabilities),
      windowPackets: number(request.window_packets),
      dataPayloadBytes: number(request.data_payload_bytes),
      ciphertextLength: bigint(request.ciphertext_length),
      ciphertextSha256: bytes(request.ciphertext_sha256, 32),
      checkpoint: optionalEncryptedCheckpoint(start.checkpoint),
      authorizationSha256: bytes(start.authorization_sha256, 32),
    }
  }
  if ('RepairWindow' in encrypted) {
    return {
      kind: 'encrypted_upload_v2_repair_window',
      missingSequences: numbers(record(encrypted.RepairWindow).missing_sequences),
    }
  }
  if ('SaveCheckpoint' in encrypted) {
    return {
      kind: 'encrypted_upload_v2_save_checkpoint',
      checkpoint: normalizeEncryptedCheckpoint(record(encrypted.SaveCheckpoint).checkpoint),
    }
  }
  if ('AcknowledgeWindow' in encrypted) {
    return {
      kind: 'encrypted_upload_v2_acknowledge_window',
      checkpoint: normalizeEncryptedCheckpoint(record(encrypted.AcknowledgeWindow).checkpoint),
    }
  }
  if ('StageArtifacts' in encrypted) {
    const stage = record(encrypted.StageArtifacts)
    return {
      kind: 'encrypted_upload_v2_stage_artifacts',
      sinkId: string(stage.sink_id),
      materialId: string(stage.material_id),
      evidence: normalizeEncryptedEvidence(stage.evidence),
    }
  }
  if ('AwaitCompletionReceipt' in encrypted) {
    const awaitReceipt = record(encrypted.AwaitCompletionReceipt)
    return {
      kind: 'encrypted_upload_v2_await_completion_receipt',
      materialId: string(awaitReceipt.material_id),
      evidence: normalizeEncryptedEvidence(awaitReceipt.evidence),
    }
  }
  if ('ConfirmWithReceipt' in encrypted) {
    const confirm = record(encrypted.ConfirmWithReceipt)
    return {
      kind: 'encrypted_upload_v2_confirm_with_receipt',
      materialId: string(confirm.material_id),
      receiptSha256: bytes(confirm.receipt_sha256, 32),
    }
  }
  if ('AbortV2' in encrypted) {
    return {
      kind: 'encrypted_upload_v2_abort',
      materialId: string(record(encrypted.AbortV2).material_id),
    }
  }
  throw internalBridgeError()
}

function normalizeNotification(value: unknown): CoreNotification {
  const notification = record(value)
  if ('Started' in notification) {
    return {
      kind: 'started',
      operation: normalizeOperation(record(notification.Started).operation),
    }
  }
  if ('ConnectionEstablished' in notification) {
    const established = record(notification.ConnectionEstablished)
    return {
      kind: 'connection_established',
      serialNumber: string(established.device),
      candidate: normalizeCandidate(established.candidate),
      mode: enumValue(established.mode, { Manual: 'manual', Reconnect: 'reconnect' }),
    }
  }
  if ('Progress' in notification) {
    const progress = record(notification.Progress)
    return {
      kind: 'progress',
      operation: normalizeOperation(progress.operation),
      completedUnits: bigint(progress.completed_units),
      totalUnits: bigint(progress.total_units),
    }
  }
  if ('Retrying' in notification) {
    const retrying = record(notification.Retrying)
    return {
      kind: 'retrying',
      operation: normalizeOperation(retrying.operation),
      attempt: number(retrying.attempt),
    }
  }
  if ('FirmwareProgress' in notification) {
    const progress = record(record(notification.FirmwareProgress).progress)
    return {
      kind: 'firmware_progress',
      phase: enumValue(progress.phase, {
        Downloading: 'downloading',
        AwaitingDevice: 'awaiting_device',
        Transferring: 'transferring',
        Verifying: 'verifying',
        Rebooting: 'rebooting',
        Reconnecting: 'reconnecting',
        Complete: 'complete',
      }),
      completedBytes: bigint(progress.completed_bytes),
      totalBytes: bigint(progress.total_bytes),
    }
  }
  if ('DeviceLog' in notification) {
    const event = record(record(notification.DeviceLog).event)
    return {
      kind: 'device_log',
      message: string(event.message),
      isBacklog: boolean(event.is_backlog),
    }
  }
  if ('RecordingTransferCompleted' in notification) {
    const completed = record(notification.RecordingTransferCompleted)
    return {
      kind: 'recording_transfer_completed',
      encrypted: boolean(completed.encrypted),
      sha256: optionalBytes(completed.sha256, 32),
    }
  }
  if ('EncryptedUploadV2Staged' in notification) {
    const staged = record(notification.EncryptedUploadV2Staged)
    return {
      kind: 'encrypted_upload_v2_staged',
      uploadSessionId: bytes(staged.upload_session_uuid, 16),
      ownerRevision: number(staged.owner_revision),
      ciphertextLength: bigint(staged.ciphertext_length),
      ciphertextSha256: bytes(staged.ciphertext_sha256, 32),
      manifestLength: number(staged.manifest_length),
      manifestSha256: bytes(staged.manifest_sha256, 32),
    }
  }
  if ('Completed' in notification) {
    return {
      kind: 'completed',
      operation: normalizeOperation(record(notification.Completed).operation),
    }
  }
  if ('Cancelled' in notification) {
    return {
      kind: 'cancelled',
      operation: normalizeOperation(record(notification.Cancelled).operation),
    }
  }
  if ('Failed' in notification) {
    return {
      kind: 'failed',
      error: record(notification.Failed).error,
    }
  }
  throw internalBridgeError()
}

function rawHostEvent(event: CoreHostEvent): UnknownRecord {
  const request_id = event.requestId
  switch (event.kind) {
    case 'ble_scan_result':
      return { request_id, kind: { Ble: { ScanResult: { candidate: rawCandidate(event.candidate) } } } }
    case 'ble_scan_stopped':
      return { request_id, kind: { Ble: 'ScanStopped' } }
    case 'ble_connected':
      return { request_id, kind: { Ble: { Connected: { peripheral_id: event.peripheralId } } } }
    case 'ble_services_discovered':
      return { request_id, kind: { Ble: { ServicesDiscovered: { peripheral_id: event.peripheralId } } } }
    case 'ble_subscribed':
      return { request_id, kind: { Ble: { Subscribed: { characteristic_uuid: event.characteristicUuid } } } }
    case 'ble_disconnected':
      return {
        request_id,
        kind: { Ble: { Disconnected: {
          peripheral_id: event.peripheralId,
          reason_code: event.reasonCode ?? undefined,
        } } },
      }
    case 'ble_read_completed':
      return { request_id, kind: { Ble: { ReadCompleted: { value: rawBytes(event.value) } } } }
    case 'ble_write_completed':
      return { request_id, kind: { Ble: 'WriteCompleted' } }
    case 'ble_notification':
      return { request_id, kind: { Ble: { Notification: {
        characteristic_uuid: event.characteristicUuid,
        value: rawBytes(event.value),
      } } } }
    case 'ble_failed':
      return { request_id, kind: { Ble: { Failed: { platform_code: event.platformCode ?? undefined } } } }
    case 'timer_fired':
      return { request_id, kind: { TimerFired: { timer_id: event.timerId } } }
    case 'checkpoint_loaded':
      return { request_id, kind: { CheckpointLoaded: {
        checkpoint: event.checkpoint ? rawWorkflowCheckpoint(event.checkpoint) : undefined,
      } } }
    case 'checkpoint_saved':
      return { request_id, kind: 'CheckpointSaved' }
    case 'connection_identity_saved':
      return { request_id, kind: 'ConnectionIdentitySaved' }
    case 'persistence_failed':
      return { request_id, kind: { PersistenceFailed: {
        platform_code: event.platformCode ?? undefined,
      } } }
    case 'provisioning_material_prepared':
      return { request_id, kind: { ProvisioningMaterialPrepared: { material: {
        api_endpoint: rawBytes(event.apiEndpoint),
        device_token: rawBytes(event.deviceToken),
        credential_envelope: event.credentialEnvelope === undefined ? null : rawBytes(event.credentialEnvelope),
        mtu: event.mtu,
      } } } }
    case 'host_material_failed':
      return { request_id, kind: { HostMaterialFailed: {
        platform_code: event.platformCode ?? undefined,
      } } }
    case 'recording_sink_truncated':
      return { request_id, kind: 'RecordingSinkTruncated' }
    case 'recording_sink_append_completed':
      return { request_id, kind: { RecordingSinkAppendCompleted: {
        durable_units: event.durableUnits,
      } } }
    case 'recording_sink_finalized':
      return { request_id, kind: { RecordingSinkFinalized: {
        durable_units: event.durableUnits,
      } } }
    case 'recording_sink_integrity_failed':
      return { request_id, kind: 'RecordingSinkIntegrityFailed' }
    case 'recording_sink_failed':
      return { request_id, kind: { RecordingSinkFailed: {
        platform_code: event.platformCode ?? undefined,
      } } }
    case 'firmware_chunk_read':
      return { request_id, kind: { FirmwareChunkRead: {
        download_id: event.downloadId,
        offset: event.offset,
        bytes: rawBytes(event.bytes),
      } } }
    case 'firmware_blob_failed':
      return { request_id, kind: { FirmwareBlobFailed: {
        platform_code: event.platformCode ?? undefined,
      } } }
    case 'network_download_progress':
      return { request_id, kind: { Network: { DownloadProgress: {
        download_id: event.downloadId,
        completed_bytes: event.completedBytes,
        total_bytes: event.totalBytes ?? undefined,
      } } } }
    case 'network_download_completed':
      return { request_id, kind: { Network: { DownloadCompleted: {
        download_id: event.downloadId,
        crc32: event.crc32,
      } } } }
    case 'network_failed':
      return { request_id, kind: { Network: { Failed: {
        transfer_id: event.transferId,
        status_code: event.statusCode ?? undefined,
      } } } }
    case 'encrypted_upload_v2_checkpoint_loaded':
      return { request_id, kind: { EncryptedUploadV2: {
        CheckpointLoaded: event.checkpoint ? rawEncryptedCheckpoint(event.checkpoint) : null,
      } } }
    case 'encrypted_upload_v2_sink_truncated':
      return { request_id, kind: { EncryptedUploadV2: 'SinkTruncated' } }
    case 'encrypted_upload_v2_session_prepared':
      return { request_id, kind: { EncryptedUploadV2: { SessionPrepared: {
        authorization_sha256: rawBytes(event.authorizationSha256),
      } } } }
    case 'encrypted_upload_v2_transfer_started':
      return { request_id, kind: { EncryptedUploadV2: 'TransferStarted' } }
    case 'encrypted_upload_v2_resume_rejected':
      return { request_id, kind: { EncryptedUploadV2: 'ResumeRejected' } }
    case 'encrypted_upload_v2_window_staged':
      return { request_id, kind: { EncryptedUploadV2: { WindowStaged: {
        checkpoint: rawEncryptedCheckpoint(event.checkpoint),
        missing_sequences: [...event.missingSequences],
      } } } }
    case 'encrypted_upload_v2_checkpoint_saved':
      return { request_id, kind: { EncryptedUploadV2: 'CheckpointSaved' } }
    case 'encrypted_upload_v2_window_acknowledged':
      return { request_id, kind: { EncryptedUploadV2: { WindowAcknowledged: {
        checkpoint: rawEncryptedCheckpoint(event.checkpoint),
      } } } }
    case 'encrypted_upload_v2_transfer_completed':
      return { request_id, kind: { EncryptedUploadV2: {
        TransferCompleted: rawEncryptedEvidence(event.evidence),
      } } }
    case 'encrypted_upload_v2_artifacts_staged':
      return { request_id, kind: { EncryptedUploadV2: 'ArtifactsStaged' } }
    case 'encrypted_upload_v2_completion_receipt_accepted':
      return { request_id, kind: { EncryptedUploadV2: { CompletionReceiptAccepted: {
        receipt_sha256: rawBytes(event.receiptSha256),
      } } } }
    case 'encrypted_upload_v2_recording_confirmed':
      return { request_id, kind: { EncryptedUploadV2: 'RecordingConfirmed' } }
    case 'encrypted_upload_v2_mixed_profile':
      return { request_id, kind: { EncryptedUploadV2: 'MixedProfile' } }
    case 'encrypted_upload_v2_failed':
      return { request_id, kind: { EncryptedUploadV2: { Failed: { error: event.error } } } }
    default:
      throw internalBridgeError()
  }
}

function normalizeStatus(value: unknown): CoreWorkflowStatus {
  if (value === 'Idle') return { kind: 'idle' }
  const status = record(value)
  if ('Running' in status) {
    const running = record(status.Running)
    return {
      kind: 'running',
      operation: normalizeOperation(running.operation),
      cancellationId: bytes(running.cancellation_id, 16),
    }
  }
  if ('Completed' in status) {
    return {
      kind: 'completed',
      operation: normalizeOperation(record(status.Completed).operation),
    }
  }
  if ('Cancelled' in status) {
    return {
      kind: 'cancelled',
      operation: normalizeOperation(record(status.Cancelled).operation),
    }
  }
  if ('Failed' in status) return { kind: 'failed', error: record(status.Failed).error }
  throw internalBridgeError()
}

function normalizeCandidate(value: unknown): CoreDeviceCandidate {
  const candidate = record(value)
  return {
    peripheralId: string(candidate.peripheral_id),
    name: optionalString(candidate.name),
    advertisedAddress: optionalString(candidate.advertised_address),
    rssi: number(candidate.rssi),
  }
}

function rawCandidate(candidate: CoreDeviceCandidate): UnknownRecord {
  return {
    peripheral_id: candidate.peripheralId,
    name: candidate.name ?? undefined,
    advertised_address: candidate.advertisedAddress ?? undefined,
    rssi: candidate.rssi,
  }
}

function normalizeWorkflowCheckpoint(value: unknown): CoreWorkflowCheckpoint {
  const checkpoint = record(value)
  return {
    workflow: normalizeWorkflowKind(checkpoint.workflow),
    operation: normalizeOperation(checkpoint.operation),
    serialNumber: string(checkpoint.device),
    recordingUuid: optionalBytes(checkpoint.recording, 16),
    phase: normalizeCheckpointPhase(checkpoint.phase),
    completedUnits: bigint(checkpoint.completed_units),
    retryCount: number(checkpoint.retry_count),
    lastSequence: optionalNumber(checkpoint.last_sequence),
    firmwareVersion: optionalString(checkpoint.firmware_version),
  }
}

function rawWorkflowCheckpoint(checkpoint: CoreWorkflowCheckpoint): UnknownRecord {
  return {
    workflow: rawWorkflowKind(checkpoint.workflow),
    operation: rawOperation(checkpoint.operation),
    device: checkpoint.serialNumber,
    recording: checkpoint.recordingUuid ? rawBytes(checkpoint.recordingUuid) : undefined,
    phase: rawCheckpointPhase(checkpoint.phase),
    completed_units: checkpoint.completedUnits,
    retry_count: checkpoint.retryCount,
    last_sequence: checkpoint.lastSequence ?? undefined,
    firmware_version: checkpoint.firmwareVersion ?? undefined,
  }
}

function normalizeEncryptedCheckpoint(value: unknown): CoreEncryptedUploadV2Checkpoint {
  const checkpoint = record(value)
  return {
    serialNumber: string(checkpoint.device),
    recordingUuid: bytes(checkpoint.recording, 16),
    recordingGeneration: number(checkpoint.recording_generation),
    uploadSessionId: bytes(checkpoint.upload_session_uuid, 16),
    ownerRevision: number(checkpoint.owner_revision),
    transportSessionId: bigint(checkpoint.transport_session_id),
    checkpointRevision: number(checkpoint.checkpoint_revision),
    nextCiphertextOffset: bigint(checkpoint.next_ciphertext_offset),
    prefixSha256: bytes(checkpoint.prefix_sha256, 32),
    windowPackets: number(checkpoint.window_packets),
    dataPayloadBytes: number(checkpoint.data_payload_bytes),
  }
}

function optionalEncryptedCheckpoint(value: unknown): CoreEncryptedUploadV2Checkpoint | null {
  return value === undefined || value === null ? null : normalizeEncryptedCheckpoint(value)
}

function rawEncryptedCheckpoint(checkpoint: CoreEncryptedUploadV2Checkpoint): UnknownRecord {
  return {
    device: checkpoint.serialNumber,
    recording: rawBytes(checkpoint.recordingUuid),
    recording_generation: checkpoint.recordingGeneration,
    upload_session_uuid: rawBytes(checkpoint.uploadSessionId),
    owner_revision: checkpoint.ownerRevision,
    transport_session_id: checkpoint.transportSessionId,
    checkpoint_revision: checkpoint.checkpointRevision,
    next_ciphertext_offset: checkpoint.nextCiphertextOffset,
    prefix_sha256: rawBytes(checkpoint.prefixSha256),
    window_packets: checkpoint.windowPackets,
    data_payload_bytes: checkpoint.dataPayloadBytes,
  }
}

function normalizeEncryptedEvidence(value: unknown): CoreEncryptedUploadV2Evidence {
  const evidence = record(value)
  return {
    ciphertextLength: bigint(evidence.ciphertext_length),
    ciphertextSha256: bytes(evidence.ciphertext_sha256, 32),
    manifestLength: number(evidence.manifest_length),
    manifestSha256: bytes(evidence.manifest_sha256, 32),
    blockCount: number(evidence.block_count),
  }
}

function rawEncryptedEvidence(evidence: CoreEncryptedUploadV2Evidence): UnknownRecord {
  return {
    ciphertext_length: evidence.ciphertextLength,
    ciphertext_sha256: rawBytes(evidence.ciphertextSha256),
    manifest_length: evidence.manifestLength,
    manifest_sha256: rawBytes(evidence.manifestSha256),
    block_count: evidence.blockCount,
  }
}

function normalizeOperation(value: unknown): CoreOperation {
  return enumValue(value, {
    Validate: 'validate',
    Decode: 'decode',
    Encode: 'encode',
    Discover: 'discover',
    Connect: 'connect',
    Reconnect: 'reconnect',
    Provision: 'provision',
    TransferRecording: 'transfer_recording',
    Upload: 'upload',
    UpdateFirmware: 'update_firmware',
    ReadDeviceLogs: 'read_device_logs',
    FactoryReset: 'factory_reset',
    Unknown: 'unknown',
  })
}

function rawOperation(operation: CoreOperation): string {
  return reverseEnumValue(operation, {
    Validate: 'validate',
    Decode: 'decode',
    Encode: 'encode',
    Discover: 'discover',
    Connect: 'connect',
    Reconnect: 'reconnect',
    Provision: 'provision',
    TransferRecording: 'transfer_recording',
    Upload: 'upload',
    UpdateFirmware: 'update_firmware',
    ReadDeviceLogs: 'read_device_logs',
    FactoryReset: 'factory_reset',
    Unknown: 'unknown',
  })
}

function normalizeWorkflowKind(value: unknown): CoreWorkflowKind {
  return enumValue(value, {
    Discovery: 'discovery',
    Connection: 'connection',
    Provisioning: 'provisioning',
    RecordingTransfer: 'recording_transfer',
    RecordingUpload: 'recording_upload',
    FirmwareUpdate: 'firmware_update',
    DeviceLogs: 'device_logs',
    FactoryReset: 'factory_reset',
  })
}

function rawWorkflowKind(value: CoreWorkflowKind): string {
  return reverseEnumValue(value, {
    Discovery: 'discovery',
    Connection: 'connection',
    Provisioning: 'provisioning',
    RecordingTransfer: 'recording_transfer',
    RecordingUpload: 'recording_upload',
    FirmwareUpdate: 'firmware_update',
    DeviceLogs: 'device_logs',
    FactoryReset: 'factory_reset',
  })
}

function normalizeCheckpointPhase(value: unknown): CoreCheckpointPhase {
  return enumValue(value, {
    Pending: 'pending',
    Connecting: 'connecting',
    Transferring: 'transferring',
    Uploading: 'uploading',
    Verifying: 'verifying',
    Reconnecting: 'reconnecting',
    AwaitingReceipt: 'awaiting_receipt',
  })
}

function rawCheckpointPhase(value: CoreCheckpointPhase): string {
  return reverseEnumValue(value, {
    Pending: 'pending',
    Connecting: 'connecting',
    Transferring: 'transferring',
    Uploading: 'uploading',
    Verifying: 'verifying',
    Reconnecting: 'reconnecting',
    AwaitingReceipt: 'awaiting_receipt',
  })
}

function normalizeUploadPolicy(value: unknown): CoreEncryptedUploadV2Input['policy'] {
  return enumValue(value, {
    LegacyAllowed: 'legacy_allowed',
    V2Preferred: 'v2_preferred',
    V2Required: 'v2_required',
  })
}

function normalizeDeviceStatus(value: unknown): DeviceStatus {
  const status = record(value)
  const flags = record(status.flags)
  return {
    batteryPercent: number(status.battery_percent),
    batteryMillivolts: optionalNumber(status.battery_mv),
    storageTotalMb: number(status.storage_total_mb),
    storageUsedMb: number(status.storage_used_mb),
    ...normalizeDeviceState(status.state),
    pendingRecordings: number(status.pending_recordings),
    lastTimeSyncTimestamp: number(status.last_time_sync_timestamp),
    flags: {
      charging: boolean(flags.charging),
      lowBattery: boolean(flags.low_battery),
      storageFull: boolean(flags.storage_full),
      wifiConnected: boolean(flags.wifi_connected),
      lteConnected: boolean(flags.lte_connected),
      syncActive: boolean(flags.sync_active),
      wifiNoInternet: boolean(flags.wifi_no_internet),
    },
    lteStatusRaw: number(status.lte_status_raw),
    lteSignalQuality: optionalNumber(status.lte_signal_quality),
    wifiStatusRaw: optionalNumber(status.wifi_status_raw),
    modemInfo: normalizeModemInfo(status.modem_info),
  }
}

function normalizeDeviceState(value: unknown): { state: DeviceState; stateRaw?: number } {
  if (typeof value === 'string') {
    const known: Record<string, DeviceState> = {
      Idle: 'idle',
      Recording: 'recording',
      Paused: 'paused',
      Ota: 'ota',
      Syncing: 'syncing',
      Uploading: 'uploading',
      Charging: 'charging',
      LowBattery: 'low_battery',
      StorageFull: 'storage_full',
      Error: 'error',
    }
    return { state: known[value] ?? 'unknown' }
  }
  return { state: 'unknown', stateRaw: number(record(value).Unknown) }
}

function normalizeModemInfo(value: unknown): ModemInfo | null {
  if (value === undefined || value === null) return null
  const modem = record(value)
  return {
    imei: optionalString(modem.imei),
    iccid: optionalString(modem.iccid),
    operator: optionalString(modem.operator),
    rat: optionalString(modem.rat),
    band: optionalString(modem.band),
    apn: optionalString(modem.apn),
    simStatus: optionalString(modem.sim_status),
    csq: optionalNumber(modem.csq),
    ipAddress: optionalString(modem.ip_address),
    voltageMillivolts: optionalNumber(modem.voltage_mv),
    firmware: optionalString(modem.firmware),
    roaming: optionalBoolean(modem.roaming),
  }
}

function normalizeCapabilities(value: unknown): EncryptedUploadV2Capabilities {
  const capabilities = record(value)
  return {
    flags: number(capabilities.flags),
    maximumSignedBlobBytes: number(capabilities.maximum_signed_blob_bytes),
    maximumManifestBytes: number(capabilities.maximum_manifest_bytes),
    maximumDataPayloadBytes: number(capabilities.maximum_data_payload_bytes),
    maximumWindowPackets: number(capabilities.maximum_window_packets),
    durableCheckpointIntervalBlocks: number(capabilities.durable_checkpoint_interval_blocks),
    maximumMissingSequences: number(capabilities.maximum_missing_sequences),
  }
}

function record(value: unknown): UnknownRecord {
  if (typeof value !== 'object' || value === null || Array.isArray(value)) {
    throw internalBridgeError()
  }
  return value as UnknownRecord
}

function string(value: unknown): string {
  if (typeof value !== 'string') throw internalBridgeError()
  return value
}

function stringUnion<const Values extends readonly string[]>(
  value: unknown,
  values: Values,
): Values[number] {
  const result = string(value)
  if (!values.includes(result)) throw internalBridgeError()
  return result as Values[number]
}

function optionalString(value: unknown): string | null {
  return value === undefined || value === null ? null : string(value)
}

function number(value: unknown): number {
  if (typeof value !== 'number' || !Number.isSafeInteger(value)) throw internalBridgeError()
  return value
}

function optionalNumber(value: unknown): number | null {
  return value === undefined || value === null ? null : number(value)
}

function boolean(value: unknown): boolean {
  if (typeof value !== 'boolean') throw internalBridgeError()
  return value
}

function optionalBoolean(value: unknown): boolean | null {
  return value === undefined || value === null ? null : boolean(value)
}

function bigint(value: unknown): bigint {
  if (typeof value !== 'bigint') throw internalBridgeError()
  return value
}

function bytes(value: unknown, expectedLength?: number): Uint8Array {
  const result = value instanceof Uint8Array
    ? new Uint8Array(value)
    : Array.isArray(value)
      ? Uint8Array.from(value.map(byte))
      : null
  if (!result || (expectedLength !== undefined && result.length !== expectedLength)) {
    throw internalBridgeError()
  }
  return result
}

function optionalBytes(value: unknown, expectedLength?: number): Uint8Array | null {
  return value === undefined || value === null ? null : bytes(value, expectedLength)
}

function byte(value: unknown): number {
  const result = number(value)
  if (result < 0 || result > 255) throw internalBridgeError()
  return result
}

function u16(value: unknown): number {
  const result = number(value)
  if (result < 0 || result > 0xffff) throw internalBridgeError()
  return result
}

function u32(value: unknown): number {
  return u32Value(number(value))
}

function u32Value(value: number): number {
  if (value < 0 || value > 0xffff_ffff) throw internalBridgeError()
  return value
}

function numbers(value: unknown): number[] {
  if (!Array.isArray(value)) throw internalBridgeError()
  return value.map(number)
}

function rawBytes(value: Uint8Array): number[] {
  return [...value]
}

function scrubBridgeBytes(value: unknown, seen: Set<object> = new Set()): void {
  if (value instanceof Uint8Array) {
    value.fill(0)
    return
  }
  if (Array.isArray(value)) {
    if (value.every((item) => typeof item === 'number')) {
      value.fill(0)
      return
    }
    for (const item of value) scrubBridgeBytes(item, seen)
    return
  }
  if (typeof value !== 'object' || value === null || seen.has(value)) return
  seen.add(value)
  for (const item of Object.values(value)) scrubBridgeBytes(item, seen)
}

function enumValue<T extends string>(value: unknown, values: Record<string, T>): T {
  const key = string(value)
  const result = values[key]
  if (!result) throw internalBridgeError()
  return result
}

function reverseEnumValue<T extends string>(value: T, values: Record<string, T>): string {
  const entry = Object.entries(values).find(([, normalized]) => normalized === value)
  if (!entry) throw internalBridgeError()
  return entry[0]
}

function internalBridgeError(): BotaSDKError {
  return new BotaSDKError('internal_error', 'unknown')
}
