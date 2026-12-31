import type {
  CoreBridge,
  CoreDeviceRecording,
  CoreHostEvent,
  CoreIntegrityHasher,
} from './core.ts'
import type { DeviceManager } from './deviceManager.ts'
import {
  BotaSDKError,
  normalizeCoreError,
  type BotaOperation,
} from './errors.ts'
import {
  BOTA_UPLOAD_EXTENSIONS_SERVICE, RECORDING_ACCESS_CHALLENGE,
  BOTA_AUTH_SERVICE,
  AUTH_NONCE_CHARACTERISTIC,
  UPLOAD_CONTEXT_V2_CHARACTERISTIC,
  BOTA_STORAGE_SERVICE,
  DEVICE_INFORMATION_SERVICE,
  readUploadCapability,
  RECORDING_LIST_CHARACTERISTIC,
  SERIAL_NUMBER_CHARACTERISTIC,
  TRANSFER_CONTROL_CHARACTERISTIC,
} from './gatt.ts'
import {
  EncryptedUploadV2Host,
  EncryptedUploadV2SignedBlobWriter,
  EncryptedUploadV2TransferControl,
  parsePersistedEncryptedUploadV2State,
  type PersistedEncryptedUploadV2State,
} from './encryptedUploadV2Host.ts'
import type {
  DeviceRecording,
  RecordingJournalSummary,
  RecordingSyncOptions,
  RecordingSyncProgress,
  RecordingSyncResult,
} from './models.ts'
import type {
  EncryptedUploadV2CheckpointSummary,
  EncryptedUploadV2Material,
  EncryptedUploadV2ProviderContext,
  LegacyUploadContext,
  RecordingUploadProvider,
  UploadRequestTemplate,
} from './providers.ts'
import { awaitProviderCall } from './providerCancellation.ts'
import { exchangeUploadContext } from './uploadContext.ts'
import {
  BrowserStorageError,
  type BrowserBlobHandle,
  type BrowserSdkStorage,
  type RecordingJournal,
  type RecordingJournalPhase,
} from './storage.ts'
import {
  BrowserTransportError,
  type BrowserBluetoothTransport,
  type BrowserDeviceHandle,
  type BrowserSubscription,
} from './transport.ts'
import {
  BrowserWorkflowRuntime,
  createBrowserPersistenceHost,
  type PreparedWorkflowRunner,
  type WorkflowEffectHost,
} from './workflowRuntime.ts'

type Fetcher = (
  input: RequestInfo | URL,
  init?: RequestInit,
) => Promise<Response>

interface Deferred<T> {
  promise: Promise<T>
  resolve(value: T): void
}

interface ActiveRecordingOperation {
  controller: AbortController
  settled: Deferred<void>
  removeExternalAbort: () => void
}

interface ConnectedRecordingDevice {
  device: BrowserDeviceHandle
  serialNumber: string
}

interface RecordingSinkState {
  hasher: CoreIntegrityHasher
  finalized: boolean
}

const OPFS_STREAM_CHUNK_SIZE = 64 * 1024

export type RecordingRecovery =
  | { action: 'upload' | 'waiting' }
  | { action: 'confirm' | 'markers'; envelope: Uint8Array
      acknowledge(signature: Uint8Array, markers: Uint8Array[], signal: AbortSignal): Promise<boolean> }

export interface RecordingAccessGrant {
  envelope: Uint8Array
  isCurrent(): boolean
  acknowledge(signature: Uint8Array, signal: AbortSignal): Promise<boolean>
}

export type RecordingAccessProvider = (
  serialNumber: string, nonce: Uint8Array, signal: AbortSignal,
) => Promise<RecordingAccessGrant>

export class RecordingManager {
  private readonly protectedSerials = new Set<string>()
  private accessScope: { provider?: RecordingAccessProvider } = {}

  setRecordingAccessProvider(provider?: RecordingAccessProvider): void {
    this.accessScope = provider ? { provider } : {}
  }

  async recoverRecording(
    resolve: (serial: string, grant: RecordingAccessGrant, signal: AbortSignal) => Promise<RecordingRecovery>,
    signal?: AbortSignal,
  ): Promise<'upload' | 'waiting' | 'confirmed'> {
    return this.withVerifiedConnection('transfer_recording', async (_, active, __, access) => {
      if (!access) return 'upload'
      return access.recover(resolve, active)
    }, signal)
  }

  private async authorizeAccess(
    { device, serialNumber }: ConnectedRecordingDevice, signal: AbortSignal,
  ) {
    const operation = 'transfer_recording'
    const scope = this.accessScope
    const start = performance.now()
    const check = (grant?: RecordingAccessGrant) => {
      throwIfAborted(signal, operation)
      const current = this.requireConnectedDevice()
      if (scope !== this.accessScope || current.device !== device || current.serialNumber !== serialNumber
        || performance.now() - start >= 45000 || this.destroyed || (grant && !grant.isCurrent())) {
        throw new BotaSDKError('identity_mismatch', operation)
      }
    }
    const read = () => awaitWithSignal(
      this.transport.read(device, BOTA_UPLOAD_EXTENSIONS_SERVICE, RECORDING_ACCESS_CHALLENGE), signal, operation,
    )
    let challenge: Uint8Array
    try { challenge = await read() }
    catch (error) {
      check()
      if (!this.protectedSerials.has(serialNumber) && error instanceof BrowserTransportError
        && error.code === 'characteristic_not_found') return
      throw error
    }
    this.protectedSerials.add(serialNumber)
    check()
    const field = this.core.recordingAccessField
    if (!field || !scope.provider) throw new BotaSDKError('unsupported_capability', operation)
    const grant = await awaitProviderCall(scope.provider(serialNumber, field(0, challenge), signal), signal, operation)
    check(grant)
    const send = async (bytes: Uint8Array) => {
      check(grant)
      const document = field(1, bytes)
      const writer = new EncryptedUploadV2SignedBlobWriter(this.core, this.transport, device,
        () => this.runtime.poisonBleOwnership(device.id))
      try {
        const id = crypto.getRandomValues(new Uint32Array(1))[0] || 1
        await writer.send('recording_access', id, document, document.length, signal)
      } finally { await writer.cancel() }
      check(grant)
    }
    await send(grant.envelope)
    const signature = field(2, await read())
    check(grant)
    if (!await awaitProviderCall(grant.acknowledge(signature, signal), signal, operation)) {
      throw new BotaSDKError('identity_mismatch', operation)
    }
    check(grant)
    return {
      recover: async (resolve: Parameters<RecordingManager['recoverRecording']>[0], active: AbortSignal) => {
        const decision = await awaitProviderCall(resolve(serialNumber, grant, active), active, operation)
        check(grant)
        if (decision.action !== 'confirm' && decision.action !== 'markers') return decision.action
        await send(decision.envelope)
        const ack = field(2, await read())
        check(grant)
        const chunks: Uint8Array[] = []
        if (decision.action === 'markers') {
          for (let i = 0; i <= 4096; i++) {
            const chunk = field(3 + i, await read())
            check(grant)
            if (!chunk.length) break
            if (i === 4096) throw new BotaSDKError('identity_mismatch', operation)
            chunks.push(chunk)
          }
          if (!chunks.length) throw new BotaSDKError('identity_mismatch', operation)
        }
        if (!await awaitProviderCall(decision.acknowledge(ack, chunks, active), active, operation)) {
          throw new BotaSDKError('identity_mismatch', operation)
        }
        check(grant)
        return decision.action === 'markers' ? 'waiting' as const : 'confirmed' as const
      },
    }
  }

  private readonly core: CoreBridge
  private readonly transport: BrowserBluetoothTransport
  private readonly runtime: BrowserWorkflowRuntime
  private readonly devices: DeviceManager
  private readonly storage: BrowserSdkStorage | null
  private readonly uploadProvider: RecordingUploadProvider | null
  private readonly fetcher: Fetcher
  private readonly now: () => number
  private readonly activeOperations = new Map<string, ActiveRecordingOperation>()
  private destroyed = false
  private destroyPromise: Promise<void> | null = null

  constructor(
    core: CoreBridge,
    transport: BrowserBluetoothTransport,
    runtime: BrowserWorkflowRuntime,
    devices: DeviceManager,
    storage: BrowserSdkStorage | null,
    uploadProvider: RecordingUploadProvider | null,
    fetcher: Fetcher = globalThis.fetch.bind(globalThis),
    now: () => number = Date.now,
  ) {
    this.core = core
    this.transport = transport
    this.runtime = runtime
    this.devices = devices
    this.storage = storage
    this.uploadProvider = uploadProvider
    this.fetcher = fetcher
    this.now = now
  }

  async list(): Promise<DeviceRecording[]> {
    return await this.listWithSignal()
  }

  private async listWithSignal(
    externalSignal?: AbortSignal,
  ): Promise<DeviceRecording[]> {
    this.ensureAvailable('transfer_recording')
    return await this.withVerifiedConnection(
      'transfer_recording',
      async (connection, signal) => {
        const { device } = connection
        const capability = await this.readOptionalV2Capability(device, signal)
        if (
          capability
          && this.core.supportsEncryptedUploadV2Batch(capability)
        ) {
          await this.refreshUploadContext(connection, capability, signal)
          const control = new EncryptedUploadV2TransferControl(
            this.core,
            this.transport,
            device,
            () => this.runtime.poisonBleOwnership(device.id),
          )
          const listed = await control.list(randomTransportSessionId(), signal)
          return listed.entries.map(encryptedDeviceRecording)
        }
        let subscription: BrowserSubscription | null = null
        const notification = deferred<Uint8Array>()
        let received = false
        try {
          subscription = await this.transport.subscribe(
            device,
            BOTA_STORAGE_SERVICE,
            RECORDING_LIST_CHARACTERISTIC,
            ({ characteristicUuid, value }) => {
              if (
                received
                || characteristicUuid.toLowerCase()
                  !== RECORDING_LIST_CHARACTERISTIC
              ) {
                return
              }
              received = true
              notification.resolve(value.slice())
            },
          )
          throwIfAborted(signal, 'transfer_recording')
          await awaitWithSignal(
            this.transport.write(
              device,
              BOTA_STORAGE_SERVICE,
              TRANSFER_CONTROL_CHARACTERISTIC,
              this.core.encodeRecordingListCommand(),
              true,
            ),
            signal,
            'transfer_recording',
          )
          const bytes = await awaitWithSignal(
            notification.promise,
            signal,
            'transfer_recording',
          )
          try {
            return this.core.decodeRecordingList(bytes).map(deviceRecording)
          } catch {
            throw new BotaSDKError('protocol_error', 'transfer_recording')
          }
        } finally {
          await subscription?.remove()
        }
      },
      externalSignal,
    )
  }

  async sync(
    recording: DeviceRecording,
    options: RecordingSyncOptions,
  ): Promise<RecordingSyncResult> {
    this.ensureAvailable('transfer_recording')
    if (options.profile === 'encrypted_upload_v2') {
      validateEncryptedUploadV2Recording(recording)
      const operationId = options.operationId ?? createOperationId()
      validateOperationId(operationId)
      throwIfAborted(options.signal, 'transfer_recording')
      return await this.runManagedOperation(
        operationId,
        options.signal,
        async (signal) => await this.withVerifiedConnection(
          'transfer_recording',
          (connection, ownedSignal, runWorkflow) => this.startEncryptedUploadV2(
            operationId, recording, ownedSignal, options.onProgress, connection, runWorkflow,
          ),
          signal,
        ),
      )
    }
    if (options.profile !== 'legacy') {
      throw new BotaSDKError('invalid_input', 'transfer_recording')
    }
    validateRecording(recording)
    const storage = this.requireStorage()
    this.requireUploadProvider()
    throwIfAborted(options.signal, 'transfer_recording')
    const operationId = options.operationId ?? createOperationId()
    validateOperationId(operationId)
    return await this.runManagedOperation(
      operationId,
      options.signal,
      async (signal) => {
        const existing = await storage.loadRecordingJournal(operationId)
        throwIfAborted(signal, 'transfer_recording')
        if (existing) {
          throw new BotaSDKError('resume_rejected', 'transfer_recording')
        }
        const connection = await this.verifyConnection(signal)
        throwIfAborted(signal, 'transfer_recording')
        await awaitProviderCall(Promise.resolve(this.requireUploadProvider().authorizeLegacyTransfer?.({ serialNumber: connection.serialNumber, recording, signal })), signal, 'transfer_recording')
        throwIfAborted(signal, 'transfer_recording')
        const prepared: RecordingJournal = {
          schemaVersion: 1,
          operationId,
          serialNumber: connection.serialNumber,
          recordingUuid: recording.uuid,
          profile: 'legacy',
          phase: 'prepared',
          sinkId: sinkId(operationId),
          uploadId: null,
          cloudCompletionId: null,
          confirmationDigestHex: null,
          devicePlaintextSha256Hex: null,
          updatedAtEpochMs: this.now(),
        }
        try {
          await storage.saveRecordingJournal(prepared)
          throwIfAborted(signal, 'transfer_recording')
          return await this.transferLegacy(
            prepared,
            recording,
            signal,
            options.onProgress,
          )
        } catch (error) {
          const normalized = recordingError(error, 'transfer_recording')
          if (normalized.code === 'cancelled') {
            const current = await storage.loadRecordingJournal(operationId)
              .catch(() => null)
            if (current) {
              await this.deleteUnverifiedState(current).catch(() => undefined)
            }
          }
          throw normalized
        }
      },
    )
  }

  async resume(
    operationId: string,
    options: Pick<RecordingSyncOptions, 'signal' | 'onProgress'> = {},
  ): Promise<RecordingSyncResult> {
    this.ensureAvailable('transfer_recording')
    validateOperationId(operationId)
    const storage = this.requireStorage()
    this.requireUploadProvider()
    throwIfAborted(options.signal, 'transfer_recording')
    return await this.runManagedOperation(
      operationId,
      options.signal,
      async (signal) => {
        try {
          const journal = await storage.loadRecordingJournal(operationId)
          throwIfAborted(signal, 'transfer_recording')
          if (!journal) {
            throw new BotaSDKError('resume_rejected', 'transfer_recording')
          }
          if (journal.profile === 'encrypted_upload_v2') {
            if (journal.phase === 'confirmed') {
              return await this.finishConfirmedJournal(journal)
            }
            return await this.withVerifiedConnection(
              'transfer_recording',
              (connection, ownedSignal, runWorkflow) => this.resumeEncryptedUploadV2(
                journal, ownedSignal, options.onProgress, connection, runWorkflow,
              ),
              signal,
            )
          }
          if (journal.profile !== 'legacy') {
            throw new BotaSDKError('resume_rejected', 'transfer_recording')
          }
          if (journal.phase === 'confirmed') {
            return await this.finishConfirmedJournal(journal)
          }
          if (journal.phase === 'cloud_completed') {
            return await this.confirmJournal(journal, signal)
          }

          const connected = this.requireConnectedDevice()
          if (connected.serialNumber !== journal.serialNumber) {
            throw new BotaSDKError('identity_mismatch', 'transfer_recording')
          }
          const recordings = await this.listWithSignal(signal)
          throwIfAborted(signal, 'transfer_recording')
          const recording = recordings.find(
            ({ uuid }) => uuid === journal.recordingUuid,
          )
          if (!recording) {
            throw new BotaSDKError('resume_rejected', 'transfer_recording')
          }
          validateRecording(recording)
          await awaitProviderCall(Promise.resolve(this.requireUploadProvider().authorizeLegacyTransfer?.({ serialNumber: connected.serialNumber, recording, signal })), signal, 'transfer_recording')
          throwIfAborted(signal, 'transfer_recording')

          switch (journal.phase) {
            case 'prepared':
            case 'transferring':
              return await this.transferLegacy(
                journal,
                recording,
                signal,
                options.onProgress,
              )
            case 'staged':
              return await this.uploadStaged(journal, recording, signal)
            case 'uploading':
              return await this.reconcileUpload(journal, recording, signal)
          }
        } catch (error) {
          const normalized = recordingError(error, 'transfer_recording')
          if (normalized.code === 'cancelled') {
            const current = await storage.loadRecordingJournal(operationId)
              .catch(() => null)
            if (current) {
              await this.deleteUnverifiedState(current).catch(() => undefined)
            }
          }
          throw normalized
        }
      },
    )
  }

  async cancel(operationId: string): Promise<void> {
    this.ensureAvailable('transfer_recording')
    validateOperationId(operationId)
    const active = this.activeOperations.get(operationId)
    if (active) {
      active.controller.abort()
      await this.runtime.cancel(operationId)
      await active.settled.promise
      return
    }

    const storage = this.requireStorage()
    const journal = await storage.loadRecordingJournal(operationId)
    if (!journal) return
    if (
      (journal.profile === 'legacy'
        || journal.profile === 'encrypted_upload_v2')
      && (journal.phase === 'prepared' || journal.phase === 'transferring')
    ) {
      await this.deleteUnverifiedState(journal)
    }
  }

  async confirm(operationId: string): Promise<void> {
    this.ensureAvailable('upload')
    validateOperationId(operationId)
    const storage = this.requireStorage()
    await this.runManagedOperation(
      operationId,
      undefined,
      async (signal) => {
        const journal = await storage.loadRecordingJournal(operationId)
        throwIfAborted(signal, 'upload')
        if (!journal) throw new BotaSDKError('resume_rejected', 'upload')
        if (journal.profile === 'encrypted_upload_v2') {
          if (journal.phase !== 'cloud_completed') {
            throw new BotaSDKError('resume_rejected', 'upload')
          }
          await this.withVerifiedConnection(
            'transfer_recording',
            (connection, ownedSignal, runWorkflow) => this.resumeEncryptedUploadV2(
              journal, ownedSignal, undefined, connection, runWorkflow,
            ),
            signal,
          )
          return
        }
        if (journal.profile !== 'legacy') {
          throw new BotaSDKError('resume_rejected', 'upload')
        }
        if (journal.phase === 'confirmed') {
          await this.finishConfirmedJournal(journal)
          return
        }
        if (journal.phase !== 'cloud_completed') {
          throw new BotaSDKError('resume_rejected', 'upload')
        }
        await this.confirmJournal(journal, signal)
      },
      'upload',
    )
  }

  async listPendingOperations(): Promise<RecordingJournalSummary[]> {
    this.ensureAvailable('upload')
    return (await this.requireStorage().listRecordingJournals()).map((journal) => ({
      operationId: journal.operationId,
      serialNumber: journal.serialNumber,
      recordingUuid: journal.recordingUuid,
      profile: journal.profile,
      phase: journal.phase,
      updatedAtEpochMs: journal.updatedAtEpochMs,
    }))
  }

  destroy(): Promise<void> {
    if (this.destroyPromise) return this.destroyPromise
    this.destroyed = true
    this.destroyPromise = (async () => {
      const active = [...this.activeOperations.entries()]
      for (const [operationId, operation] of active) {
        operation.controller.abort()
        await this.runtime.cancel(operationId)
      }
      await Promise.all(active.map(([, operation]) => operation.settled.promise))
    })()
    return this.destroyPromise
  }

  private async startEncryptedUploadV2(
    operationId: string,
    recording: DeviceRecording,
    signal: AbortSignal,
    onProgress: ((progress: RecordingSyncProgress) => void) | undefined,
    connection: ConnectedRecordingDevice,
    runWorkflow: PreparedWorkflowRunner,
  ): Promise<RecordingSyncResult> {
    const storage = this.requireStorage()
    const provider = this.requireUploadProvider()
    if (await storage.loadRecordingJournal(operationId)) {
      throw new BotaSDKError('resume_rejected', 'transfer_recording')
    }
    const capability = await this.readFreshV2Capability(connection, signal)
    const metadata = requireEncryptedUploadV2Metadata(recording)
    this.core.validateEncryptedUploadV2Profile(
      capability.decoded,
      metadata.generation,
      metadata.storageFormat,
    )
    const bounds = negotiatedEncryptedUploadV2Bounds(
      capability.decoded,
      this.transport.maximumWriteValueLength,
    )
    const journal: RecordingJournal = {
      schemaVersion: 1,
      operationId,
      serialNumber: capability.connection.serialNumber,
      recordingUuid: recording.uuid,
      profile: 'encrypted_upload_v2',
      phase: 'prepared',
      sinkId: sinkId(operationId),
      uploadId: null,
      cloudCompletionId: null,
      confirmationDigestHex: null,
      devicePlaintextSha256Hex: null,
      updatedAtEpochMs: this.now(),
    }
    const providerContext: EncryptedUploadV2ProviderContext = {
      operationId,
      serialNumber: capability.connection.serialNumber,
      nonce: capability.nonce,
      recording: {
        uuid: recording.uuid,
        generation: metadata.generation,
        storageFormat: metadata.storageFormat,
        ciphertextLength: metadata.ciphertextLength,
        ciphertextSha256: metadata.ciphertextSha256.slice(),
      },
      capability: {
        rawValue: capability.raw.slice(),
        sha256: capability.sha256.slice(),
        decoded: { ...capability.decoded },
      },
      checkpoint: null,
      signal,
    }
    const material = await this.prepareEncryptedUploadV2Material(
      provider,
      providerContext,
      signal,
    )
    let materialOwnedHere = true
    try {
      throwIfAborted(signal, 'transfer_recording')
      validateEncryptedUploadV2Material(this.core, material, capability.decoded, providerContext.recording)
      const state: PersistedEncryptedUploadV2State = {
        schemaVersion: 1,
        operationId,
        serialNumber: journal.serialNumber,
        recording: {
          ...providerContext.recording,
          ciphertextSha256: providerContext.recording.ciphertextSha256.slice(),
        },
        materialId: material.materialId,
        recordingId: material.recordingId,
        uploadSessionId: material.uploadSessionId,
        ownerRevision: material.ownerRevision,
        policy: material.policy,
        transportSessionId: randomTransportSessionId(),
        sinkId: journal.sinkId,
        windowPackets: bounds.windowPackets,
        dataPayloadBytes: bounds.dataPayloadBytes,
        maximumSignedBlobBytes: capability.decoded.maximumSignedBlobBytes,
        maximumMissingSequences: bounds.maximumMissingSequences,
        checkpointIntervalBlocks:
          capability.decoded.durableCheckpointIntervalBlocks,
        capabilitySha256Hex: hex(capability.sha256),
        coreCheckpoint: null,
        highestContiguousSequence: null,
        evidence: null,
      }
      await storage.saveEncryptedUploadV2Operation(
        operationId,
        state,
        journal,
      )
      throwIfAborted(signal, 'transfer_recording')
      const transferring = await this.saveJournal(journal, {
        phase: 'transferring',
      })
      throwIfAborted(signal, 'transfer_recording')
      materialOwnedHere = false
      return await this.runEncryptedUploadV2(
        transferring,
        state,
        capability.decoded,
        material,
        signal,
        onProgress,
        runWorkflow,
      )
    } catch (error) {
      if (materialOwnedHere) {
        await destroyEncryptedUploadV2Material(material, signal)
          .catch(() => undefined)
        const current = await storage.loadRecordingJournal(operationId)
          .catch(() => null)
        if (current) {
          await this.deleteUnverifiedState(current).catch(() => undefined)
        }
      }
      throw recordingError(error, 'transfer_recording')
    }
  }

  private async resumeEncryptedUploadV2(
    journal: RecordingJournal,
    signal: AbortSignal,
    onProgress: ((progress: RecordingSyncProgress) => void) | undefined,
    connection: ConnectedRecordingDevice,
    runWorkflow: PreparedWorkflowRunner,
  ): Promise<RecordingSyncResult> {
    const storage = this.requireStorage()
    const rawState = await storage.loadEncryptedUploadV2Checkpoint(
      journal.operationId,
    )
    if (!rawState) throw new BotaSDKError('resume_rejected', 'transfer_recording')
    let state = parsePersistedEncryptedUploadV2State(rawState)
    validateEncryptedUploadV2JournalState(journal, state)
    const capability = await this.readFreshV2Capability(connection, signal)
    if (
      capability.connection.serialNumber !== state.serialNumber
      || hex(capability.sha256) !== state.capabilitySha256Hex
    ) throw new BotaSDKError('integrity_failed', 'transfer_recording')
    this.core.validateEncryptedUploadV2Profile(
      capability.decoded,
      state.recording.generation,
      state.recording.storageFormat,
    )
    const bounds = negotiatedEncryptedUploadV2Bounds(
      capability.decoded,
      this.transport.maximumWriteValueLength,
    )
    if (
      bounds.windowPackets !== state.windowPackets
      || bounds.dataPayloadBytes !== state.dataPayloadBytes
      || bounds.maximumMissingSequences !== state.maximumMissingSequences
    ) throw new BotaSDKError('integrity_failed', 'transfer_recording')
    const provider = this.requireUploadProvider()
    const material = await this.prepareEncryptedUploadV2Material(
      provider,
      {
        operationId: state.operationId,
        serialNumber: state.serialNumber,
        nonce: capability.nonce,
        recording: {
          ...state.recording,
          ciphertextSha256: state.recording.ciphertextSha256.slice(),
        },
        capability: {
          rawValue: capability.raw.slice(),
          sha256: capability.sha256.slice(),
          decoded: { ...capability.decoded },
        },
        checkpoint: encryptedUploadV2CheckpointSummary(state),
        previousSession: { recordingId: state.recordingId, uploadSessionId: state.uploadSessionId, ownerRevision: state.ownerRevision },
        signal,
      },
      signal,
    )
    let materialOwnedHere = true
    try {
      throwIfAborted(signal, 'transfer_recording')
      if (material.replacesSessionId !== undefined) {
        validateEncryptedUploadV2Material(this.core, material, capability.decoded, state.recording)
        if (!storage.replaceEncryptedUploadV2Operation || material.replacesSessionId !== state.uploadSessionId ||
          material.uploadSessionId === state.uploadSessionId || material.ownerRevision <= state.ownerRevision ||
          material.recordingId !== state.recordingId || material.materialId !== state.materialId ||
          journal.phase === 'cloud_completed' || journal.phase === 'confirmed') throw new BotaSDKError('resume_rejected', 'transfer_recording')
        const previous = { uploadSessionId: state.uploadSessionId, ownerRevision: state.ownerRevision }
        const replacement = { ...state, uploadSessionId: material.uploadSessionId, ownerRevision: material.ownerRevision,
          policy: material.policy, transportSessionId: randomTransportSessionId(), coreCheckpoint: null,
          highestContiguousSequence: null, evidence: null }
        const restarted: RecordingJournal = { ...journal, phase: 'prepared', uploadId: null,
          cloudCompletionId: null, confirmationDigestHex: null, updatedAtEpochMs: this.now() }
        // Atomic identity/journal replacement precedes any sink truncation or
        // new BLE START, so a crash cannot resume old offsets under a new key.
        await storage.replaceEncryptedUploadV2Operation(journal.operationId, replacement, restarted, previous)
        state = replacement
        journal = restarted
      }
      validateEncryptedUploadV2Material(this.core, material, capability.decoded, state.recording, state)
      materialOwnedHere = false
      return await this.runEncryptedUploadV2(
        journal,
        state,
        capability.decoded,
        material,
        signal,
        onProgress,
        runWorkflow,
      )
    } catch (error) {
      if (materialOwnedHere) {
        await destroyEncryptedUploadV2Material(material, signal)
          .catch(() => undefined)
      }
      throw recordingError(error, 'transfer_recording')
    }
  }

  private async runEncryptedUploadV2(
    initialJournal: RecordingJournal,
    state: PersistedEncryptedUploadV2State,
    capabilities: import('./models.ts').EncryptedUploadV2Capabilities,
    material: EncryptedUploadV2Material,
    signal: AbortSignal,
    onProgress: ((progress: RecordingSyncProgress) => void) | undefined,
    runWorkflow: PreparedWorkflowRunner,
  ): Promise<RecordingSyncResult> {
    const storage = this.requireStorage()
    let host: EncryptedUploadV2Host | null = null
    let workflowCompleted = false
    try {
      throwIfAborted(signal, 'transfer_recording')
      const connection = this.requireConnectedDevice()
      if (connection.serialNumber !== state.serialNumber) {
        throw new BotaSDKError('identity_mismatch', 'transfer_recording')
      }
      const blob = await storage.openBlob(state.sinkId)
      throwIfAborted(signal, 'transfer_recording')
      let journal = initialJournal
      const savePhase = async (
        phase: RecordingJournalPhase,
        update: {
          uploadId?: string | null
          cloudCompletionId?: string | null
          confirmationDigestHex?: string | null
        } = {},
      ): Promise<void> => {
        if (recordingPhaseIndex(journal.phase) > recordingPhaseIndex(phase)) return
        journal = await this.saveJournal(journal, { phase, ...update })
      }
      host = new EncryptedUploadV2Host({
        core: this.core,
        capabilities,
        transport: this.transport,
        device: connection.device,
        storage,
        blob,
        material,
        state,
        fetcher: this.fetcher,
        recoveryPhase: journal.phase === 'confirmed'
          ? 'cloud_completed'
          : journal.phase,
        expectedReceiptSha256Hex: journal.confirmationDigestHex,
        onOwnershipUncertain: () => {
          this.runtime.poisonBleOwnership(connection.device.id)
        },
        callbacks: {
          refreshUploadContext: active => this.refreshUploadContext(connection, capabilities, active),
          transferCompleted: async (evidence) => {
            await savePhase('staged')
            onProgress?.({
              phase: 'staged',
              completedBytes: evidence.ciphertextLength,
              totalBytes: state.recording.ciphertextLength,
            })
          },
          uploading: async () => {
            await savePhase('uploading', { uploadId: state.materialId })
          },
          cloudCompleted: async (receiptSha256) => {
            await savePhase('cloud_completed', {
              uploadId: state.materialId,
              cloudCompletionId: state.recordingId,
              confirmationDigestHex: hex(receiptSha256),
            })
          },
          confirmed: async () => {
            await savePhase('confirmed', {
              uploadId: state.materialId,
              cloudCompletionId: state.recordingId,
            })
          },
        },
      })
      const cancellationId = randomCancellationId()
      await runWorkflow(
        state.operationId,
        cancellationId,
        () => this.core.startEncryptedUploadV2({
          serialNumber: state.serialNumber,
          recordingUuid: state.recording.uuid,
          recordingGeneration: state.recording.generation,
          storageFormat: state.recording.storageFormat,
          uploadSessionId: state.uploadSessionId,
          ownerRevision: state.ownerRevision,
          transportSessionId: state.transportSessionId,
          materialId: state.materialId,
          sinkId: state.sinkId,
          policy: state.policy,
          capabilities,
          windowPackets: state.windowPackets,
          dataPayloadBytes: state.dataPayloadBytes,
          ciphertextLength: state.recording.ciphertextLength,
          ciphertextSha256: state.recording.ciphertextSha256.slice(),
          cancellationId,
        }),
        {
          persistence: createBrowserPersistenceHost(storage),
          encryptedUploadV2: host,
        },
        {
          onProgress: (completedBytes, totalBytes) => {
            onProgress?.({
              phase: 'transferring',
              completedBytes,
              totalBytes,
            })
          },
        },
      )
      workflowCompleted = true
      const confirmed = await storage.loadRecordingJournal(state.operationId)
      if (!confirmed || confirmed.phase !== 'confirmed') {
        throw new BotaSDKError('internal_error', 'transfer_recording')
      }
      return await this.finishConfirmedJournal(confirmed)
    } catch (error) {
      if (!workflowCompleted) {
        if (host) {
          const confirmationAttempted = await host
            .confirmationAttemptedOrClaimCancellation()
            .catch(() => true)
          if (!confirmationAttempted) {
            await host.cancel().catch(() => undefined)
          }
        } else {
          await destroyEncryptedUploadV2Material(material, signal)
            .catch(() => undefined)
        }
      }
      const normalized = recordingError(error, 'transfer_recording')
      if (normalized.code === 'cancelled') {
        const current = await storage.loadRecordingJournal(state.operationId)
          .catch(() => null)
        if (current) {
          await this.deleteUnverifiedState(current).catch(() => undefined)
        }
      }
      throw normalized
    }
  }

  private async prepareEncryptedUploadV2Material(
    provider: RecordingUploadProvider,
    context: EncryptedUploadV2ProviderContext,
    signal: AbortSignal,
  ): Promise<EncryptedUploadV2Material> {
    let pending: Promise<EncryptedUploadV2Material> | null = null
    try {
      pending = provider.prepareEncryptedUploadV2(context)
      return await awaitProviderCall(
        pending,
        signal,
        'upload',
      )
    } catch (error) {
      if (signal.aborted && pending) {
        void pending.then(
          async (material) => {
            await destroyEncryptedUploadV2Material(material, signal)
              .catch(() => undefined)
          },
          () => undefined,
        )
      }
      throw uploadError(error, signal)
    } finally {
      context.nonce.fill(0)
    }
  }

  private async refreshUploadContext(
    connection: ConnectedRecordingDevice,
    capability: import('./models.ts').EncryptedUploadV2Capabilities,
    signal: AbortSignal,
  ): Promise<void> {
    if (!(capability.flags & 0x100)) return
    const provider = this.uploadProvider?.prepareUploadContext
    if (!provider) throw new BotaSDKError('unsupported_capability', 'transfer_recording')
    const device = connection.device
    const uncertain = () => this.runtime.poisonBleOwnership(device.id)
    const writer = new EncryptedUploadV2SignedBlobWriter(this.core, this.transport, device, uncertain)
    const attemptId = crypto.getRandomValues(new Uint32Array(1))[0] || 1
    try {
      await exchangeUploadContext(this.core, {
        begin: bytes => this.transport.write(device, BOTA_STORAGE_SERVICE, UPLOAD_CONTEXT_V2_CHARACTERISTIC, bytes, true),
        read: () => this.transport.read(device, BOTA_STORAGE_SERVICE, UPLOAD_CONTEXT_V2_CHARACTERISTIC),
        sendDocument: (kind, bytes, active) => writer.send(kind === 3 ? 'context_challenge' : 'context_result', attemptId,
          bytes, capability.maximumSignedBlobBytes, active),
        uncertain,
      }, (nonce, active) => provider.call(this.uploadProvider, { serialNumber: connection.serialNumber, nonce, signal: active }), attemptId, signal)
    } finally { await writer.cancel() }
  }

  private async readFreshV2Capability(connection: ConnectedRecordingDevice, runtimeSignal: AbortSignal): Promise<{
    connection: ConnectedRecordingDevice
    raw: Uint8Array
    sha256: Uint8Array
    decoded: import('./models.ts').EncryptedUploadV2Capabilities
    nonce: Uint8Array
  }> {
    const raw = await this.readUploadCapability(connection.device, runtimeSignal)
    const decoded = this.core.decodeEncryptedUploadV2Capabilities(raw)
    await this.refreshUploadContext(connection, decoded, runtimeSignal)
    const nonce = await awaitWithSignal(this.transport.read(connection.device, BOTA_AUTH_SERVICE, AUTH_NONCE_CHARACTERISTIC), runtimeSignal, 'transfer_recording')
    if (nonce.length !== 16) { nonce.fill(0); throw new BotaSDKError('protocol_error', 'transfer_recording') }
    return {
      connection,
      raw: raw.slice(),
      sha256: hashBytes(this.core, raw),
      decoded,
      nonce,
    }
  }

  private async readUploadCapability(device: BrowserDeviceHandle, signal: AbortSignal): Promise<Uint8Array> {
    return readUploadCapability((service, characteristic) => awaitWithSignal(
      this.transport.read(device, service, characteristic), signal, 'transfer_recording',
    ))
  }

  private async readOptionalV2Capability(
    device: BrowserDeviceHandle,
    signal: AbortSignal,
  ): Promise<import('./models.ts').EncryptedUploadV2Capabilities | null> {
    let raw: Uint8Array
    try {
      raw = await this.readUploadCapability(device, signal)
    } catch (error) {
      if (
        error instanceof BrowserTransportError
        && error.code === 'characteristic_not_found'
      ) return null
      throw error
    }
    return this.core.decodeEncryptedUploadV2Capabilities(raw)
  }

  private async transferLegacy(
    journal: RecordingJournal,
    recording: DeviceRecording,
    signal: AbortSignal,
    onProgress?: (progress: RecordingSyncProgress) => void,
  ): Promise<RecordingSyncResult> {
    const storage = this.requireStorage()
    throwIfAborted(signal, 'transfer_recording')
    await storage.deleteWorkflowCheckpoint(journal.operationId)
    throwIfAborted(signal, 'transfer_recording')
    const blob = await storage.openBlob(journal.sinkId)
    throwIfAborted(signal, 'transfer_recording')
    const currentSizeValue = await blob.size()
    throwIfAborted(signal, 'transfer_recording')
    const currentSize = safeBrowserNumber(
      currentSizeValue,
      'transfer_recording',
    )
    if (currentSize > 0) {
      await blob.truncate(0)
      throwIfAborted(signal, 'transfer_recording')
    }
    const transferring = await this.saveJournal(journal, {
      phase: 'transferring',
      uploadId: null,
      cloudCompletionId: null,
    })
    throwIfAborted(signal, 'transfer_recording')
    const sink = createRecordingSinkHost(
      journal.sinkId,
      blob,
      () => this.core.createIntegrityHasher(),
    )
    const cancellationId = randomCancellationId()

    try {
      const result = await this.withVerifiedConnection('transfer_recording', async (connection, active, runWorkflow) => {
        if (connection.serialNumber !== journal.serialNumber) throw new BotaSDKError('identity_mismatch', 'transfer_recording')
        throwIfAborted(active, 'transfer_recording')
        return await runWorkflow(
          journal.operationId,
          cancellationId,
          () => this.core.startRecordingTransfer({
            serialNumber: journal.serialNumber,
            recordingUuid: journal.recordingUuid,
            sinkId: journal.sinkId,
            totalUnits: recording.fileSizeBytes,
            cancellationId,
          }),
          {
            persistence: createBrowserPersistenceHost(storage),
            recordingSink: sink.host,
          },
          {
            onProgress: (completedBytes, totalBytes) => {
              onProgress?.({
                phase: 'transferring',
                completedBytes,
                totalBytes,
              })
            },
          },
        )
      }, signal)
      const completed = [...result.notifications].reverse().find(
        (notification) => notification.kind === 'recording_transfer_completed',
      )
      if (
        !completed
        || completed.kind !== 'recording_transfer_completed'
        || !sink.state.finalized
      ) {
        throw new BotaSDKError('internal_error', 'transfer_recording')
      }
      const staged = await this.saveJournal(transferring, {
        phase: 'staged',
        devicePlaintextSha256Hex: completed.sha256
          ? hex(completed.sha256)
          : null,
      })
      onProgress?.({
        phase: 'staged',
        completedBytes: BigInt(safeBrowserNumber(
          await blob.size(),
          'transfer_recording',
        )),
        totalBytes: recording.fileSizeBytes,
      })
      return await this.uploadStaged(
        staged,
        { ...recording, encrypted: completed.encrypted },
        signal,
      )
    } catch (error) {
      const normalized = recordingError(error, 'transfer_recording')
      if (normalized.code === 'cancelled' || normalized.code === 'integrity_failed') {
        const current = await storage.loadRecordingJournal(journal.operationId)
          .catch(() => null)
        if (current) {
          await this.deleteUnverifiedState(current).catch(() => undefined)
        }
      }
      throw normalized
    }
  }

  private async uploadStaged(
    journal: RecordingJournal,
    recording: DeviceRecording,
    signal: AbortSignal,
  ): Promise<RecordingSyncResult> {
    const storage = this.requireStorage()
    const provider = this.requireUploadProvider()
    const blob = await storage.openBlob(journal.sinkId)
    const context = await this.legacyContext(journal, recording, blob, signal)
    let prepared: Awaited<ReturnType<RecordingUploadProvider['prepareLegacyUpload']>>
    try {
      prepared = await awaitProviderCall(
        provider.prepareLegacyUpload(context),
        signal,
        'upload',
      )
    } catch (error) {
      throw uploadError(error, signal)
    }
    validateProviderIdentifier(prepared.uploadId)
    validateUploadRequest(prepared.request)
    const uploading = await this.saveJournal(journal, {
      phase: 'uploading',
      uploadId: prepared.uploadId,
    })

    try {
      await this.uploadBlob(prepared.request, blob, signal)
      const completion = await awaitProviderCall(
        provider.completeLegacyUpload({
          ...context,
          uploadId: prepared.uploadId,
        }),
        signal,
        'upload',
      )
      validateProviderIdentifier(completion.cloudCompletionId)
      const cloudCompleted = await this.saveJournal(uploading, {
        phase: 'cloud_completed',
        cloudCompletionId: completion.cloudCompletionId,
      })
      return await this.confirmJournal(cloudCompleted, signal)
    } catch (error) {
      throw uploadError(error, signal)
    }
  }

  private async reconcileUpload(
    journal: RecordingJournal,
    recording: DeviceRecording,
    signal: AbortSignal,
  ): Promise<RecordingSyncResult> {
    if (!journal.uploadId) throw new BotaSDKError('resume_rejected', 'upload')
    const provider = this.requireUploadProvider()
    const blob = await this.requireStorage().openBlob(journal.sinkId)
    const context = await this.legacyContext(journal, recording, blob, signal)
    let reconciliation: Awaited<ReturnType<
      RecordingUploadProvider['reconcileLegacyUpload']
    >>
    try {
      reconciliation = await awaitProviderCall(
        provider.reconcileLegacyUpload({
          ...context,
          uploadId: journal.uploadId,
        }),
        signal,
        'upload',
      )
    } catch (error) {
      throw uploadError(error, signal)
    }

    if (reconciliation.state === 'cloud_completed') {
      validateProviderIdentifier(reconciliation.cloudCompletionId)
      const cloudCompleted = await this.saveJournal(journal, {
        phase: 'cloud_completed',
        cloudCompletionId: reconciliation.cloudCompletionId,
      })
      return await this.confirmJournal(cloudCompleted, signal)
    }
    if (reconciliation.state !== 'not_uploaded') {
      throw new BotaSDKError('upload_failed', 'upload', { retryable: true })
    }
    const staged = await this.saveJournal(journal, {
      phase: 'staged',
      uploadId: null,
    })
    return await this.uploadStaged(staged, recording, signal)
  }

  private async confirmJournal(
    journal: RecordingJournal,
    signal: AbortSignal,
  ): Promise<RecordingSyncResult> {
    if (
      journal.profile !== 'legacy'
      || journal.phase !== 'cloud_completed'
      || !journal.cloudCompletionId
    ) {
      throw new BotaSDKError('resume_rejected', 'upload')
    }
    throwIfAborted(signal, 'upload')
    const control = this.runtime.pendingRecordingControl()
    if (control) {
      const session = this.devices.connectedDevice
      await awaitWithSignal(control, signal, 'upload')
      if (!session || this.devices.connectedDevice !== session) {
        throw new BotaSDKError('device_disconnected', 'upload')
      }
    }
    return await this.withVerifiedConnection(
      'upload',
      async ({ device, serialNumber }, runtimeSignal) => {
        if (serialNumber !== journal.serialNumber) {
          throw new BotaSDKError('identity_mismatch', 'upload')
        }
        throwIfAborted(runtimeSignal, 'upload')
        const write = this.transport.write(
          device,
          BOTA_STORAGE_SERVICE,
          TRANSFER_CONTROL_CHARACTERISTIC,
          this.core.encodeRecordingConfirm(journal.recordingUuid),
          true,
        )
        await write
        const confirmed = await this.saveJournal(journal, {
          phase: 'confirmed',
        })
        return await this.finishConfirmedJournal(confirmed)
      },
      signal,
    )
  }

  private async finishConfirmedJournal(
    journal: RecordingJournal,
  ): Promise<RecordingSyncResult> {
    if (journal.phase !== 'confirmed' || !journal.cloudCompletionId) {
      throw new BotaSDKError('resume_rejected', 'upload')
    }
    const storage = this.requireStorage()
    await (await storage.openBlob(journal.sinkId)).delete()
    await storage.deleteWorkflowCheckpoint(journal.operationId)
    if (journal.profile === 'encrypted_upload_v2') {
      await storage.deleteEncryptedUploadV2Operation(journal.operationId)
    } else {
      await storage.deleteRecordingJournal(journal.operationId)
    }
    return resultFromJournal(journal)
  }

  private async legacyContext(
    journal: RecordingJournal,
    recording: DeviceRecording,
    blob: BrowserBlobHandle,
    signal: AbortSignal,
  ): Promise<LegacyUploadContext> {
    const hasher = this.core.createIntegrityHasher()
    let streamedSize = 0
    for await (const chunk of blob.stream(OPFS_STREAM_CHUNK_SIZE)) {
      throwIfAborted(signal, 'upload')
      streamedSize = safeBrowserRange(
        streamedSize,
        chunk.byteLength,
        'upload',
      )
      hasher.update(chunk)
    }
    const reportedSize = safeBrowserNumber(await blob.size(), 'upload')
    if (reportedSize !== streamedSize) {
      throw new BotaSDKError('integrity_failed', 'upload')
    }
    return {
      operationId: journal.operationId,
      serialNumber: journal.serialNumber,
      recording,
      sizeBytes: BigInt(reportedSize),
      plaintextSha256Hex: journal.devicePlaintextSha256Hex,
      stagedBodySha256Hex: hex(hasher.sha256Snapshot()),
      encrypted: recording.encrypted,
      signal,
    }
  }

  private async uploadBlob(
    request: UploadRequestTemplate,
    blob: BrowserBlobHandle,
    signal: AbortSignal,
  ): Promise<void> {
    throwIfAborted(signal, 'upload')
    const body = blobReadableStream(blob, signal)
    const init: RequestInit & { duplex?: 'half' } = {
      method: 'PUT',
      headers: { ...request.headers },
      body,
      signal,
      redirect: 'error',
    }
    if (fetchRequiresDuplex()) init.duplex = 'half'
    const response = await awaitWithSignal(
      this.fetcher(request.url, init),
      signal,
      'upload',
    )
    if (!response.ok) {
      await response.body?.cancel().catch(() => undefined)
      throw new BotaSDKError('upload_failed', 'upload', { retryable: true })
    }
  }

  private async saveJournal(
    journal: RecordingJournal,
    update: {
      phase: RecordingJournalPhase
      uploadId?: string | null
      cloudCompletionId?: string | null
      confirmationDigestHex?: string | null
      devicePlaintextSha256Hex?: string | null
    },
  ): Promise<RecordingJournal> {
    const next: RecordingJournal = {
      ...journal,
      phase: update.phase,
      uploadId: update.uploadId === undefined
        ? journal.uploadId
        : update.uploadId,
      cloudCompletionId: update.cloudCompletionId === undefined
        ? journal.cloudCompletionId
        : update.cloudCompletionId,
      confirmationDigestHex: update.confirmationDigestHex === undefined
        ? journal.confirmationDigestHex
        : update.confirmationDigestHex,
      devicePlaintextSha256Hex:
        update.devicePlaintextSha256Hex === undefined
          ? journal.devicePlaintextSha256Hex
          : update.devicePlaintextSha256Hex,
      updatedAtEpochMs: Math.max(journal.updatedAtEpochMs, this.now()),
    }
    await this.requireStorage().saveRecordingJournal(next)
    return next
  }

  private async deleteUnverifiedState(journal: RecordingJournal): Promise<void> {
    if (journal.phase !== 'prepared' && journal.phase !== 'transferring') return
    const storage = this.requireStorage()
    if (journal.profile === 'encrypted_upload_v2') {
      const rawState = await storage.loadEncryptedUploadV2Checkpoint(
        journal.operationId,
      )
      if (rawState) {
        const state = parsePersistedEncryptedUploadV2State(rawState)
        validateEncryptedUploadV2JournalState(journal, state)
        state.coreCheckpoint = null
        state.highestContiguousSequence = null
        await storage.saveEncryptedUploadV2Checkpoint(
          journal.operationId,
          state,
        )
      }
      await (await storage.openBlob(journal.sinkId)).delete()
      await storage.deleteWorkflowCheckpoint(journal.operationId)
      await storage.deleteEncryptedUploadV2Operation(journal.operationId)
      return
    }
    await (await storage.openBlob(journal.sinkId)).delete()
    await storage.deleteWorkflowCheckpoint(journal.operationId)
    await storage.deleteRecordingJournal(journal.operationId)
  }

  private async verifyConnection(
    signal?: AbortSignal,
  ): Promise<ConnectedRecordingDevice> {
    throwIfAborted(signal, 'transfer_recording')
    return await this.withVerifiedConnection(
      'transfer_recording',
      async (connection, runtimeSignal) => {
        throwIfAborted(runtimeSignal, 'transfer_recording')
        return connection
      },
      signal,
    )
  }

  private async withVerifiedConnection<T>(
    operation: BotaOperation,
    body: (
      connection: ConnectedRecordingDevice,
      signal: AbortSignal,
      runWorkflow: PreparedWorkflowRunner,
      access: Awaited<ReturnType<RecordingManager['authorizeAccess']>>,
    ) => Promise<T>,
    externalSignal?: AbortSignal,
  ): Promise<T> {
    const connection = this.requireConnectedDevice()
    try {
      return await this.runtime.runExclusive(operation, async (signal, runWorkflow) => {
        const combinedSignal = combineSignals(externalSignal, signal)
        throwIfAborted(combinedSignal, operation)
        const current = this.requireConnectedDevice()
        if (current.device.id !== connection.device.id) {
          throw new BotaSDKError('device_disconnected', operation)
        }
        const value = await awaitWithSignal(
          this.transport.read(
            current.device,
            DEVICE_INFORMATION_SERVICE,
            SERIAL_NUMBER_CHARACTERISTIC,
          ),
          combinedSignal,
          operation,
        )
        if (decodeSerial(value, operation) !== current.serialNumber) {
          throw new BotaSDKError('identity_mismatch', operation)
        }
        const access = await this.authorizeAccess(current, combinedSignal)
        return await body(current, combinedSignal, runWorkflow, access)
      })
    } catch (error) {
      const normalized = recordingError(error, operation)
      if (normalized.code === 'identity_mismatch') {
        await this.devices.disconnect().catch(() => undefined)
      }
      throw normalized
    }
  }

  private requireConnectedDevice(): ConnectedRecordingDevice {
    const connected = this.devices.connectedDevice
    const device = this.runtime.connectedDeviceHandle
    if (!connected || !device || connected.id !== device.id) {
      throw new BotaSDKError('device_disconnected', 'transfer_recording')
    }
    return { device, serialNumber: connected.serialNumber }
  }

  private async runManagedOperation<T>(
    operationId: string,
    externalSignal: AbortSignal | undefined,
    body: (signal: AbortSignal) => Promise<T>,
    operation: BotaOperation = 'transfer_recording',
  ): Promise<T> {
    this.ensureAvailable(operation)
    if (this.activeOperations.has(operationId)) {
      throw new BotaSDKError('operation_in_progress', operation)
    }
    throwIfAborted(externalSignal, operation)
    const controller = new AbortController()
    const settled = deferred<void>()
    const abort = (): void => controller.abort()
    const cancelRuntime = (): void => {
      void this.runtime.cancel(operationId).catch(() => undefined)
    }
    externalSignal?.addEventListener('abort', abort, { once: true })
    controller.signal.addEventListener('abort', cancelRuntime, { once: true })
    if (externalSignal?.aborted) controller.abort()
    const active: ActiveRecordingOperation = {
      controller,
      settled,
      removeExternalAbort: () => externalSignal?.removeEventListener('abort', abort),
    }
    this.activeOperations.set(operationId, active)
    try {
      return await body(controller.signal)
    } finally {
      active.removeExternalAbort()
      controller.signal.removeEventListener('abort', cancelRuntime)
      if (this.activeOperations.get(operationId) === active) {
        this.activeOperations.delete(operationId)
      }
      settled.resolve(undefined)
    }
  }

  private requireStorage(): BrowserSdkStorage {
    if (!this.storage) throw new BotaSDKError('storage_unavailable', 'upload')
    return this.storage
  }

  private requireUploadProvider(): RecordingUploadProvider {
    if (!this.uploadProvider) {
      throw new BotaSDKError('unsupported_capability', 'upload')
    }
    return this.uploadProvider
  }

  private ensureAvailable(operation: BotaOperation): void {
    if (this.destroyed) throw new BotaSDKError('cancelled', operation)
  }
}

function createRecordingSinkHost(
  sinkId: string,
  blob: BrowserBlobHandle,
  createHasher: () => CoreIntegrityHasher,
): { host: WorkflowEffectHost; state: RecordingSinkState } {
  const state: RecordingSinkState = {
    hasher: createHasher(),
    finalized: false,
  }
  const host: WorkflowEffectHost = {
    execute: async (envelope) => {
      const effect = envelope.effect
      try {
        switch (effect.kind) {
          case 'recording_sink_truncate': {
            assertSink(effect.sinkId, sinkId)
            const size = safeBrowserBigint(effect.completedUnits, 'transfer_recording')
            await blob.truncate(size)
            state.hasher = createHasher()
            let restored = 0
            for await (const chunk of blob.stream(OPFS_STREAM_CHUNK_SIZE)) {
              restored = safeBrowserRange(
                restored,
                chunk.byteLength,
                'transfer_recording',
              )
              state.hasher.update(chunk)
            }
            if (restored !== size) {
              return sinkFailure(envelope.requestId)
            }
            return {
              requestId: envelope.requestId,
              kind: 'recording_sink_truncated',
            }
          }
          case 'recording_sink_append': {
            assertSink(effect.sinkId, sinkId)
            const offset = safeBrowserNumber(
              await blob.size(),
              'transfer_recording',
            )
            const durable = safeBrowserRange(
              offset,
              effect.payload.byteLength,
              'transfer_recording',
            )
            await blob.write(offset, effect.payload)
            state.hasher.update(effect.payload)
            return {
              requestId: envelope.requestId,
              kind: 'recording_sink_append_completed',
              durableUnits: BigInt(durable),
            }
          }
          case 'recording_sink_finalize': {
            assertSink(effect.sinkId, sinkId)
            const size = safeBrowserNumber(
              await blob.size(),
              'transfer_recording',
            )
            if (
              effect.expectedCrc32 !== null
              && state.hasher.crc32() !== effect.expectedCrc32
            ) {
              return {
                requestId: envelope.requestId,
                kind: 'recording_sink_integrity_failed',
              }
            }
            state.finalized = true
            return {
              requestId: envelope.requestId,
              kind: 'recording_sink_finalized',
              durableUnits: BigInt(size),
            }
          }
          case 'recording_sink_discard':
            assertSink(effect.sinkId, sinkId)
            await blob.delete()
            return null
          default:
            throw new BotaSDKError('internal_error', 'transfer_recording')
        }
      } catch (error) {
        if (error instanceof BotaSDKError || error instanceof BrowserStorageError) {
          throw error
        }
        return sinkFailure(envelope.requestId)
      }
    },
    cancel: async () => undefined,
  }
  return { host, state }
}

function sinkFailure(requestId: bigint): CoreHostEvent {
  return {
    requestId,
    kind: 'recording_sink_failed',
    platformCode: null,
  }
}

function assertSink(actual: string, expected: string): void {
  if (actual !== expected) {
    throw new BotaSDKError('internal_error', 'transfer_recording')
  }
}

function deviceRecording(recording: CoreDeviceRecording): DeviceRecording {
  return {
    uuid: recording.uuid,
    startedAtTimestampSeconds: recording.startedAtTimestampSeconds,
    durationMilliseconds: recording.durationMilliseconds,
    fileSizeBytes: recording.fileSizeBytes,
    codec: recording.codec,
    ...(recording.codecRaw === undefined ? {} : { codecRaw: recording.codecRaw }),
    encrypted: recording.encrypted,
    encryptedUploadV2: null,
  }
}

function encryptedDeviceRecording(
  recording: Extract<
    ReturnType<CoreBridge['decodeEncryptedUploadV2Transfer']>,
    { kind: 'recording_entry' }
  >,
): DeviceRecording {
  if (
    recording.startedAt < 0n
    || recording.startedAt > BigInt(Number.MAX_SAFE_INTEGER)
    || recording.durationSeconds > Math.floor(Number.MAX_SAFE_INTEGER / 1000)
    || recording.plaintextLength > BigInt(Number.MAX_SAFE_INTEGER)
  ) throw new BotaSDKError('protocol_error', 'transfer_recording')
  return {
    uuid: recording.recordingUuid,
    startedAtTimestampSeconds: Number(recording.startedAt),
    durationMilliseconds: BigInt(recording.durationSeconds) * 1000n,
    fileSizeBytes: recording.plaintextLength,
    codec: 'unknown',
    encrypted: true,
    encryptedUploadV2: {
      generation: recording.recordingGeneration,
      storageFormat: recording.storageFormat,
      plaintextLength: recording.plaintextLength,
      ciphertextLength: recording.ciphertextLength,
      ciphertextSha256: recording.ciphertextSha256.slice(),
    },
  }
}

function validateRecording(recording: DeviceRecording): void {
  if (
    !Number.isSafeInteger(recording.startedAtTimestampSeconds)
    || recording.startedAtTimestampSeconds < 0
    || recording.durationMilliseconds < 0n
    || recording.fileSizeBytes < 0n
    || recording.fileSizeBytes > BigInt(Number.MAX_SAFE_INTEGER)
  ) {
    throw new BotaSDKError('invalid_input', 'transfer_recording')
  }
}

function validateEncryptedUploadV2Recording(recording: DeviceRecording): void {
  validateRecording(recording)
  const metadata = recording.encryptedUploadV2
  if (
    !recording.encrypted
    || !metadata
    || !isUint32(metadata.generation)
    || !Number.isInteger(metadata.storageFormat)
    || metadata.storageFormat <= 0
    || metadata.storageFormat > 0xff
    || metadata.plaintextLength < 0n
    || metadata.ciphertextLength <= 0n
    || metadata.ciphertextLength > BigInt(Number.MAX_SAFE_INTEGER)
    || metadata.ciphertextSha256.byteLength !== 32
  ) throw new BotaSDKError('invalid_input', 'transfer_recording')
}

function requireEncryptedUploadV2Metadata(
  recording: DeviceRecording,
): NonNullable<DeviceRecording['encryptedUploadV2']> {
  validateEncryptedUploadV2Recording(recording)
  return recording.encryptedUploadV2 as NonNullable<
    DeviceRecording['encryptedUploadV2']
  >
}

function negotiatedEncryptedUploadV2Bounds(
  capabilities: import('./models.ts').EncryptedUploadV2Capabilities,
  transportMaximumWriteValueLength: number,
): {
  windowPackets: number
  dataPayloadBytes: number
  maximumMissingSequences: number
} {
  const frameBytes = Math.min(transportMaximumWriteValueLength, 128)
  if (frameBytes < 128) {
    throw new BotaSDKError('unsupported_capability', 'transfer_recording')
  }
  const maximumMissingSequences = Math.min(
    capabilities.maximumMissingSequences,
    Math.floor((frameBytes - 68) / 4),
  )
  const windowPackets = Math.min(
    capabilities.maximumWindowPackets,
    maximumMissingSequences,
  )
  const dataPayloadBytes = Math.min(
    capabilities.maximumDataPayloadBytes,
    frameBytes - 28,
  )
  if (
    maximumMissingSequences <= 0
    || windowPackets <= 0
    || dataPayloadBytes <= 0
  ) throw new BotaSDKError('unsupported_capability', 'transfer_recording')
  return { windowPackets, dataPayloadBytes, maximumMissingSequences }
}

function validateEncryptedUploadV2Material(
  core: CoreBridge,
  material: EncryptedUploadV2Material,
  capabilities: import('./models.ts').EncryptedUploadV2Capabilities,
  recording: PersistedEncryptedUploadV2State['recording'],
  expected?: PersistedEncryptedUploadV2State,
): void {
  validateProviderIdentifier(material.materialId)
  validateProviderIdentifier(material.recordingId)
  if (
    !isUuid(material.uploadSessionId)
    || !isUint32(material.ownerRevision)
    || material.ownerRevision === 0
    || (material.policy !== 'legacy_allowed'
      && material.policy !== 'v2_preferred'
      && material.policy !== 'v2_required')
    || !(material.authorization instanceof Uint8Array)
    || !core.admittedManifestLength(material.authorization, capabilities)
    || material.authorization.byteLength > capabilities.maximumSignedBlobBytes
    || typeof material.stagingRequest !== 'function'
    || typeof material.submitManifest !== 'function'
    || typeof material.finalize !== 'function'
    || typeof material.completionReceipt !== 'function'
    || typeof material.cancel !== 'function'
  ) throw new BotaSDKError('upload_failed', 'upload')
  const identity = core.decodeUploadAuthorizationIdentity(material.authorization)
  const generic = (identity.flags & 0x10) !== 0
  const replacement = material.replacesSessionId !== undefined
  if (generic || replacement) {
    const policy = { legacy_allowed: 0, v2_preferred: 1, v2_required: 2 }[material.policy]
    if (identity.profile !== 3 || identity.storageFormat !== recording.storageFormat ||
      identity.policy !== policy || !(identity.channels & 1) || (identity.flags & ~0x1f) !== 0 ||
      (generic && !(capabilities.flags & 0x400)) || !(identity.flags & 1) ||
      (replacement && !(identity.flags & 8)) || identity.uploadSessionId !== material.uploadSessionId ||
      identity.ownerRevision !== material.ownerRevision || identity.recordingUuid !== recording.uuid ||
      identity.recordingGeneration !== recording.generation ||
      identity.minimumCiphertextLength !== recording.ciphertextLength ||
      identity.maximumCiphertextLength !== recording.ciphertextLength ||
      hex(identity.ciphertextSha256) !== hex(recording.ciphertextSha256)) {
      throw new BotaSDKError(replacement ? 'resume_rejected' : 'integrity_failed', 'transfer_recording')
    }
  }
  if (
    expected
    && (
      material.materialId !== expected.materialId
      || material.recordingId !== expected.recordingId
      || material.uploadSessionId !== expected.uploadSessionId
      || material.ownerRevision !== expected.ownerRevision
      || material.policy !== expected.policy
    )
  ) throw new BotaSDKError('integrity_failed', 'upload')
}

async function destroyEncryptedUploadV2Material(
  material: EncryptedUploadV2Material,
  signal: AbortSignal,
): Promise<void> {
  if (material.authorization instanceof Uint8Array) {
    material.authorization.fill(0)
  }
  if (typeof material.cancel === 'function') {
    await awaitProviderCall(material.cancel(signal), signal, 'upload')
  }
}

function validateEncryptedUploadV2JournalState(
  journal: RecordingJournal,
  state: PersistedEncryptedUploadV2State,
): void {
  const phase = recordingPhaseIndex(journal.phase)
  if (
    journal.profile !== 'encrypted_upload_v2'
    || journal.operationId !== state.operationId
    || journal.serialNumber !== state.serialNumber
    || journal.recordingUuid !== state.recording.uuid
    || journal.sinkId !== state.sinkId
    || (phase >= recordingPhaseIndex('staged') && !state.evidence)
    || (phase >= recordingPhaseIndex('uploading')
      && journal.uploadId !== state.materialId)
    || (phase >= recordingPhaseIndex('cloud_completed')
      && (
        journal.cloudCompletionId !== state.recordingId
        || !journal.confirmationDigestHex
        || !/^[0-9a-f]{64}$/.test(journal.confirmationDigestHex)
      ))
  ) throw new BotaSDKError('integrity_failed', 'transfer_recording')
}

function encryptedUploadV2CheckpointSummary(
  state: PersistedEncryptedUploadV2State,
): EncryptedUploadV2CheckpointSummary | null {
  const checkpoint = state.coreCheckpoint
  if (!checkpoint) return null
  return {
    uploadSessionId: state.uploadSessionId,
    ownerRevision: state.ownerRevision,
    checkpointRevision: checkpoint.checkpointRevision,
    nextCiphertextOffset: checkpoint.nextCiphertextOffset,
    prefixSha256: checkpoint.prefixSha256.slice(),
    transportSessionId: state.transportSessionId,
    sinkId: state.sinkId,
    windowPackets: state.windowPackets,
    dataPayloadBytes: state.dataPayloadBytes,
  }
}

function hashBytes(core: CoreBridge, value: Uint8Array): Uint8Array {
  const hasher = core.createIntegrityHasher()
  hasher.update(value)
  return hasher.sha256Snapshot()
}

function randomTransportSessionId(): bigint {
  const value = crypto.getRandomValues(new Uint32Array(2))
  const session = (BigInt(value[0] ?? 0) << 32n) | BigInt(value[1] ?? 0)
  return session === 0n ? 1n : session
}

function recordingPhaseIndex(phase: RecordingJournalPhase): number {
  return [
    'prepared',
    'transferring',
    'staged',
    'uploading',
    'cloud_completed',
    'confirmed',
  ].indexOf(phase)
}

function isUint32(value: unknown): value is number {
  return typeof value === 'number'
    && Number.isInteger(value)
    && value >= 0
    && value <= 0xffffffff
}

function isUuid(value: string): boolean {
  return /^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(value)
}

function validateOperationId(operationId: string): void {
  if (operationId.length === 0 || !isWellFormedUtf16(operationId)) {
    throw new BotaSDKError('invalid_input', 'transfer_recording')
  }
}

function validateProviderIdentifier(value: unknown): asserts value is string {
  if (
    typeof value !== 'string'
    || value.length === 0
    || !isWellFormedUtf16(value)
  ) {
    throw new BotaSDKError('upload_failed', 'upload')
  }
}

function validateUploadRequest(
  request: unknown,
): asserts request is UploadRequestTemplate {
  if (typeof request !== 'object' || request === null) {
    throw new BotaSDKError('upload_failed', 'upload')
  }
  const candidate = request as {
    method?: unknown
    url?: unknown
    headers?: unknown
  }
  if (candidate.method !== 'PUT' || typeof candidate.url !== 'string') {
    throw new BotaSDKError('upload_failed', 'upload')
  }
  let url: URL
  try {
    url = new URL(candidate.url)
  } catch {
    throw new BotaSDKError('upload_failed', 'upload')
  }
  if (url.protocol !== 'https:') {
    throw new BotaSDKError('upload_failed', 'upload')
  }
  if (
    typeof candidate.headers !== 'object'
    || candidate.headers === null
    || Array.isArray(candidate.headers)
  ) {
    throw new BotaSDKError('upload_failed', 'upload')
  }
  for (const [name, value] of Object.entries(candidate.headers)) {
    if (
      !name
      || typeof value !== 'string'
      || /[\r\n]/.test(name)
      || /[\r\n]/.test(value)
    ) {
      throw new BotaSDKError('upload_failed', 'upload')
    }
  }
}

function resultFromJournal(journal: RecordingJournal): RecordingSyncResult {
  if (!journal.cloudCompletionId) {
    throw new BotaSDKError('resume_rejected', 'upload')
  }
  return {
    operationId: journal.operationId,
    recordingUuid: journal.recordingUuid,
    profile: journal.profile,
    cloudCompletionId: journal.cloudCompletionId,
  }
}

function sinkId(operationId: string): string {
  return `recording:${operationId}`
}

function createOperationId(): string {
  return `transfer_recording:${crypto.randomUUID()}`
}

function randomCancellationId(): Uint8Array {
  return crypto.getRandomValues(new Uint8Array(16))
}

function decodeSerial(value: Uint8Array, operation: BotaOperation): string {
  try {
    const serial = new TextDecoder('utf-8', { fatal: true })
      .decode(value)
      .replace(/^[\0\s]+|[\0\s]+$/g, '')
    if (!serial) throw new Error('empty serial')
    return serial
  } catch {
    throw new BotaSDKError('protocol_error', operation)
  }
}

function safeBrowserBigint(value: bigint, operation: BotaOperation): number {
  if (value < 0n || value > BigInt(Number.MAX_SAFE_INTEGER)) {
    throw new BotaSDKError('invalid_input', operation)
  }
  return Number(value)
}

function safeBrowserNumber(value: number, operation: BotaOperation): number {
  if (!Number.isSafeInteger(value) || value < 0) {
    throw new BotaSDKError('invalid_input', operation)
  }
  return value
}

function safeBrowserRange(
  offset: number,
  length: number,
  operation: BotaOperation,
): number {
  safeBrowserNumber(offset, operation)
  safeBrowserNumber(length, operation)
  if (length > Number.MAX_SAFE_INTEGER - offset) {
    throw new BotaSDKError('invalid_input', operation)
  }
  return offset + length
}

function blobReadableStream(
  blob: BrowserBlobHandle,
  signal: AbortSignal,
): ReadableStream<Uint8Array> {
  const iterator = blob.stream(OPFS_STREAM_CHUNK_SIZE)[Symbol.asyncIterator]()
  return new ReadableStream<Uint8Array>({
    pull: async (controller) => {
      try {
        throwIfAborted(signal, 'upload')
        const next = await iterator.next()
        if (next.done) {
          controller.close()
        } else {
          controller.enqueue(next.value)
        }
      } catch (error) {
        controller.error(recordingError(error, 'upload'))
      }
    },
    cancel: async () => {
      await iterator.return?.()
    },
  })
}

let duplexRequired: boolean | null = null

function fetchRequiresDuplex(): boolean {
  if (duplexRequired !== null) return duplexRequired
  if (typeof Request !== 'function' || typeof ReadableStream !== 'function') {
    duplexRequired = false
    return duplexRequired
  }
  try {
    new Request('https://example.invalid', {
      method: 'PUT',
      body: new ReadableStream<Uint8Array>(),
    })
    duplexRequired = false
  } catch {
    duplexRequired = true
  }
  return duplexRequired
}

async function awaitWithSignal<T>(
  promise: Promise<T>,
  signal: AbortSignal,
  operation: BotaOperation,
): Promise<T> {
  throwIfAborted(signal, operation)
  let rejectAbort!: (error: unknown) => void
  const aborted = new Promise<never>((_resolve, reject) => {
    rejectAbort = reject
  })
  const onAbort = (): void => {
    rejectAbort(new BotaSDKError('cancelled', operation))
  }
  signal.addEventListener('abort', onAbort, { once: true })
  try {
    return await Promise.race([promise, aborted])
  } finally {
    signal.removeEventListener('abort', onAbort)
  }
}

function throwIfAborted(
  signal: AbortSignal | undefined,
  operation: BotaOperation,
): void {
  if (signal?.aborted) throw new BotaSDKError('cancelled', operation)
}

function combineSignals(
  first: AbortSignal | undefined,
  second: AbortSignal,
): AbortSignal {
  if (!first) return second
  return AbortSignal.any([first, second])
}

function recordingError(
  error: unknown,
  operation: BotaOperation,
): BotaSDKError {
  if (error instanceof BotaSDKError) return error
  if (error instanceof BrowserStorageError) {
    return new BotaSDKError(error.code, operation)
  }
  if (error instanceof BrowserTransportError) {
    const code = error.code === 'disconnected'
      ? 'device_disconnected'
      : error.code === 'permission_denied'
        ? 'permission_denied'
        : 'bluetooth_unavailable'
    return new BotaSDKError(code, operation)
  }
  return normalizeCoreError(error, operation)
}

function uploadError(error: unknown, signal: AbortSignal): BotaSDKError {
  if (signal.aborted) return new BotaSDKError('cancelled', 'upload')
  if (error instanceof BotaSDKError) return error
  if (error instanceof BrowserStorageError) {
    return new BotaSDKError(error.code, 'upload')
  }
  return new BotaSDKError('upload_failed', 'upload', { retryable: true })
}

function deferred<T>(): Deferred<T> {
  let resolve!: (value: T) => void
  const promise = new Promise<T>((resolvePromise) => {
    resolve = resolvePromise
  })
  return { promise, resolve }
}

function hex(value: Uint8Array): string {
  return Array.from(value, (byte) => byte.toString(16).padStart(2, '0')).join('')
}

function isWellFormedUtf16(value: string): boolean {
  for (let index = 0; index < value.length; index += 1) {
    const codeUnit = value.charCodeAt(index)
    if (codeUnit >= 0xd800 && codeUnit <= 0xdbff) {
      const next = value.charCodeAt(index + 1)
      if (!(next >= 0xdc00 && next <= 0xdfff)) return false
      index += 1
    } else if (codeUnit >= 0xdc00 && codeUnit <= 0xdfff) {
      return false
    }
  }
  return true
}
