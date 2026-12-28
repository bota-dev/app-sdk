import type { BotaDeviceSDKRecordingClient, BotaEncryptedUploadV2Recording,
  BotaEncryptedUploadV2ProfileDecision, BotaEncryptedUploadV2Progress } from './client';
import type { ConnectedDevice } from './models/Device';
import { requireUploadBackend } from './runtimeAdapter';
import type { BotaUploadBackendAdapter } from './runtimeAdapter';

declare const performance: { now(): number };

let nextDelivery = 0;
const PREPARE_ERROR_CODES = new Set([
  'BOTA_UPLOAD_INVALID_INPUT', 'BOTA_UPLOAD_IDENTITY_CONFLICT', 'BOTA_UPLOAD_JOURNAL',
  'BOTA_UPLOAD_INVALID_DOCUMENT', 'BOTA_UPLOAD_PENDING', 'BOTA_UPLOAD_EXPIRED',
  'BOTA_UPLOAD_WIFI_CONFIRMATION_REQUIRED',
  'BOTA_UPLOAD_DIRECT_OWNER', 'BOTA_UPLOAD_STATE', 'BOTA_UPLOAD_TRANSPORT', 'BOTA_UPLOAD_RECORDING_DELETED', 'BOTA_UPLOAD_RECORDING_UNAVAILABLE',
]);
type UploadOwner = { recordingId: string; sessionId: string; ownerRevision: number };
type ManagedSelection = BotaEncryptedUploadV2ProfileDecision & { recordingId: string; authorizationExpiresAt?: string };

class ActiveAuthorizationExpired extends Error {
  readonly code = 'BOTA_UPLOAD_EXPIRED';
  constructor(readonly owner: UploadOwner) {
    super('The recording transfer reached its upload authorization deadline');
  }
}

type PrepareDiagnostic = Error & { code: string; operation: string; status?: number };

function prepareDiagnostic(error: unknown): PrepareDiagnostic | undefined {
  try {
    if (!error || typeof error !== 'object') return undefined;
    const { code: rawCode, status, message } = error as { code?: unknown; status?: unknown; message?: unknown };
    const code = typeof rawCode === 'string' && (PREPARE_ERROR_CODES.has(rawCode) || /^BOTA_UPLOAD_HTTP_[1-5][0-9]{2}$/.test(rawCode))
      ? rawCode : typeof status === 'number' && Number.isInteger(status) && status >= 100 && status <= 599 && message === `BOTA_UPLOAD_HTTP_${status}`
        ? `BOTA_UPLOAD_HTTP_${status}` : undefined;
    if (!code) return undefined;
    return Object.assign(new Error(`Encrypted upload preparation failed (${code})`), {
      code, operation: 'PrepareEncryptedUploadV2',
      ...(/^BOTA_UPLOAD_HTTP_[1-5][0-9]{2}$/.test(code) ? { status: Number(code.slice(-3)) } : {}),
    });
  } catch { return undefined; }
}

function isMaterialRejection(error: unknown): boolean {
  try {
    if (!error || typeof error !== 'object') return false;
    const { code, operation } = error as { code?: unknown; operation?: unknown };
    return code === 'application_material_rejected' &&
      ['EncryptedUploadV2', 'PrepareEncryptedUploadV2', 'TransferRecording'].includes(operation as string);
  } catch { return false; }
}

export interface EncryptedUploadV2BackendOptions {
  /** Customer-authenticated HTTPS proxy exposing the v2 routes at its root or a path prefix. */
  baseUrl: string;
  /** Stable, non-secret account/project/environment identity. */
  scopeKey: string;
  accountId: string;
  projectId: string;
  endUserId: string;
  environment: string;
  /** Only needed by an organization-scoped backend bridge. */
  organizationId?: string;
  /** Abort permanently on logout or any account/project/binding change. */
  signal: AbortSignal;
  /** Return an application access token, never a Bota secret API key. */
  getAccessToken(signal: AbortSignal): Promise<string>;
}

/** Version 2 supports Dashboard capture preparation and signed BLE/local Wi-Fi handoff in the generated host. */
export const MANAGED_CAPTURE_RECOVERY_VERSION = 2 as const;
export const LOCAL_WIFI_MARKERS_VERSION = 1 as const;
export type EncryptedUploadV2RecoveryState = 'reconciling' | 'awaiting_device_confirmation';
export type EncryptedUploadV2PendingCreate =
  | { phase: 'recording_create_unknown' }
  | { phase: 'session_create_unknown'; recordingId: string };
export interface EncryptedUploadV2SyncTarget {
  /** Ordered, fresh or resumable captures following the head. Admission is conditional on B1 discovery. */
  batch?: {
    recordings: readonly BotaEncryptedUploadV2Recording[];
    resumeOnly?: readonly boolean[];
    onState(index: number, state: EncryptedUploadV2RecoveryState): Promise<void>;
    onAccepted(index: number): Promise<void>;
    onStored(index: number): Promise<void>;
    onProgress?(index: number, completed: string, total: string): void;
  };
  /** Set false when app evidence rules out creation even without a local session pointer. */
  allowCreate?: boolean;
  /** Require the original local Wi-Fi publication, its saved EOF and a terminal confirmation. */
  confirmationOnly?: boolean;
  /** Optional evidence from the same private legacy session journal. Never log these fields. */
  priorAuthorizationNonceSha256?: string;
  priorRecoveryNonceBase64?: string;
  /** Import only a pending create from this exact account, binding and capture. */
  pendingCreate?: EncryptedUploadV2PendingCreate;
  /** Awaited before continuing. Publication alone never proves device confirmation. */
  onRecoveryState?: (state: EncryptedUploadV2RecoveryState) => void | Promise<void>;
  /** Pending starts at TAKEOVER dispatch. Only active authorizes leaving Bluetooth. */
  onHandoverState?: (state: 'pending' | 'active') => void;
  /** Requested route. A published receipt always uses its original owner. */
  transport?: 'ble' | 'local_wifi';
  deviceId: string;
  bindingGeneration: number;
  signal?: AbortSignal;
  onProgress?: (progress: BotaEncryptedUploadV2Progress) => void;
  /** Optional import of an existing integration's exact cloud identity. */
  priorUpload?: { recordingId: string; sessionId?: string; ownerRevision?: number };
}

export interface EncryptedUploadV2Backend {
  readonly supportsLocalWifiBatch?: boolean;
  /** This runtime preserves the full ordered selection across signed pages. */
  readonly supportsLocalWifiSequence?: boolean;
  readonly supportsLocalWifiAbandon?: boolean;
  /** Inspect the bound local index only. The server checks eligibility again. */
  canAbandonLocalWifiDelivery?(target: { deviceId: string; serialNumber: string; bindingGeneration: number; captureKey: string }): Promise<boolean>;
  readonly supportsConfirmationOnly?: boolean;
  /** One cloud-only pass for an authenticated binding. Use wake on network or user events. */
  resumeLocalWifiDeliveries?(target: { deviceId: string; serialNumber?: string; bindingGeneration: number; wake: boolean; abandonCaptureKey?: string; signal?: AbortSignal;
      shouldResume?: (captureKey: string) => Promise<boolean> }):
    Promise<Array<{ captureKey: string; uuid: string; generation: number; state: import('./jsHost/localWifiDelivery').LocalWifiRecoveryResult }>>;
  /** Local route hint only. Older adapters or journals without a known route return undefined. */
  inspectRecovery?(device: ConnectedDevice, recording: BotaEncryptedUploadV2Recording,
    target: Pick<EncryptedUploadV2SyncTarget, 'deviceId' | 'bindingGeneration' | 'signal'>):
    Promise<{ transport: 'ble' | 'local_wifi' } | undefined>;
  /** Reinvoking after restart/reconnect resumes the native journal for this exact recording. */
  sync(device: ConnectedDevice, recording: BotaEncryptedUploadV2Recording,
    target: EncryptedUploadV2SyncTarget): Promise<{ recordingId: string }>;
  dispose(): Promise<void>;
}

/** @internal Dependency injection keeps the public facade and host tests on the same implementation. */
export function createManagedEncryptedUploadV2Backend(
  native: BotaUploadBackendAdapter | null, recordings: BotaDeviceSDKRecordingClient,
  options: EncryptedUploadV2BackendOptions,
): EncryptedUploadV2Backend {
  // Capture identity once; mutating the caller's object cannot repoint an active request.
  const config = { ...options };
  const url = new URL(config.baseUrl);
  const path = url.pathname.replace(/\/$/, '');
  if (url.protocol !== 'https:' || url.username || url.password || url.search || url.hash ||
    (path !== '' && !/^(\/[A-Za-z0-9_-]+)+$/.test(path)) || !config.scopeKey || !config.signal) {
    throw new Error('Invalid encrypted upload backend configuration');
  }
  const apiOrigin = url.origin;
  const attempts = new Set<{ cancel(): Promise<void>; settled: Promise<void> }>();
  let disposed = false;
  const capture = (device: ConnectedDevice, recording: BotaEncryptedUploadV2Recording,
    target: Pick<EncryptedUploadV2SyncTarget, 'deviceId' | 'bindingGeneration'>) => ({
    scope: { apiOrigin, apiBasePath: path, scopeKey: config.scopeKey,
      accountId: config.accountId, projectId: config.projectId, endUserId: config.endUserId,
      organizationId: config.organizationId ?? '', environment: config.environment,
      deviceId: target.deviceId, bindingGeneration: target.bindingGeneration,
      serialNumber: device.serialNumber, nativeDeviceId: device.id },
    recording: { uuid: recording.uuid, generation: recording.generation,
      ciphertextLength: recording.ciphertextLength, ciphertextSha256: recording.ciphertextSha256,
      startedAtMs: recording.startedAtMs, durationMs: recording.durationMs,
      plaintextLength: recording.plaintextLength, storageFormat: recording.storageFormat,
      ...(recording.markersRequired ? { markersRequired: true } : {}) },
  });
  async function syncAttempt(device: ConnectedDevice, recording: BotaEncryptedUploadV2Recording,
    target: EncryptedUploadV2SyncTarget, previous?: UploadOwner): Promise<{ recordingId: string }> {
    requireUploadBackend(native, 'encryptedUploadBackend', ['prepare', 'cancel', 'complete',
      'onCredentialsRequested', 'resolveCredentials', 'rejectCredentials']);
    if (disposed || config.signal.aborted || target.signal?.aborted) throw new Error('Encrypted upload cancelled');
    const pending = target.pendingCreate && { ...target.pendingCreate };
    const { allowCreate, priorAuthorizationNonceSha256, priorRecoveryNonceBase64 } = target;
    if (target.confirmationOnly && (native.supportsConfirmationOnly !== true || !native.prepareWithRecovery ||
        target.transport !== 'local_wifi' || allowCreate !== false || pending || target.batch)) {
      throw new Error('Confirmation-only recovery is unavailable');
    }
    const importedNonce = priorAuthorizationNonceSha256 !== undefined || priorRecoveryNonceBase64 !== undefined;
    if ((allowCreate !== undefined && typeof allowCreate !== 'boolean')
      || (importedNonce && (!target.priorUpload?.sessionId || !target.priorUpload.ownerRevision || pending))) {
      throw new Error('Invalid managed recovery evidence');
    }
    if ((pending || importedNonce || allowCreate === false || target.onRecoveryState) && !native.prepareWithRecovery) {
      throw new Error('Managed capture recovery is unavailable on this adapter');
    }
    if (pending?.phase === 'session_create_unknown') {
      if (!pending.recordingId || (target.priorUpload && target.priorUpload.recordingId !== pending.recordingId)) {
        throw new Error('Conflicting pending upload identity');
      }
      target.priorUpload ??= { recordingId: pending.recordingId };
    } else if (pending && (pending.phase !== 'recording_create_unknown' || target.priorUpload)) {
      throw new Error('Invalid pending upload identity');
    }
    const signal = new AbortController();
    let operationId: string | undefined;
    let selected: ManagedSelection | undefined;
    let deadline: number | undefined;
    let expired: ActiveAuthorizationExpired | undefined;
    let cancelTask: Promise<void> | undefined;
    let completed = false;
    let providerRevision = 0;
    let preparationFailure: PrepareDiagnostic | undefined;
    const check = () => {
      if (disposed || signal.signal.aborted || config.signal.aborted || target.signal?.aborted) {
        throw new Error('Encrypted upload cancelled');
      }
    };
    const cancel = () => {
      signal.abort();
      if (operationId) cancelTask ??= Promise.resolve().then(() => native.cancel(operationId!));
      return cancelTask ?? Promise.resolve();
    };
    // Event callbacks must not create unhandled rejections; disposal awaits the same task.
    const abort = () => { void cancel().catch(() => {}); };
    let settle!: () => void;
    const settled = new Promise<void>(resolve => { settle = resolve; });
    const attempt = { cancel, settled };
    attempts.add(attempt);
    let subscription: { remove(): void } | undefined;
    try {
      config.signal.addEventListener('abort', abort, { once: true });
      target.signal?.addEventListener('abort', abort, { once: true });
      subscription = native.onCredentialsRequested(event => {
        if (!operationId || event.operationId !== operationId) return;
        void (async () => {
          try {
            check();
            const token = await config.getAccessToken(signal.signal);
            check();
            await native.resolveCredentials(event.requestId, token);
          } catch { await native.rejectCredentials(event.requestId).catch(() => {}); }
        })();
      });
      check();
      await recordings.syncEncryptedRecordingV2(device, recording, async context => {
        check();
        if (!context.operationId || (operationId && operationId !== context.operationId)) {
          throw new Error('Encrypted upload operation changed');
        }
        if (target.transport === 'local_wifi' && !context.capability.localWifiRawValueHex) {
          throw new Error('Local WiFi capability is missing');
        }
        operationId = context.operationId;
        const revision = ++providerRevision;
        preparationFailure = undefined;
        let prepared: string;
        try {
          const input = JSON.stringify({
            operationId,
            ...capture(device, context.recording, target),
            capability: { rawValueHex: context.capability.rawValueHex, flags: context.capability.flags,
              ...(target.transport === 'local_wifi' ? { localWifiRawValueHex: context.capability.localWifiRawValueHex } : {}) },
            ...(context.checkpoint === undefined ? {} : { checkpoint: {
              version: context.checkpoint.version, uploadSessionId: context.checkpoint.uploadSessionId,
              ownerRevision: context.checkpoint.ownerRevision, revision: context.checkpoint.revision,
              nextCiphertextOffset: context.checkpoint.nextCiphertextOffset, prefixSha256: context.checkpoint.prefixSha256,
              highestContiguousSequence: context.checkpoint.highestContiguousSequence,
              transportSessionId: context.checkpoint.transportSessionId, sinkRegistrationId: context.checkpoint.sinkRegistrationId,
              windowPackets: context.checkpoint.windowPackets, dataPayloadBytes: context.checkpoint.dataPayloadBytes,
            } }),
            ...(target.priorUpload === undefined ? {} : { priorJournalEntry: {
              recordingId: target.priorUpload.recordingId, sessionId: target.priorUpload.sessionId,
              ownerRevision: target.priorUpload.ownerRevision } }),
          });
          prepared = native.prepareWithRecovery
            ? await native.prepareWithRecovery(input, pending?.phase, target.onRecoveryState,
              { allowCreate, priorAuthorizationNonceSha256, priorRecoveryNonceBase64,
                ...(target.confirmationOnly ? { confirmationOnly: true } : {}),
                ...(target.transport === 'local_wifi' && target.batch?.recordings.length ? {
                  batch: { ...target.batch, recordings: target.batch.recordings.map(r => capture(device,r,target).recording) }
                } : {}),
                ...(target.onHandoverState ? { onHandoverState: target.onHandoverState } : {}) })
            : await native.prepare(input);
        } catch (error) {
          if (revision === providerRevision) preparationFailure = prepareDiagnostic(error);
          throw error;
        }
        const value: unknown = JSON.parse(prepared);
        check();
        const result = value as NonNullable<typeof selected>;
        if (!result || result.profile !== 'encrypted_upload_v2' ||
          !/^rec_[A-Za-z0-9_-]+$/.test(result.recordingId) ||
          !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(result.uploadSessionId) ||
          !Number.isSafeInteger(result.ownerRevision) || result.ownerRevision < 1 ||
          !result.materialRegistrationId || !['legacy_allowed', 'v2_preferred', 'v2_required'].includes(result.securityPolicy)) {
          throw new Error('Invalid encrypted upload backend response');
        }
        if (previous && (result.recordingId !== previous.recordingId ||
            (result.authorizationExpiresAt !== undefined &&
             (result.ownerRevision <= previous.ownerRevision || result.uploadSessionId === previous.sessionId)))) {
          throw Object.assign(new Error('Renewal did not select the authorized successor'), { code: 'BOTA_UPLOAD_IDENTITY_CONFLICT', operation: 'PrepareEncryptedUploadV2' });
        }
        deadline = undefined;
        if (result.authorizationExpiresAt !== undefined) {
          const endsAt = typeof result.authorizationExpiresAt === 'string' ? Date.parse(result.authorizationExpiresAt) : NaN;
          if (!Number.isFinite(endsAt)) throw new Error('Invalid upload authorization deadline');
          deadline = performance.now() + Math.max(0, endsAt - Date.now());
        }
        selected = result;
        return { profile: result.profile, uploadSessionId: result.uploadSessionId,
          ownerRevision: result.ownerRevision, securityPolicy: result.securityPolicy,
          materialRegistrationId: result.materialRegistrationId };
      }, progress => {
        if (signal.signal.aborted) return;
        target.onProgress?.(progress);
        // Both relay paths report a verified, persisted prefix. The generated
        // adapter uses 'transfer' and native adapters may use 'transferring'.
        const remaining = operationId && native.remainingRelayMs?.(operationId);
        if (deadline === undefined || (typeof remaining === 'number' ? remaining > 0 : performance.now() < deadline) ||
            !selected || !native.prepareWithRecovery ||
            signal.signal.aborted || progress.recordingUuid !== recording.uuid ||
            !['transfer', 'transferring'].includes(progress.phase) || progress.totalBytes !== recording.ciphertextLength ||
            !/^[1-9][0-9]{0,19}$/.test(progress.completedBytes) || BigInt(progress.completedBytes) >= BigInt(progress.totalBytes)) return;
        expired = new ActiveAuthorizationExpired({ recordingId: selected.recordingId,
          sessionId: selected.uploadSessionId, ownerRevision: selected.ownerRevision });
        abort();
      }, { signal: signal.signal, transport: target.transport });
      check();
      if (!operationId || !selected) throw new Error('Encrypted upload confirmation is missing');
      // The native sync only resolves after signed receipt/CONFIRM. Never infer this from HTTP 2xx.
      await native.complete(operationId);
      completed = true;
      return { recordingId: selected.recordingId };
    } catch (error) {
      if (expired && !disposed && !config.signal.aborted && !target.signal?.aborted &&
          (error as { code?: string } | null)?.code === 'operation_cancelled') throw expired;
      if (selected && operationId && !completed && !disposed && !config.signal.aborted &&
          !target.signal?.aborted && !signal.signal.aborted &&
          (error as { code?: string } | null)?.code === 'BOTA_UPLOAD_EXPIRED' &&
          (native.remainingRelayMs?.(operationId) ?? Infinity) <= 0) {
        throw new ActiveAuthorizationExpired({ recordingId: selected.recordingId,
          sessionId: selected.uploadSessionId, ownerRevision: selected.ownerRevision });
      }
      if (preparationFailure && isMaterialRejection(error)) {
        // Reuse the existing joined cancellation; cleanup errors must stay visible.
        await cancel();
        if (disposed || config.signal.aborted || target.signal?.aborted) throw new Error('Encrypted upload cancelled');
        throw preparationFailure;
      }
      throw error;
    } finally {
      // Native complete already releases the operation. A later bridge cancellation
      // failure must not turn confirmed device cleanup into a retryable sync failure.
      try { if (completed) signal.abort(); else await cancel(); }
      finally {
        attempts.delete(attempt);
        config.signal.removeEventListener('abort', abort);
        target.signal?.removeEventListener('abort', abort);
        subscription?.remove();
        settle();
      }
    }
  }
  const deliveryScope = (target: { deviceId: string; bindingGeneration: number }) => ({
    apiOrigin, apiBasePath: path, scopeKey: config.scopeKey, accountId: config.accountId,
    projectId: config.projectId, endUserId: config.endUserId, organizationId: config.organizationId ?? '',
    environment: config.environment, deviceId: target.deviceId, bindingGeneration: target.bindingGeneration,
  });
  const backend: EncryptedUploadV2Backend = {
    ...(native?.listOfflineDeliveries && native.resumeOfflineDelivery ? {
      supportsConfirmationOnly: native.supportsConfirmationOnly === true,
      supportsLocalWifiBatch: typeof native.downloadAcceptedBatch === 'function',
      supportsLocalWifiSequence: native.supportsLocalWifiSequence === true && typeof native.downloadAcceptedBatch === 'function',
      supportsLocalWifiAbandon: !!native.abandonOfflineDelivery,
      async canAbandonLocalWifiDelivery({deviceId, bindingGeneration, serialNumber, captureKey}) {
        if (disposed || config.signal.aborted || !native.abandonOfflineDelivery || !serialNumber ||
            !/^[0-9a-f]{64}$/.test(captureKey)) return false;
        const scope = deliveryScope({deviceId, bindingGeneration});
        const rows = await native.listOfflineDeliveries!(JSON.stringify(scope), config.signal);
        return !disposed && !config.signal.aborted && rows.some(row => {
          const {input, key} = JSON.parse(row);
          return key === captureKey && input.scope.serialNumber === serialNumber &&
            (input.recording.markersRequired === undefined || input.recording.markersRequired === false);
        });
      },
      async resumeLocalWifiDeliveries(target: { deviceId: string; serialNumber?: string; bindingGeneration: number; wake: boolean; abandonCaptureKey?: string; signal?: AbortSignal;
      shouldResume?: (captureKey: string) => Promise<boolean> }) {
        target = { ...target };
        const abandon = target.abandonCaptureKey;
        if (abandon !== undefined && (!native.abandonOfflineDelivery || !target.serialNumber || !target.wake ||
            !/^[0-9a-f]{64}$/.test(abandon))) throw new Error('Invalid cancellation scope');
        const scope = deliveryScope(target);
        const controller = new AbortController();
        let id: string | undefined;
        let settle!: () => void;
        const attempt = { settled: new Promise<void>(resolve => { settle = resolve; }),
          async cancel() { controller.abort(); if (id) await native.cancel!(id); } };
        const abort = () => { void attempt.cancel().catch(() => {}); };
        const check = () => {
          if (disposed || config.signal.aborted || target.signal?.aborted || controller.signal.aborted) {
            throw new Error('Encrypted upload cancelled');
          }
        };
        check();
        const subscription = native.onCredentialsRequested!(async event => {
          if (!id || event.operationId !== id) return;
          try {
            check();
            const token = await config.getAccessToken(controller.signal);
            check();
            if (event.operationId !== id) throw new Error('Upload owner changed');
            await native.resolveCredentials!(event.requestId, token);
          } catch { await native.rejectCredentials!(event.requestId).catch(() => {}); }
        });
        attempts.add(attempt);
        config.signal.addEventListener('abort', abort, { once: true });
        target.signal?.addEventListener('abort', abort, { once: true });
        try {
          const rows = await native.listOfflineDeliveries!(JSON.stringify(scope), controller.signal);
          const results = [];
          let failure: unknown;
          for (const row of rows) {
            check();
            const { input, key } = JSON.parse(row);
            if (target.serialNumber !== undefined && input.scope.serialNumber !== target.serialNumber) continue;
            if (abandon !== undefined && abandon !== key) continue;
            if (target.shouldResume && !await target.shouldResume(key)) continue;
            check();
            id = 'offline-wifi-' + (++nextDelivery);
            try {
              const request = JSON.stringify({ ...input, operationId: id });
              const state = abandon !== undefined
                ? await native.abandonOfflineDelivery!(request) : await native.resumeOfflineDelivery!(request, target.wake);
              results.push({ captureKey: key as string, uuid: input.recording.uuid as string, generation: input.recording.generation as number, state });
            } catch (error) { failure ??= error; }
            finally { id = undefined; }
          }
          check();
          if (failure && (!results.length || abandon !== undefined)) throw failure;
          return results;
        } finally {
          subscription.remove();
          config.signal.removeEventListener('abort', abort);
          target.signal?.removeEventListener('abort', abort);
          attempts.delete(attempt);
          settle();
        }
      },
    } : {}),
    async inspectRecovery(device, recording, target) {
      const check = () => {
        if (disposed || config.signal.aborted || target.signal?.aborted) throw new Error('Encrypted upload cancelled');
      };
      check();
      const result = await native?.inspectManagedRecovery?.(JSON.stringify(capture(device, recording, target)), target.signal ?? config.signal);
      check();
      return result;
    },
    async sync(device, recording, target) {
      device = { ...device };
      recording = { ...recording };
      target = { ...target, priorUpload: target.priorUpload && { ...target.priorUpload } };
      try {
        return await syncAttempt(device, recording, target);
      } catch (error) {
        if (!(error instanceof ActiveAuthorizationExpired) || disposed || config.signal.aborted || target.signal?.aborted) throw error;
        // One new grant per invocation. Never loop a slow BLE source back to
        // zero, manufacture a successor checkpoint, or replay a cloud create.
        return syncAttempt(device, recording, {
          ...target, priorUpload: error.owner, allowCreate: false,
          pendingCreate: undefined, priorAuthorizationNonceSha256: undefined, priorRecoveryNonceBase64: undefined,
        }, error.owner);
      }
    },
    async dispose() {
      disposed = true;
      const results = await Promise.allSettled([...attempts].map(async attempt => {
        try { await attempt.cancel(); } finally { await attempt.settled; }
      }));
      if (results.some(result => result.status === 'rejected')) throw new Error('Encrypted upload cancellation failed');
    },
  };
  return backend;
}
