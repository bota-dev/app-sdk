import { Buffer } from 'buffer';
import { downloadAcceptedBatch, type BatchAdmission } from './localWifiBatch';
import { markerDigest, markerSnapshotKey } from './markerHttps';
import { deliveryKey, resumeLocalWifiDelivery, type LocalWifiRecoveryResult } from './localWifiDelivery';
import { CHUNK_BYTES, RelayLease, uploadRelayParts } from './relayUpload';
import { readTransferCheckpoint, retireCheckpoint, type TransferOwner } from './transferCheckpoint';
import type { EncryptedUploadV2PendingCreate, EncryptedUploadV2RecoveryState } from '../encryptedUploadV2Backend';
import type { BotaUploadBackendAdapter } from '../runtimeAdapter';
import type {
  JsFilePort, JsHostContext, JsLifecyclePort, JsPersistencePort, JsValue, OpaqueHostHandle, RawJsCoreFactory,
} from './contracts';
import type { JsEncryptedUploadV2Material, JsEncryptedUploadV2MarkerDocument } from './encryptedUploadV2';
import { verifiedPrefix } from './contracts';
import { BotaJsHostError } from './executor';

export interface JsV2HttpRequest {
  readonly method: 'GET' | 'POST';
  readonly headers: Readonly<Record<string, string>>;
  readonly body?: string;
  /** The OS port hashes and sends this exact immutable slice, never a path from the server. */
  readonly fileRange?: { readonly handle: OpaqueHostHandle; readonly offset: string; readonly length: number };
  readonly redirect: 'error';
  readonly credentials: 'omit';
  readonly signal: AbortSignal;
}
export interface JsV2HttpResponse {
  readonly status: number;
  readonly url: string;
  readonly redirected?: boolean;
  readonly headers?: { get(name: string): string | null };
  readonly body?: { getReader(): {
    read(): Promise<{ done: boolean; value?: Uint8Array }>;
    cancel(): Promise<void>;
    releaseLock?(): void;
  } } | null;
  text(): Promise<string>;
}
/** The supplied transport must refuse redirects before forwarding credentials. */
export type JsV2Fetch = ((url: string, request: JsV2HttpRequest) => Promise<JsV2HttpResponse>) & {
  readonly supportsFileRange?: boolean;
};
export interface JsV2UploadTarget {
  readonly url: string;
  readonly method: 'PUT' | 'POST';
  readonly headers: Readonly<Record<string, string>>;
}
export interface JsEncryptedUploadV2BackendOptions {
  readonly core: Pick<RawJsCoreFactory, 'codec'>;
  readonly persistence: JsPersistencePort;
  readonly files: JsFilePort;
  readonly fetch: JsV2Fetch;
  /** Enable longer signed grants only on firmware qualified for renewable uploads. */
  readonly relayLease?: boolean;
  /** Internal preacceptance pilot. Requires a negotiated managed session. */
  readonly preacceptLocalWifiManifest?: boolean;
  readonly localWifiHandover?: boolean;
  /** Additionally allow a signed successor to prove an earlier BLE prefix. */
  readonly blePrefixResume?: boolean;
  /** Test builds only. Requires a paired device that verifies a Wi-Fi prefix on RESUME. */
  readonly wifiPrefixResume?: boolean;
  /** Send the complete file as the raw body with the granted method and headers. Refuse redirects and cookies. */
  readonly uploadFile: (target: JsV2UploadTarget, handle: OpaqueHostHandle, context: JsHostContext) => Promise<void>;
  readonly requestCredentials: (operationId: string, signal?: AbortSignal) => Promise<string>;
  readonly verifyWifiOff?: (operationId:string, grant:Uint8Array) => Promise<void>;
  readonly readNonce: (operationId: string, signal?: AbortSignal) => Promise<Uint8Array | string>;
  readonly context: (operationId: string, signal?: AbortSignal) => JsHostContext;
  readonly checkOperation?: (operationId: string) => void;
  readonly registerMaterial: (operationId: string, material: JsEncryptedUploadV2Material) => string;
  readonly unregisterMaterial: (registrationId: string) => void | Promise<void>;
  readonly signal?: AbortSignal;
  readonly checkScope?: () => void;
  readonly now?: () => number;
  readonly lifecycle?: Pick<JsLifecyclePort, 'waitForBlePoll'>;
  readonly wait?: (milliseconds: number, signal: AbortSignal) => Promise<void>;
}
export type JsEncryptedUploadV2Backend = Pick<BotaUploadBackendAdapter, 'prepare' | 'cancel' | 'complete' | 'prepareWithRecovery' | 'inspectManagedRecovery' | 'listOfflineDeliveries'> & {
  supportsConfirmationOnly: true;
  downloadAcceptedBatch(owner:BatchAdmission, context:JsHostContext):ReturnType<typeof downloadAcceptedBatch>;
  abandonOfflineDelivery(inputJSON: string): Promise<'stopped'>;
  resumeOfflineDelivery(inputJSON: string, wake: boolean, retire?: () => Promise<boolean>): Promise<LocalWifiRecoveryResult>;
  remainingRelayMs(operationId: string): number | undefined;
  drain(operationId: string): Promise<void>;
  dispose(): Promise<void>;
};

interface Input {
  operationId: string;
  scope: { apiOrigin: string; apiBasePath?: string; organizationId: string; deviceId: string; [key: string]: JsValue | undefined };
  recording: { markersRequired?: boolean; [key: string]: JsValue | undefined };
  [key: string]: unknown;
}
interface Entry { recordingId: string; sessionId?: string; ownerRevision?: number }
type Recovery = NonNullable<Parameters<NonNullable<BotaUploadBackendAdapter['prepareWithRecovery']>>[3]>;
interface Journal {
  localRecoveryParents?: Entry[];
  recoveryRoute?: { channel: string; localWifiRawValueHex?: string };
  entry?: Entry;
  phase: string;
  transport?: string;
  authorizationNonceSha256?: string;
  retainedAuthorizationExpired?: true;
  recoveryNonceBase64?: string;
  [key: string]: unknown;
}
interface Session { channel?: 'ble' | 'local_wifi'; session_id: string; owner_revision: number; policy: string; expires_at: string; state?: string }
interface Slot {
  readonly input: Input;
  readonly context: JsHostContext;
  readonly controller: AbortController;
  readonly key: string;
  readonly pending: Set<Promise<unknown>>;
  readonly cancellable: Set<AbortController>;
  readonly contexts: Map<number, Record<string, unknown>>;
  readonly ownerSignals: Map<AbortSignal, () => void>;
  readonly releaseScope: () => void;
  readonly cloudRecovery?: boolean;
  readonly pendingPhase?: EncryptedUploadV2PendingCreate['phase'];
  readonly onState?: (state: EncryptedUploadV2RecoveryState) => void | Promise<void>;
  recoveryState?: EncryptedUploadV2RecoveryState;
  batchLimit?: number;
  directSupported?: boolean;
  readonly parent?: Slot;
  children?: Slot[];
  readonly recovery?: Recovery;
  checkpointOwner?: { sessionId: string; ownerRevision: number };
  retainedBleOwner?: { sessionId: string; ownerRevision: number };
  wifiCheckpoint?: boolean;
  fullWifiCheckpoint?: boolean;
  historyOnly?: boolean;
  publishedStatus?: string;
  processing?: boolean;
  expectedSuccessor?: Entry;
  preparing: boolean;
  cancelled: boolean;
  work: Promise<string>;
  journal: Journal | null;
  entry?: Entry;
  session?: Session;
  registration?: string;
  authorization?: Uint8Array;
  receipt?: Uint8Array;
  receiptDelivered: boolean;
  receiptProvided: boolean;
  uploadCiphertext: boolean;
  needsManifest: boolean;
  externalTarget?: boolean;
  retryAcceptedAuthorization?: boolean;
  lease?: RelayLease;
  preaccept?: boolean;
  handover?: 'pending' | 'active';
  release?: Promise<void>;
  completion?: Promise<void>;
}

/** SDK-private ordinary JS IO over generated Rust managed-upload decisions. */
export function createJsEncryptedUploadV2Backend(options: JsEncryptedUploadV2BackendOptions): JsEncryptedUploadV2Backend {
  options = { ...options, preacceptLocalWifiManifest: options.preacceptLocalWifiManifest || options.localWifiHandover };
  const namespace = options.persistence.namespace;
  const canUseMarked = (slot: Slot) => !!slot.input.recording.markersRequired &&
    !!object(slot.input.capability).localWifiRawValueHex && !!options.checkScope && !!options.fetch.supportsFileRange;
  const requestsLease = (slot: Slot) => (options.relayLease === true || canUseMarked(slot)) &&
    slot.input.scope.apiBasePath?.startsWith('/dashboard/') === true;
  const slots = new Map<string, Slot>();
  const used = new Set<string>();
  const leases = new Map<string, Slot>();
  const now = options.now ?? Date.now;
  const wait = async (ms: number, signal: AbortSignal) => {
    if (signal.aborted) throw failure('BOTA_UPLOAD_CANCELLED');
    try {
      await (options.wait?.(ms, signal) ?? options.lifecycle?.waitForBlePoll?.(ms, signal) ?? delay(ms, signal));
    } catch (error) {
      if (!signal.aborted) throw error;
    }
    // Native cancellation can settle the pending timer successfully.
    if (signal.aborted) throw failure('BOTA_UPLOAD_CANCELLED');
  };
  let disposed = false;
  let disposal: Promise<void> | undefined;
  const checkScope = () => {
    if (disposed || options.signal?.aborted) throw failure('BOTA_UPLOAD_CANCELLED');
    if (options.persistence.namespace !== namespace) throw failure('BOTA_UPLOAD_IDENTITY_CONFLICT');
    options.checkScope?.();
  };
  const check = (slot: Slot, context?: JsHostContext) => {
    checkScope();
    if (slot.cancelled || slot.controller.signal.aborted || context?.signal.aborted || slots.get(slot.input.operationId) !== (slot.parent ?? slot) || slot.parent?.cancelled) {
      throw failure('BOTA_UPLOAD_CANCELLED');
    }
    if (context && context.operationId !== slot.input.operationId) throw failure('BOTA_UPLOAD_IDENTITY_CONFLICT');
    if (context && !slot.ownerSignals.has(context.signal)) {
      const abort = () => {
        slot.cancelled = true; slot.controller.abort();
        for (const request of slot.cancellable) request.abort();
      };
      slot.ownerSignals.set(context.signal, abort);
      context.signal.addEventListener('abort', abort, { once: true });
    }
    // A recovery slot has no physical connection. Its owner is the authenticated
    // account scope and validated capture journal, held exclusively until drain.
    if (!slot.cloudRecovery) options.checkOperation?.(slot.input.operationId);
  };
  const reduce = (input: Input, event: Record<string, unknown>): Record<string, any> => {
    const result = object(options.core.codec('reduceManagedUpload', { input, event } as unknown as JsValue));
    if (result.error) throw failure(object(result.error).code as string);
    return object(result.value);
  };
  const notify = async (slot: Slot, state: EncryptedUploadV2RecoveryState) => {
    check(slot);
    if (slot.recoveryState === state) return;
    await slot.onState?.(state);
    check(slot);
    slot.recoveryState = state;
  };
  // Pre-capability lookup uses the same Rust keys as the transfer host. A legacy
  // checkpoint is a routing hint. The transfer still verifies owner, prefix and file.
  const checkpoints = async (capture: Pick<Input, 'scope' | 'recording'>, context: JsHostContext) => {
    const local = { scope: namespace, serialNumber: capture.scope.serialNumber, recording: capture.recording } as JsValue;
    return readTransferCheckpoint(options.core, options.persistence, local, context);
  };
  const track = <T>(slot: Slot, promise: Promise<T>): Promise<T> => {
    slot.pending.add(promise);
    void promise.then(() => slot.pending.delete(promise), () => slot.pending.delete(promise));
    return promise;
  };
  // A drain may persist an already-dispatched create response after cancellation. It
  // retains the exact captured namespace and operation identity, with a fresh IO signal.
  const persistenceContext = (slot: Slot): JsHostContext => ({ ...slot.context, signal: new AbortController().signal });
  const persist = async (slot: Slot, record: Journal) => {
    if (options.persistence.namespace !== namespace) throw failure('BOTA_UPLOAD_IDENTITY_CONFLICT');
    const context = persistenceContext(slot);
    await options.persistence.save(slot.key, record as JsValue, context);
    const proof = await options.persistence.load(slot.key, context);
    if (canonical(proof) !== canonical(record)) throw failure('BOTA_UPLOAD_JOURNAL');
    slot.journal = record;
    slot.entry = record.entry ?? undefined;
  };
  const save = async (slot: Slot, entry: Entry | undefined, phase = 'ready', extra: Record<string, unknown> = {}) => {
    const record = reduce(slot.input, { type: 'SaveJournal', previous: slot.journal, entry: entry ?? null, phase, ...extra }).record;
    await persist(slot, record);
  };
  const remove = async (slot: Slot) => {
    if (options.persistence.namespace !== namespace) throw failure('BOTA_UPLOAD_IDENTITY_CONFLICT');
    const context = persistenceContext(slot);
    await options.persistence.remove(slot.key, context);
    if (await options.persistence.load(slot.key, context) !== null) throw failure('BOTA_UPLOAD_JOURNAL');
    slot.journal = null;
  };
  const rollback = async (slot: Slot, previous: Journal | null, entry?: Entry) => {
    const proof = await options.persistence.load(slot.key, persistenceContext(slot));
    const plan = reduce(slot.input, { type: 'RollbackRejectedCreate', record: proof, entry: entry ?? null });
    if (previous) await persist(slot, previous);
    else if (plan.remove) await remove(slot);
    else await save(slot, entry);
  };
  const http = async (slot: Slot, path: string, body?: string, {
    drain = false, preparedStatus, beforeDispatch, authorizationRejected, validateRenewal, parts, partialDelivery, offGrant, deliveryEof, returnEpoch, handoverRequest,
  }: {
    drain?: boolean;
    preparedStatus?: (status: number) => void;
    beforeDispatch?: () => Promise<void>;
    authorizationRejected?: () => Promise<void>;
    validateRenewal?: () => void;
    partialDelivery?: string;
    offGrant?: string;
    deliveryEof?: string;
    returnEpoch?: string;
    handoverRequest?: 'lease' | 'grant';
    parts?: { revision: number; range?: JsV2HttpRequest['fileRange']; writerEpoch?: string };
  } = {}): Promise<string> => {
    check(slot);
    const token = await options.requestCredentials(slot.input.operationId, slot.controller.signal);
    check(slot);
    if (typeof token !== 'string' || !/^[!-~]{1,16384}$/.test(token)) throw failure('BOTA_UPLOAD_INVALID_INPUT');
    const url = exactUrl(slot.input.scope.apiOrigin + path);
    const headers: Record<string, string> = { Authorization: `Bearer ${token}`, 'Content-Type': 'application/json', Accept: 'application/json' };
    if (slot.input.scope.organizationId) headers['X-Organization-Id'] = slot.input.scope.organizationId;
    if (requestsLease(slot)) headers['X-Bota-Upload-Lease'] = '1';
    // Lease discovery advertises client support. Only a negotiated device may request a new grant.
    if (handoverRequest === 'grant' || (handoverRequest === 'lease' && requestsLease(slot))) {
      headers['X-Bota-Wifi-Handover'] = '2';
    }
    if (returnEpoch) headers['X-Bota-Writer-Epoch'] = returnEpoch;
    if (deliveryEof) headers['X-Bota-Delivery-Eof'] = deliveryEof;
    if (offGrant) headers['X-Bota-Off-Grant'] = offGrant;
    if (partialDelivery) headers['X-Bota-Partial-Delivery'] = partialDelivery;
    if (parts) {
      headers['X-Bota-Owner-Revision'] = String(parts.revision);
      if (parts.writerEpoch !== undefined) headers['X-Bota-Writer-Epoch'] = parts.writerEpoch;
      if (parts.range) {
        headers['Content-Type'] = 'application/octet-stream';
        headers['X-Bota-Upload-Offset'] = parts.range.offset;
      }
    }
    await beforeDispatch?.();
    try { check(slot); } catch (error) {
      // No request left the host. Restore the exact pre-dispatch uncertainty.
      if (beforeDispatch) await authorizationRejected?.();
      throw error;
    }
    validateRenewal?.();
    const controller = new AbortController();
    const limits = reduce(slot.input, { type: 'Limits' });
    const stopDeadline = requestDeadline(controller, drain || parts?.range ? limits.drainTimeoutMs : limits.requestTimeoutMs,
      options.lifecycle);
    if (!drain) slot.cancellable.add(controller);
    const request = (async () => {
      try {
        const response = await options.fetch(url, { method: body === undefined && !parts?.range ? 'GET' : 'POST', headers,
          ...(parts?.range ? { fileRange: parts.range } : {}),
          ...(body === undefined ? {} : { body }), redirect: 'error', credentials: 'omit', signal: controller.signal });
        if (!drain) check(slot);
        if (response.redirected || response.url !== url || !Number.isInteger(response.status)) throw failure('BOTA_UPLOAD_INVALID_DOCUMENT');
        const text = await readBody(response, limits.responseBytes, controller.signal).catch(error => {
          // A truncated renewal response must not hide a known rejection.
          if (validateRenewal && response.status >= 400 && response.status <= 599) {
            throw new HttpFailure(response.status, false, false);
          }
          throw error;
        });
        if (!drain) check(slot);
        const policy = reduce(slot.input, { type: 'HttpResponse', status: response.status, responseJson: text });
        if (preparedStatus && policy.identityConflict) throw failure('BOTA_UPLOAD_IDENTITY_CONFLICT');
        preparedStatus?.(response.status);
        if (policy.authorizationRejected && authorizationRejected) {
          await authorizationRejected();
        }
        if (!policy.success) throw new HttpFailure(response.status, policy.stagingMissing, policy.recordingDeleted);
        return text;
      } catch (error) {
        if (!drain) check(slot);
        if (error instanceof BotaJsHostError || error instanceof HttpFailure) throw error;
        // Native adapters report our request deadline as cancellation. Only
        // caller cancellation or an explicit permanent failure stops retries.
        if (!controller.signal.aborted && error && typeof error === 'object') {
          const native = error as { code?: unknown; retryable?: unknown; reason?: unknown };
          if (native.code === 'cancelled') throw failure('BOTA_UPLOAD_CANCELLED');
          if (native.code === 'http_transport_failed' && native.retryable === false) {
            const reason = native.reason === 'tls' || native.reason === 'policy' || native.reason === 'file_read'
              ? native.reason : 'unknown';
            throw new BotaJsHostError('http_transport_failed', 'EncryptedUploadV2', false, undefined, reason);
          }
        }
        throw failure('BOTA_UPLOAD_TRANSPORT');
      } finally { stopDeadline(); slot.cancellable.delete(controller); }
    })();
    return track(slot, request);
  };
  const retry = async <T>(slot: Slot, body: () => Promise<T>, policy: 'standard' | 'stagingRenewal' = 'standard'): Promise<T> => {
    for (let attempt = 0; ; attempt++) {
      check(slot);
      try { const value = await body(); check(slot); return value; }
      catch (error) {
        check(slot);
        const plan = reduce(slot.input, { type: 'HttpPolicy', attempt, stagingRenewal: policy === 'stagingRenewal',
          status: error instanceof HttpFailure ? error.status : null,
          transportFailure: error instanceof BotaJsHostError && error.code === 'BOTA_UPLOAD_TRANSPORT' });
        if (!plan.retry) throw error;
        await wait(plan.waitMs, slot.controller.signal);
      }
    }
  };
  const nonce = async (slot: Slot): Promise<Uint8Array> => {
    check(slot);
    const result = await options.readNonce(slot.input.operationId, slot.controller.signal);
    check(slot);
    return typeof result === 'string' ? new Uint8Array(Buffer.from(result, 'hex')) : result.slice();
  };
  const sessionPath = (slot: Slot, entry = slot.entry) => {
    if (!entry?.sessionId) throw failure('BOTA_UPLOAD_STATE');
    return `${slot.input.scope.apiBasePath ?? '/v1'}/recordings/${entry.recordingId}/encrypted-upload-v2/sessions/${entry.sessionId}`;
  };
  const createSession = async (slot: Slot): Promise<string> => {
    const bytes = await nonce(slot);
    try {
      const previous = { ...slot.entry! };
      const journal = slot.journal;
      const plan = reduce(slot.input, { type: 'CreateSession', entry: previous, nonce: Array.from(bytes) });
      const response = await http(slot, plan.path, plan.bodyJSON, {
        drain: true, handoverRequest: 'lease', beforeDispatch: () => save(slot, previous, 'session_create_unknown'),
        authorizationRejected: () => rollback(slot, journal, previous),
      });
      const digest = reduce(slot.input, { type: 'NonceHash', nonce: Array.from(bytes) }).sha256;
      const committed = reduce(slot.input, { type: 'AcceptPointer', recordingId: previous.recordingId,
        responseJson: response }).entry;
      await save(slot, committed, 'ready', { authorizationNonceSha256: digest });
      return response;
    } finally { bytes.fill(0); }
  };
  const createRecording = async (slot: Slot, plan: { path: string; bodyJSON: string }) => {
    const previous = slot.journal;
    const text = await http(slot, plan.path, plan.bodyJSON, {
      drain: true, beforeDispatch: () => save(slot, undefined, 'recording_create_unknown'),
      authorizationRejected: () => rollback(slot, previous),
    });
    const entry = reduce(slot.input, { type: 'AcceptRecording', responseJson: text }).entry;
    await save(slot, entry);
  };
  const statusOf = (slot: Slot, entry: Entry) => retry(slot, () => http(slot, sessionPath(slot, entry), undefined, { handoverRequest: 'lease' }));
  // The first prepare is read-only. Only an explicit challenge can trigger
  // the nonce-bearing request, which may atomically create the recording and owner.
  const directRecord = async (slot:Slot, request:JsValue) => {
    const key = slot.key+'/direct';
    const record = {namespace,scope:namespace,entry:slot.entry! as unknown as JsValue,request};
    await options.persistence.save(key,record,slot.context);
    const saved = await options.persistence.load(key,slot.context);
    check(slot);
    if (canonical(record)!==canonical(saved)) throw failure('BOTA_UPLOAD_JOURNAL');
  };
  const retireDirect = async (slot:Slot,row:Record<string,any>) => {
    const key=slot.key+'/direct', context=persistenceContext(slot);
    check(slot);
    if (row.namespace!==namespace || (row.scope!==undefined && row.scope!==namespace) ||
        options.persistence.namespace!==namespace || canonical(await options.persistence.load(key,context))!==canonical(row)) {
      throw failure('BOTA_UPLOAD_IDENTITY_CONFLICT');
    }
    check(slot);
    await options.persistence.remove(key,context);
    if (await options.persistence.load(key,context)!==null) throw failure('BOTA_UPLOAD_JOURNAL');
  };
  const directStatus = async (slot:Slot, request:Record<string,any>, send=false) => {
    const path = sessionPath(slot)+'/delivery/direct';
    const get = async () => JSON.parse(await http(slot,path));
    let result;
    if (send) {
      try { result=JSON.parse(await http(slot,path,JSON.stringify(request))); }
      catch (error) {
        check(slot);
        if (error instanceof HttpFailure && error.status<500) throw error;
        result=await get();
      }
    } else result=await get();
    if (!send && result?.state==='absent') return result;
    if (result?.request_id!==request.request_id ||
        !['pending','expired','device','returning','phone','published','needs_reconciliation'].includes(result.state)) throw failure('BOTA_UPLOAD_IDENTITY_CONFLICT');
    if (result.can_resume_with_eof !== undefined) {
      if (result.can_resume_with_eof !== true || result.state !== 'needs_reconciliation' ||
          !slot.input.recording.markersRequired || result.profile !== 'encrypted_upload_v2' ||
          result.session_id !== slot.entry?.sessionId || result.recording_id !== slot.entry?.recordingId ||
          result.owner_revision !== slot.entry?.ownerRevision || typeof result.writer_epoch !== 'string' ||
          !/^[1-9][0-9]{0,18}$/.test(result.writer_epoch)) throw failure('BOTA_UPLOAD_IDENTITY_CONFLICT');
    }
    if (result.can_reauthorize_ble !== undefined && (
        result.can_reauthorize_ble !== true || result.can_resume_with_eof !== true ||
        !/^[0-9a-f]{32}$/.test(request.request_id) || !/^[0-9a-f]{32}$/.test(request.delivery_id) ||
        !/^[0-9a-f]{64}$/.test(request.descriptor_sha256) || result.descriptor_sha256 !== request.descriptor_sha256 ||
        result.delivery_id !== request.delivery_id)) throw failure('BOTA_UPLOAD_IDENTITY_CONFLICT');
    if (result.state === 'phone' && slot.input.recording.markersRequired && (
        result.marked_ble_return !== true || result.profile !== 'encrypted_upload_v2' ||
        result.recording_id !== slot.entry?.recordingId || result.session_id === slot.entry?.sessionId ||
        !Number.isSafeInteger(result.owner_revision) || result.owner_revision <= slot.entry!.ownerRevision! ||
        typeof result.writer_epoch !== 'string' || !/^[1-9][0-9]{0,18}$/.test(result.writer_epoch))) {
      throw failure('BOTA_UPLOAD_IDENTITY_CONFLICT');
    }
    if (result.state==='published') {
      const source=slot.entry!, marked=slot.input.recording.markersRequired===true;
      const digest=(v:unknown)=>typeof v==='string' && /^[a-f0-9]{64}$/.test(v) && !/^0+$/.test(v);
      if (result.recording_id!==source.recordingId || result.source_session_id!==source.sessionId ||
          result.source_owner_revision!==source.ownerRevision || result.profile!=='encrypted_upload_v2' ||
          !Number.isSafeInteger(result.owner_revision) || !digest(result.completion_receipt_sha256) ||
          (marked ? (result.owner_revision!==source.ownerRevision || result.session_id!==source.sessionId || !digest(result.marker_receipt_sha256))
            : (result.owner_revision<=source.ownerRevision! || result.session_id===source.sessionId ||
              !/^[a-f0-9]{8}-(?:[a-f0-9]{4}-){3}[a-f0-9]{12}$/.test(result.session_id)))) throw failure('BOTA_UPLOAD_IDENTITY_CONFLICT');
    }
    return result;
  };
  // A truncated byte sequence cannot prove completion. Only a server-fenced
  // marked return may replace it. A full but invalid EOF must fail verification.
  const missingMarkedEof = (eof: JsValue | undefined) => eof == null ||
    (Array.isArray(eof) && eof.length < 128 && wireBytes(eof).length < 128);
  const retireMarkerSnapshot = async (slot:Slot, key:string, stored:Record<string,any>, context:JsHostContext) => {
    const markerKey = key.replace(/delivery$/, 'marker-snapshot');
    const raw = await options.persistence.load(markerKey, context);
    check(slot);
    if (raw === null) return;
    const snapshot = object(raw);
    const delivery = object(stored.delivery);
    const accepted = object(delivery.acceptance);
    if (snapshot.deliveryId !== accepted.delivery_id || canonical(snapshot.identity) !== canonical(accepted.identity) ||
        (snapshot.scope !== undefined && snapshot.scope !== namespace)) throw failure('BOTA_UPLOAD_IDENTITY_CONFLICT');
    const replay = openMarkerSnapshot(options.core, object(delivery.config).prepare, snapshot);
    replay.free();
    const path = markerSnapshotKey(localIdentity(slot.input).journalKey, accepted.delivery_id);
    for (let i = 0; i < replay.count; i++) {
      check(slot);
      const handle = await options.files.open(path+'/'+i,'file',context);
      check(slot);
      if (handle.kind !== 'file' || handle.scope !== namespace || handle.id === stored.sinkId) throw failure('BOTA_UPLOAD_IDENTITY_CONFLICT');
      await options.files.remove(handle,context);
    }
    // Legacy snapshots have no scope field. Recheck the scoped parent and exact row before removal.
    if (canonical(await options.persistence.load(key,context)) !== canonical(stored) ||
        canonical(await options.persistence.load(markerKey,context)) !== canonical(snapshot)) throw failure('BOTA_UPLOAD_IDENTITY_CONFLICT');
    check(slot);
    await retireCheckpoint(options.persistence, markerKey, context);
  };
  // Retire only the superseded delivery metadata. Keep the verified bytes and
  // their checkpoint available for a separately negotiated BLE proposal.
  const retirePartial = async (slot:Slot,source:Entry,markedReturn=false) => {
    const key=deliveryKey(localIdentity(slot.input).journalKey);
    const context=persistenceContext(slot);
    const stored=await options.persistence.load(key,context);
    check(slot);
    if (!stored) return;
    const row=object(stored), delivery=object(row.delivery), identity=object(object(delivery.acceptance).identity);
    if (identity.session_id!==source.sessionId || identity.owner_revision!==source.ownerRevision ||
        row.namespace!==namespace || row.scope!==namespace || row.phase ||
        (markedReturn ? !missingMarkedEof(delivery.eof) : delivery.eof)) throw failure('BOTA_UPLOAD_IDENTITY_CONFLICT');
    if (markedReturn) await retireMarkerSnapshot(slot, key, row, context);
    const handover=key.replace(/delivery$/, 'handover');
    const previous=await options.persistence.load(handover,context);
    check(slot);
    if (previous) {
      const grant=object(previous);
      if (grant.namespace!==namespace || grant.scope!==namespace || grant.sinkId!==row.sinkId) throw failure('BOTA_UPLOAD_IDENTITY_CONFLICT');
      await retireCheckpoint(options.persistence,handover,context,grant);
    }
    check(slot);
    await retireCheckpoint(options.persistence,key,context,row);
  };
  // An expired marked grant is a locator only. The returned BLE owner gets
  // new signed authorities and cannot claim the direct writer's cloud offset.
  const checkMarkedReturn = (stored: JsValue, request: Record<string,any>) => {
    const row = object(stored), delivery = object(row.delivery), acceptance = object(delivery.acceptance);
    if (row.namespace !== namespace || row.scope !== namespace || !row.sinkId || row.phase || !missingMarkedEof(delivery.eof) ||
        acceptance.delivery_id !== request.delivery_id || acceptance.state !== 'accepted' ||
        canonical(acceptance.identity) !== canonical(request.identity)) throw failure('BOTA_UPLOAD_IDENTITY_CONFLICT');
  };
  const restoreDirect = async (slot:Slot):Promise<string|undefined> => {
    if (!slot.entry?.sessionId || !slot.journal || !['local_wifi','ble'].includes(slot.journal.transport??'')) return;
    const key = slot.key+'/direct', saved = await options.persistence.load(key,slot.context);
    check(slot);
    if (saved===null) return;
    const row = object(saved), parent=slot.entry;
    if (row.namespace!==namespace || row.entry?.recordingId!==parent.recordingId) throw failure('BOTA_UPLOAD_IDENTITY_CONFLICT');
    if (slot.journal.transport==='ble') {
      if (object(slot.input.capability).localWifiRawValueHex || !slot.journal.authorizationNonceSha256 ||
          !slot.journal.localRecoveryParents?.some(source=>canonical(source)===canonical(row.entry)) ||
          row.request?.identity?.session_id!==row.entry.sessionId || row.request.identity.owner_revision!==row.entry.ownerRevision) {
        throw failure('BOTA_UPLOAD_IDENTITY_CONFLICT');
      }
      const text=await statusOf(slot,parent);
      reduce(slot.input,{type:'ReconciledAuthorization',entry:parent,expectedChannel:'ble',
        expectedNonceSha256:slot.journal.authorizationNonceSha256,responseJson:text});
      await slot.recovery?.onDirectReturned?.();
      await retirePartial(slot,row.entry,slot.input.recording.markersRequired === true);
      await indexCapture(slot,true);
      await retireDirect(slot,row);
      return text;
    }
    if (row.entry.sessionId!==parent.sessionId && row.entry.ownerRevision<parent.ownerRevision!) {
      await retireDirect(slot,row);
      return;
    }
    if (canonical(row.entry)!==canonical(parent) || row.request?.identity?.session_id!==parent.sessionId ||
        row.request.identity.owner_revision!==parent.ownerRevision) throw failure('BOTA_UPLOAD_IDENTITY_CONFLICT');
    const status=await directStatus(slot,row.request);
    if (status.state==='absent' || status.state==='expired') {
      await retireDirect(slot,row);
      return;
    }
    const marked = slot.input.recording.markersRequired === true;
    if (status.state==='published' || (status.state==='needs_reconciliation' && !status.can_reauthorize_ble)) {
      throw failure('BOTA_UPLOAD_PENDING');
    }
    if (status.state==='device') throw failure('BOTA_UPLOAD_DIRECT_OWNER');
    if (status.state==='pending') throw failure('BOTA_UPLOAD_PENDING');
    const channel=object(slot.input.capability).localWifiRawValueHex ? 'local_wifi' : 'ble';
    const prior=slot.journal.recoveryNonceBase64;
    if (prior && channel!==(slot.journal.recoveryRoute?.channel ?? 'local_wifi')) throw failure('BOTA_UPLOAD_WIFI_CONFIRMATION_REQUIRED');
    if (status.state==='phone' && !prior) throw failure('BOTA_UPLOAD_IDENTITY_CONFLICT');
    if (marked) {
      if (channel !== 'ble' || !slot.recovery?.directReturnKey || !options.verifyWifiOff ||
          !(status.can_reauthorize_ble || (status.state === 'phone' && prior && status.marked_ble_return))) {
        throw failure('BOTA_UPLOAD_WIFI_CONFIRMATION_REQUIRED');
      }
      const delivery = await options.persistence.load(deliveryKey(localIdentity(slot.input).journalKey),slot.context);
      check(slot);
      if (!delivery) throw failure('BOTA_UPLOAD_WIFI_CONFIRMATION_REQUIRED');
      checkMarkedReturn(delivery,row.request);
      if (status.state !== 'phone') {
        try { await options.verifyWifiOff(slot.input.operationId,Buffer.from(row.request.request_id,'hex')); }
        catch { check(slot); throw failure('BOTA_UPLOAD_WIFI_CONFIRMATION_REQUIRED'); }
        check(slot);
      }
    }
    const bytes=prior ? Buffer.from(prior,'base64') : await nonce(slot);
    try {
      const plan=reduce(slot.input,{type:'RecoverSession',entry:parent,nonce:Array.from(bytes),expired:false,
        sourceChannel:'local_wifi',replay:!!prior,replayRoute:slot.journal.recoveryRoute});
      await save(slot,parent,'ready',{transport:'local_wifi',recoveryNonceBase64:plan.recoveryNonceBase64,recoveryRoute:plan.recoveryRoute});
      const body = { request_id:row.request.request_id, auth_nonce_base64:plan.recoveryNonceBase64,
        ...(marked ? {action:'reauthorize_marked_ble',off:true,writer_epoch:status.writer_epoch,
          descriptor_sha256:row.request.descriptor_sha256,delivery_id:row.request.delivery_id}
          : {action:'return',channel,return_id:status.return_id}) };
      const reply=JSON.parse(await retry(slot,()=>http(slot,sessionPath(slot)+'/delivery/direct',
        JSON.stringify(body),{drain:true})));
      if (reply?.state!=='phone' || reply.request_id!==row.request.request_id || (marked &&
          (reply.marked_ble_return!==true || reply.writer_epoch!==status.writer_epoch || reply.recording_id!==parent.recordingId ||
          (status.state==='phone' && (reply.session_id!==status.session_id || reply.owner_revision!==status.owner_revision))))) {
        throw failure('BOTA_UPLOAD_IDENTITY_CONFLICT');
      }
      const {profile,session_id,owner_revision}=reply;
      const successor=reduce(slot.input,{type:'AcceptRecovery',parent,visited:[parent.sessionId],
        responseJson:JSON.stringify({profile,session_id,owner_revision})}).entry as Entry;
      const text=await statusOf(slot,successor);
      const proof=reduce(slot.input,{type:'ReconciledAuthorization',entry:successor,expectedChannel:channel,
        expectedNonceSha256:plan.nonceSha256,responseJson:text});
      await save(slot,successor,'ready',{transport:proof.channel,authorizationNonceSha256:plan.nonceSha256,recoveredFrom:parent});
      await slot.recovery?.onDirectReturned?.();
      if (channel==='ble') {
        await retirePartial(slot,parent,marked);
        await indexCapture(slot,true);
      }
      await retireDirect(slot,row);
      return text;
    } finally { bytes.fill(0); }
  };

  const prepareCapture = async (slot: Slot, first: Record<string, any>): Promise<string> => {
    await notify(slot, 'reconciling');
    const previous = slot.entry;
    const journal = slot.journal;
    const request = async (plan: Record<string, any>, dispatch: boolean) => {
      let status = 0;
      const preparedStatus = (value: number) => { status = value; };
      let text: string;
      try {
        text = dispatch
          ? await http(slot, plan.path, plan.bodyJSON, { preparedStatus, handoverRequest: 'lease', drain: true,
              beforeDispatch: () => save(slot, previous, previous ? 'session_create_unknown' : 'recording_create_unknown'),
              authorizationRejected: () => rollback(slot, journal, previous) })
          : await retry(slot, () => http(slot, plan.path, plan.bodyJSON, { preparedStatus, handoverRequest: 'lease' }));
      } catch (error) {
        if (!(error instanceof HttpFailure && error.recordingDeleted)) throw error;
        check(slot);
        await save(slot, previous, 'recording_deleted');
        throw failure('BOTA_UPLOAD_RECORDING_DELETED');
      }
      const proof = reduce(slot.input, { type: 'Prepared', previous: previous ?? null, status,
        recovering: !!journal?.recoveryNonceBase64, allowCreate: plan.allowCreate,
        checkpointSessionId: slot.checkpointOwner?.sessionId, checkpointOwnerRevision: slot.checkpointOwner?.ownerRevision,
        nonceSha256: plan.nonceSha256, responseJson: text });
      return { text, proof };
    };
    let result = await request(first, false);
    if (result.proof.needsNonce) {
      const bytes = await nonce(slot);
      try { result = await request(preparePlan(slot, bytes), true); }
      finally { bytes.fill(0); }
    }
    const { text, proof } = result;
    const entry = proof.entry as Entry;
    const same = previous?.sessionId === entry.sessionId;
    if (same && journal?.transport && journal.transport !== proof.channel) throw failure('BOTA_UPLOAD_IDENTITY_CONFLICT');
    if (same && journal?.authorizationNonceSha256 && journal.authorizationNonceSha256 !== proof.nonceSha256) {
      throw failure('BOTA_UPLOAD_IDENTITY_CONFLICT');
    }
    if (proof.expectedSuccessor) {
      // Replay the original request before attributing a local prefix to the child.
      slot.expectedSuccessor = proof.expectedSuccessor;
      const parent = await statusOf(slot, previous!);
      const old = reduce(slot.input, { type: 'ReconciledAuthorization', entry: previous, responseJson: parent,
        replayParent: true, expectedNonceSha256: journal?.authorizationNonceSha256 });
      await save(slot, previous, 'ready', { transport: old.channel, authorizationNonceSha256: old.nonceSha256,
        recoveryNonceBase64: journal!.recoveryNonceBase64, recoveryRoute: journal!.recoveryRoute });
      return restore(slot, parent);
    }
    // Only the authenticated prepare response can establish that the old
    // BLE owner is still current. A lost response with a child must replay.
    const rejectedSwitch = proof.activeMarkedBleParent === true && journal?.recoveryRoute?.channel === 'local_wifi';
    const replay = same && !proof.published && !proof.processing && !rejectedSwitch;
    await save(slot, entry, 'ready', { transport: proof.channel, authorizationNonceSha256: proof.nonceSha256,
      recoveryNonceBase64: replay ? journal?.recoveryNonceBase64 : undefined,
      recoveryRoute: replay ? journal?.recoveryRoute : undefined });
    slot.processing = proof.processing;
    if (proof.created || proof.processing || proof.published) return text;
    return restore(slot, text);
  };
  const preparePlan = (slot: Slot, bytes?: Uint8Array) => reduce(slot.input, {
    type: 'PreparePlan', previous: slot.entry ?? null, allowCreate: slot.recovery?.allowCreate !== false,
    hasCheckpoint: !!slot.checkpointOwner, nonce: bytes && Array.from(bytes),
  });
  const awaitPublished = async (slot: Slot): Promise<string> => {
    const limits = reduce(slot.input, { type: 'Limits' });
    for (let poll = 0; poll < limits.maximumPolls; poll++) {
      const text = await statusOf(slot, slot.entry!);
      const proof = reduce(slot.input, { type: 'ReconciledAuthorization', entry: slot.entry, responseJson: text,
        expectedChannel: slot.journal?.transport, expectedNonceSha256: slot.journal?.authorizationNonceSha256 });
      if (proof.published) return text;
      if (!proof.processing) throw failure('BOTA_UPLOAD_STATE');
      await wait(2000, slot.controller.signal);
    }
    throw failure('BOTA_UPLOAD_PENDING');
  };
  const restore = async (slot: Slot, status: string): Promise<string> => {
    const visited: string[] = [];
    let text = status;
    const limits = reduce(slot.input, { type: 'Limits' });
    for (let hop = 0; hop <= limits.maximumRecoveryHops; hop++) {
      if (!slot.entry?.sessionId) throw failure('BOTA_UPLOAD_STATE');
      const parent = { ...slot.entry };
      // A newer remote revision alone cannot rebind a Wi-Fi checkpoint. Stop
      // before another rotation. A pending parent replay can still prove the
      // missing link. BLE-only replacement restarts after device admission.
      const checkpoint = slot.checkpointOwner;
      if (checkpoint && !slot.expectedSuccessor
          && (slot.wifiCheckpoint || slot.journal?.transport === 'local_wifi' || object(slot.input.capability).localWifiRawValueHex)
          && ![parent, ...(slot.journal?.localRecoveryParents ?? [])].some(owner =>
            owner.sessionId === checkpoint.sessionId && owner.ownerRevision === checkpoint.ownerRevision)) {
        throw failure('BOTA_UPLOAD_IDENTITY_CONFLICT');
      }
      let partialDelivery: string | undefined, offGrant: string | undefined;
      if ((slot.input.recording.markersRequired ? (canUseMarked(slot) || !!options.verifyWifiOff) : options.localWifiHandover) &&
          slot.journal?.transport === 'local_wifi') {
        const local = localIdentity(slot.input);
        const stored = await options.persistence.load(deliveryKey(local.journalKey), slot.context);
        check(slot);
        if (!stored) {
          const remote = await discoverOffer(slot, text);
          check(slot);
          if (remote) {
            if (remote.state === 'pending_confirmation' || remote.state === 'await_publication') return awaitPublished(slot);
            if (remote.state !== 'needs_device' || !object(slot.input.capability).localWifiRawValueHex) {
              throw failure('BOTA_UPLOAD_WIFI_CONFIRMATION_REQUIRED');
            }
            if ('id' in remote) partialDelivery = remote.id;
          }
        } else {
          const row = object(stored);
          const delivery = object(row.delivery);
          const accepted = object(delivery.acceptance);
          const identity = object(accepted.identity);
          if (row.namespace !== namespace || row.scope !== namespace) throw failure('BOTA_UPLOAD_IDENTITY_CONFLICT');
          if (identity.session_id === parent.sessionId && identity.owner_revision === parent.ownerRevision) {
            if (delivery.eof) {
              // A local EOF may precede a crash or a lost submission response. Reconcile
              // this publication before reading another nonce or touching the device.
              const state = await deliver(slot, true);
              check(slot);
              if (state === 'pending_confirmation' || state === 'await_publication') return awaitPublished(slot);
              throw failure('BOTA_UPLOAD_PENDING');
            }
            if (row.phase ||
                !/^[a-f0-9]{32}$/.test(accepted.delivery_id)) throw failure('BOTA_UPLOAD_WIFI_CONFIRMATION_REQUIRED');
            if (!slot.expectedSuccessor && !slot.journal?.recoveryNonceBase64 &&
                (delivery.local_bytes === slot.input.recording.ciphertextLength || slot.fullWifiCheckpoint)) {
              if (!object(slot.input.capability).localWifiRawValueHex) throw failure('BOTA_UPLOAD_WIFI_CONFIRMATION_REQUIRED');
              const key = deliveryKey(local.journalKey).replace(/delivery$/, 'handover');
              const saved = await options.persistence.load(key, slot.context);
              check(slot);
              if (saved) {
                const prior = object(saved);
                if (prior.namespace !== namespace || prior.scope !== namespace || !row.sinkId || prior.sinkId !== row.sinkId ||
                    !Array.isArray(prior.grantId) || prior.grantId.length !== 16) throw failure('BOTA_UPLOAD_IDENTITY_CONFLICT');
                slot.historyOnly = true;
                return text;
              }
            }
            partialDelivery = accepted.delivery_id;
            if (!object(slot.input.capability).localWifiRawValueHex) {
              const key = deliveryKey(local.journalKey).replace(/delivery$/, 'handover');
              const saved = await options.persistence.load(key,slot.context);
              check(slot);
              if (!saved || !options.verifyWifiOff) throw failure('BOTA_UPLOAD_WIFI_CONFIRMATION_REQUIRED');
              const prior = object(saved);
              if (prior.namespace!==namespace || prior.scope!==namespace || !row.sinkId || prior.sinkId!==row.sinkId ||
                  !Array.isArray(prior.grantId) || prior.grantId.length!==16) throw failure('BOTA_UPLOAD_IDENTITY_CONFLICT');
              const grant=wireBytes(prior.grantId);
              const remote=object(JSON.parse(await http(slot,sessionPath(slot)+'/delivery')));
              const replay=remote.state==='cancelled' && !!slot.expectedSuccessor && !!slot.journal?.recoveryNonceBase64 &&
                slot.journal.recoveryRoute?.channel==='ble';
              if ((!replay && remote.state!=='accepted') || remote.delivery_id!==partialDelivery || remote.committed_bytes!=='0' ||
                  canonical(remote.identity)!==canonical(identity)) throw failure('BOTA_UPLOAD_WIFI_CONFIRMATION_REQUIRED');
              check(slot);
              try { await options.verifyWifiOff(slot.input.operationId,grant); }
              catch { check(slot); throw failure('BOTA_UPLOAD_WIFI_CONFIRMATION_REQUIRED'); }
              check(slot);
              offGrant=Buffer.from(grant).toString('hex');
            }
          }
        }
      }
      visited.push(parent.sessionId!);
      let next = reduce(slot.input, { type: 'RestoreDecision', entry: parent, responseJson: text,
        retainedAuthorizationRejected: !!partialDelivery || slot.journal?.retainedAuthorizationExpired === true,
        nowMs: String(now()), authorizationNonceSha256: slot.journal?.authorizationNonceSha256 ?? null,
        recoveryNonceBase64: slot.journal?.recoveryNonceBase64 ?? null, nonce: null, hop });
      let bytes: Uint8Array | undefined;
      try {
        if (next.checkNonce) {
          bytes = next.nonce ? Uint8Array.from(next.nonce) : await nonce(slot);
          next = reduce(slot.input, { type: 'RestoreDecision', entry: parent, responseJson: text,
            retainedAuthorizationRejected: !!partialDelivery || slot.journal?.retainedAuthorizationExpired === true,
            nowMs: String(now()), authorizationNonceSha256: slot.journal?.authorizationNonceSha256 ?? null,
            recoveryNonceBase64: slot.journal?.recoveryNonceBase64 ?? null, nonce: Array.from(bytes), hop });
        }
        if (!next.recover) {
          if (slot.expectedSuccessor) throw failure('BOTA_UPLOAD_IDENTITY_CONFLICT');
          slot.retryAcceptedAuthorization = next.retryAcceptedAuthorization === true;
          return text;
        }
        const plan = reduce(slot.input, { type: 'RecoverSession', entry: parent, nonce: Array.from(bytes!), expired: next.expired,
          sourceChannel: slot.journal?.transport, replay: !!slot.journal?.recoveryNonceBase64, replayRoute: slot.journal?.recoveryRoute });
        const expectedChannel = plan.recoveryRoute?.channel ?? slot.journal?.transport;
        await save(slot, parent, 'ready', { recoveryNonceBase64: plan.recoveryNonceBase64, recoveryRoute: plan.recoveryRoute });
        const response = await retry(slot, () => http(slot, plan.path, plan.bodyJSON, { drain: true, partialDelivery, offGrant, handoverRequest: 'lease' }));
        const successor = reduce(slot.input, { type: 'AcceptRecovery', parent, responseJson: response, visited }).entry as Entry;
        if (slot.expectedSuccessor && canonical(slot.expectedSuccessor) !== canonical(successor)) {
          throw failure('BOTA_UPLOAD_IDENTITY_CONFLICT');
        }
        // Recovery may return a child created by a concurrent caller. Prove the
        // child and the exact persisted nonce before saving a checkpoint lineage.
        text = await statusOf(slot, successor);
        const proof = reduce(slot.input, { type: 'ReconciledAuthorization', entry: successor, expectedChannel,
          expectedNonceSha256: plan.nonceSha256, responseJson: text });
        await save(slot, successor, 'ready', { transport: slot.journal?.transport ? proof.channel : undefined,
          authorizationNonceSha256: plan.nonceSha256, recoveredFrom: parent });
        if (offGrant && proof.channel==='ble') {
          await retirePartial(slot,parent);
          await indexCapture(slot,true);
        }
        slot.processing = proof.processing;
        slot.expectedSuccessor = undefined;
      } finally { bytes?.fill(0); }
    }
    throw failure('BOTA_UPLOAD_EXPIRED');
  };
  const manifest = async (slot: Slot, bytes: Uint8Array, evidence: JsValue, context: JsHostContext) => {
    check(slot, context);
    const plan = reduce(slot.input, { type: 'Manifest', entry: slot.entry, bytes: Array.from(bytes),
      evidence: mapEvidence(evidence), needed: slot.needsManifest });
    if (!plan.skip) {
      await http(slot, plan.path, plan.bodyJSON);
      check(slot, context);
      slot.uploadCiphertext = false; slot.needsManifest = false;
    }
  };
  const transferOwner = (slot: Slot, flags?: number): TransferOwner | undefined => {
    if (!slot.journal?.transport || !slot.session?.channel) return undefined;
    const parents = slot.journal.localRecoveryParents ?? [];
    const previous = slot.checkpointOwner ? parents.find(p => p.sessionId === slot.checkpointOwner!.sessionId
      && p.ownerRevision === slot.checkpointOwner!.ownerRevision) : parents[parents.length - 1];
    const prefixResume = slot.lease && (flags === undefined ? options.blePrefixResume === true : !!(flags & 1));
    const ble = slot.retainedBleOwner;
    const verifiedBle = prefixResume && slot.session.channel === 'ble' && ble && previous?.ownerRevision
      && ble.ownerRevision < previous.ownerRevision
      && parents.some(p => p.sessionId === ble.sessionId && p.ownerRevision === ble.ownerRevision);
    return { transport: slot.session.channel, published: slot.session.state === 'published',
      ...(slot.historyOnly ? { recoveryOnly: 'history' as const } :
        slot.recovery?.confirmationOnly ? { recoveryOnly: 'confirmation' as const } : {}),
      ...(prefixResume ? { blePrefixResume: true } : {}),
      ...(slot.lease && (flags === undefined ? options.wifiPrefixResume === true : !!(flags & 2)) && slot.session.channel === 'ble'
        && slot.wifiCheckpoint && previous ? { wifiPrefixResume: true } : {}),
      ...(verifiedBle ? { previousBleOwner: ble } : {}),
      ...(previous?.sessionId && previous.ownerRevision
        ? { previousOwner: { sessionId: previous.sessionId, ownerRevision: previous.ownerRevision } } : {}) };
  };
  // Index only immutable public capture metadata and capability bytes. No credentials or paths.
  const indexKey = 'managed-encrypted-v2/offline-deliveries-v1';
  let indexWork: Promise<void> = Promise.resolve();
  const readIndex = async (context: JsHostContext) => {
    checkScope();
    const rows = await options.persistence.load(indexKey, context);
    checkScope();
    if (rows !== null && !Array.isArray(rows)) throw failure('BOTA_UPLOAD_JOURNAL');
    return (rows ?? []).map(row => object(row));
  };
  const indexCapture = (slot: Slot, remove: boolean, offer?: JsValue) => {
    const update = indexWork.then(async () => {
      check(slot);
      const context = persistenceContext(slot);
      const rows = await readIndex(context);
      const keep = rows.filter(row => row.key !== slot.key);
      if (remove && keep.length === rows.length) return;
      if (!remove) {
        const { scope, recording, capability } = slot.input;
        keep.push({ key: slot.key, scope, recording, capability, offer } as unknown as Record<string, JsValue>);
      }
      check(slot);
      await options.persistence.save(indexKey, keep, context);
      check(slot);
      if (canonical(await readIndex(context)) !== canonical(keep)) throw failure('BOTA_UPLOAD_JOURNAL');
    });
    indexWork = update.catch(() => {});
    return update;
  };
  // The server may have committed the offer just before the app was killed.
  // A verified response can identify the existing task. It cannot prove EOF.
  const discoverOffer = async (slot: Slot, original?: string) => {
    if ((!options.localWifiHandover && !canUseMarked(slot)) || !slot.entry?.sessionId) return;
    await indexWork;
    check(slot);
    const row = (await readIndex(slot.context)).find(item => item.key === slot.key);
    check(slot);
    const current = original ?? await statusOf(slot, slot.entry);
    check(slot);
    let session;
    try { session = object(JSON.parse(current)); } catch { throw failure('BOTA_UPLOAD_INVALID_DOCUMENT'); }
    const indexed = row?.offer ? object(row.offer) : undefined;
    const matched = indexed?.session_id === slot.entry.sessionId && indexed?.owner_revision === slot.entry.ownerRevision;
    if (!matched && session.offline_delivery_accepted !== true) return;
    if (!matched && (session.ciphertext_sha256 !== slot.input.recording.ciphertextSha256 ||
        String(session.ciphertext_length) !== slot.input.recording.ciphertextLength ||
        (session.markers_required ?? false) !== (slot.input.recording.markersRequired ?? false))) {
      throw failure('BOTA_UPLOAD_IDENTITY_CONFLICT');
    }
    if (session.session_id !== slot.entry.sessionId || session.owner_revision !== slot.entry.ownerRevision ||
        session.channel !== 'local_wifi' || !/^[a-f0-9]{64}$/.test(session.authorization_sha256) ||
        (matched && session.authorization_sha256 !== indexed!.authorization_sha256)) {
      throw failure('BOTA_UPLOAD_IDENTITY_CONFLICT');
    }
    // Only an explicit negative status allows the ordinary same-session admission path.
    if (session.offline_delivery_accepted === false) return { state: 'needs_device' } as const;
    const text = await http(slot, sessionPath(slot) + '/delivery');
    check(slot);
    let remote;
    try { remote = object(JSON.parse(text)); } catch { throw failure('BOTA_UPLOAD_INVALID_DOCUMENT'); }
    const identity = object(remote.identity);
    if ((matched && canonical(identity) !== canonical(indexed!)) ||
        identity.session_id !== slot.entry.sessionId || identity.owner_revision !== slot.entry.ownerRevision ||
        identity.authorization_sha256 !== session.authorization_sha256 ||
        !/^[a-f0-9]{64}$/.test(identity.manifest_sha256) || typeof remote.delivery_id !== 'string' ||
        !/^(?!0{32}$)[a-f0-9]{32}$/.test(remote.delivery_id)) throw failure('BOTA_UPLOAD_IDENTITY_CONFLICT');
    // Only a scoped session plus matching cloud acceptance can reconstruct an absent index.
    // Never manufacture local download progress or EOF from this response.
    if (!matched && !row && ['accepted','ready','processing','published'].includes(remote.state) &&
        typeof remote.committed_bytes === 'string' && /^(0|[1-9][0-9]{0,15})$/.test(remote.committed_bytes) &&
        BigInt(remote.committed_bytes) <= BigInt(String(slot.input.recording.ciphertextLength))) {
      await indexCapture(slot, false, {session_id:identity.session_id,owner_revision:identity.owner_revision,
        authorization_sha256:identity.authorization_sha256,manifest_sha256:identity.manifest_sha256});
      check(slot);
    }
    if (remote.state === 'cancelled' || remote.state === 'revoked') return { state: 'stopped' } as const;
    if (remote.state === 'accepted' && remote.committed_bytes === '0') {
      return { state: 'needs_device', id: remote.delivery_id as string } as const;
    }
    if (remote.committed_bytes === slot.input.recording.ciphertextLength) {
      if (remote.state === 'published') return { state: 'pending_confirmation' } as const;
      if (remote.state === 'ready' || remote.state === 'processing') return { state: 'await_publication' } as const;
    }
    // Prior cloud writes require the original evidence, never a replacement owner.
    throw failure('BOTA_UPLOAD_PENDING');
  };
  const inspectCiphertext = async (slot: Slot, sink: OpaqueHostHandle, expected: string, context: JsHostContext) => {
    const files = options.files;
    const checkLength = async () => {
      const length = files.durableLength
        ? await files.durableLength(sink, context)
        : (await files.metadata(sink, context)).durableUnits;
      check(slot, context);
      if (length !== expected) throw failure('BOTA_UPLOAD_IDENTITY_CONFLICT');
    };
    await checkLength();
    // Check actual storage after any credential or URL renewal. Reusing the last
    // window's digest would miss a source replacement between transfer and PUT.
    let proof: { length: string; sha256: JsValue };
    if (files.inspectPrefix) {
      const native = await files.inspectPrefix(sink, expected, context);
      check(slot, context);
      if (native?.durableUnits !== expected) throw failure('BOTA_UPLOAD_IDENTITY_CONFLICT');
      try { proof = verifiedPrefix(native, expected); }
      catch { throw failure('BOTA_UPLOAD_INVALID_DOCUMENT'); }
    } else {
      const hashId = `${slot.input.operationId}:managed-source`;
      options.core.codec('hasherNew', { decoderId: hashId });
      try {
        const size = BigInt(expected);
        for (let offset = 0n; offset < size;) {
          check(slot, context);
          const maximum = Number(size - offset > 65536n ? 65536n : size - offset);
          const bytes = await options.files.read(sink, offset.toString(), maximum, context);
          check(slot, context);
          if (!(bytes instanceof Uint8Array) || bytes.length !== maximum) throw failure('BOTA_UPLOAD_INVALID_DOCUMENT');
          try { options.core.codec('hasherUpdate', { decoderId: hashId, bytes: Array.from(bytes) }); }
          finally { bytes.fill(0); }
          offset += BigInt(maximum);
        }
        const snapshot = object(options.core.codec('hasherSnapshot', { decoderId: hashId }));
        if (snapshot.length !== expected || !Array.isArray(snapshot.sha256)) throw failure('BOTA_UPLOAD_INVALID_DOCUMENT');
        proof = { length: expected, sha256: snapshot.sha256 };
      } finally { options.core.codec('hasherFree', { decoderId: hashId }); }
    }
    await checkLength();
    return proof;
  };
  const receiptPolicy = (slot: Slot, receipt: Uint8Array, original?: Uint8Array) =>
    reduce(slot.input, { type: 'DeliveryReceipt', receipt: Array.from(receipt),
      original: original && Array.from(original), nowMs: now() });

  const currentReceipt = async (slot: Slot, status: string, evidence: ReturnType<typeof mapEvidence>,
    original: Uint8Array, context: JsHostContext) => {
    const { expired, marked } = receiptPolicy(slot, original);
    if (!expired) return original;
    if (slot.session?.channel !== 'local_wifi' || !preparePlan(slot).path) throw failure('BOTA_UPLOAD_WIFI_CONFIRMATION_REQUIRED');
    const prior = object(JSON.parse(status));
    const request = {original_sha256:prior.completion_receipt_sha256,owner_revision:slot.entry?.ownerRevision};
    const result = await retry(slot, () => http(slot,sessionPath(slot)+'/delivery/receipts',JSON.stringify(request)));
    check(slot,context);
    const reply = object(JSON.parse(result));
    if (reply.session_id !== slot.entry?.sessionId || reply.owner_revision !== request.owner_revision ||
        reply.original_sha256 !== request.original_sha256 || marked !== !!reply.marker_completion_receipt_base64 ||
        marked !== !!reply.marker_completion_receipt_sha256) throw failure('BOTA_UPLOAD_IDENTITY_CONFLICT');
    const responseJson = JSON.stringify({...prior, completion_receipt_base64:reply.completion_receipt_base64,
      completion_receipt_sha256:reply.completion_receipt_sha256,
      marker_completion_receipt_base64:reply.marker_completion_receipt_base64,
      marker_completion_receipt_sha256:reply.marker_completion_receipt_sha256});
    const checked = reduce(slot.input,{type:'Finalize',entry:slot.entry,responseJson,
      expectedChannel:slot.session.channel,evidence});
    if (!checked.published) throw failure('BOTA_UPLOAD_IDENTITY_CONFLICT');
    const renewed = Uint8Array.from(checked.receipt);
    receiptPolicy(slot, renewed, original);
    return renewed;
  };

  const material = (slot: Slot): JsEncryptedUploadV2Material => ({
    recordingId: slot.entry!.recordingId,
    ...(slot.recovery?.batch && slot.preaccept && slot.batchLimit && slot.batchLimit>=2 && !slot.parent ? { batch: {
      count: Math.min(slot.batchLimit-1,slot.recovery.batch.recordings.length),
      firstMarked: slot.recovery.batch.recordings.findIndex(item => item.markersRequired === true),
      download: (owner: BatchAdmission, context: JsHostContext) => backend.downloadAcceptedBatch(owner, context),
      async prepare(index: number) {
        check(slot);
        const batch = slot.recovery!.batch!;
        const recording = batch.recordings[index]!;
        if (!recording || index !== (slot.children?.length ?? 0)) throw failure('BOTA_UPLOAD_INVALID_INPUT');
        const child = reserve(JSON.stringify({scope:slot.input.scope, recording, operationId:slot.input.operationId,
          capability:slot.input.capability}), false, {parent:slot, recovery:{allowCreate:!batch.resumeOnly?.[index]}, onState: state => batch.onState(index,state)});
        child.work = prepareSlot(child);
        const response = JSON.parse(await child.work);
        check(child);
        if (!child.preaccept || child.batchLimit!==slot.batchLimit || child.session?.channel !== 'local_wifi' || !child.entry?.ownerRevision)
          throw failure('BOTA_UPLOAD_STATE');
        const {profile, uploadSessionId, ownerRevision, securityPolicy} = response;
        return {recording, material:material(child), decision:{profile, uploadSessionId, ownerRevision, securityPolicy,
          materialRegistrationId:'batch/'+index}, progress:(completed:string,total:string)=>batch.onProgress?.(index,completed,total),
          accepted:()=>batch.onAccepted(index), stored:()=>batch.onStored(index)};
      },
    }} : {}),
    transfer: transferOwner(slot),
    ...(slot.lease ? {negotiatePrefix: (flags:number) => transferOwner(slot,flags)} : {}),
    ...(slot.preaccept ? { localWifiDelivery: {
      now,
      ...(slot.directSupported ? { async releaseDirect(value:JsValue,context:JsHostContext) {
        check(slot,context);
        const request=object(value);
        if (slot.handover!=='active' || !slot.preaccept || !slot.entry ||
            (!!slot.input.recording.markersRequired !== !!request.descriptor_sha256) ||
            request.identity?.session_id!==slot.entry.sessionId || request.identity?.owner_revision!==slot.entry.ownerRevision ||
            request.reader_released!==true || request.action!=='release') throw failure('BOTA_UPLOAD_IDENTITY_CONFLICT');
        await directRecord(slot,value);
        const status=await directStatus(slot,request,true);
        check(slot,context);
        if (status.state!=='device' && status.state!=='pending') throw failure('BOTA_UPLOAD_PENDING');
        (slot.parent??slot).recovery?.onDirectTransfer?.(status.state);
      }} : {}),
      ...(canUseMarked(slot) ? {
        async markedControlGrant(sessionId:string,digest:JsValue,context:JsHostContext) {
          check(slot,context);
          const bytes = await nonce(slot);
          try {
            const plan = reduce(slot.input,{type:'LocalControlGrant',sessionId,nonce:Array.from(bytes),publishedWifi:false});
            const result = await http(slot,sessionPath(slot)+'/marked-control-grant',JSON.stringify({
              ...JSON.parse(plan.bodyJSON),owner_revision:slot.entry!.ownerRevision,
              authorization_sha256:Buffer.from(wireBytes(digest)).toString('hex'),
            }), { handoverRequest: 'grant' });
            check(slot,context);
            return result;
          } finally { bytes.fill(0); }
        },
      } : options.localWifiHandover ? {
        async handoverGrant(sessionId: string, digest: JsValue, context: JsHostContext) {
          check(slot, context);
          const bytes = await nonce(slot);
          try {
            const plan = reduce(slot.input, { type: 'LocalControlGrant', sessionId, nonce: Array.from(bytes), publishedWifi: false });
            if (!plan.path.endsWith('/local-wifi/control-grant')) throw failure('BOTA_UPLOAD_INVALID_INPUT');
            const response = await http(slot, plan.path.replace(/control-grant$/, 'handover-grant'), JSON.stringify({
              ...JSON.parse(plan.bodyJSON), handover_version: 1, upload_session_uuid: slot.entry!.sessionId,
              recording_uuid: slot.input.recording.uuid, recording_generation: slot.input.recording.generation,
              owner_revision: slot.entry!.ownerRevision, authorization_sha256: Buffer.from(wireBytes(digest)).toString('hex'),
            }), { handoverRequest: 'grant' });
            check(slot, context);
            return response;
          } finally { bytes.fill(0); }
        },
      } : {}),
      ...(canUseMarked(slot) || options.localWifiHandover ? {
        admissionRemainingMs() { return slot.lease?.remaining() ?? 0; },
        onDispatch() { slot.handover = 'pending'; slot.recovery?.onHandoverState?.('pending'); },
        onActive() { slot.handover = 'active'; slot.recovery?.onHandoverState?.('active'); },
      } : {}),
      async accept(request: JsValue, context: JsHostContext, marked?:{descriptor:Uint8Array;controlEnvelope:string}) {
        check(slot, context);
        const identity = object(object(request).identity);
        if (identity.session_id !== slot.entry!.sessionId || identity.owner_revision !== slot.entry!.ownerRevision) {
          throw failure('BOTA_UPLOAD_IDENTITY_CONFLICT');
        }
        if (!slot.lease || slot.lease.remaining() <= 0) throw failure('BOTA_UPLOAD_EXPIRED');
        if (!!marked !== !!slot.input.recording.markersRequired || (marked && slot.authorization?.length !== 864)) {
          throw failure('BOTA_UPLOAD_IDENTITY_CONFLICT');
        }
        if (options.localWifiHandover || marked) await indexCapture(slot, false, identity);
        check(slot, context);
        const path = sessionPath(slot) + (marked ? '/preaccept-marked-manifest' : '/preaccept-manifest');
        const body = marked ? {...object(request),descriptor_base64:Buffer.from(marked.descriptor).toString('base64'),
          control_envelope_base64:marked.controlEnvelope,
          bundle_authorization_sha256:markerDigest(options.core,slot.authorization!,context.operationId).toString('hex')} : request;
        let response: string;
        try { response = await http(slot, path, JSON.stringify(body), marked ? { handoverRequest: 'grant' } : {}); }
        catch (error) {
          check(slot, context);
          const unknown = error instanceof BotaJsHostError && error.code === 'BOTA_UPLOAD_TRANSPORT'
            || error instanceof HttpFailure && (error.status === 408 || error.status >= 500);
          if (!unknown) throw error;
          // A response can be lost after commit. Only a matching acceptance can unblock OPEN.
          response = await retry(slot, () => http(slot, path));
        }
        check(slot, context);
        if (slot.lease.remaining() <= 0) throw failure('BOTA_UPLOAD_EXPIRED');
        try { return JSON.parse(response) as JsValue; }
        catch { throw failure('BOTA_UPLOAD_INVALID_DOCUMENT'); }
      },
    } } : {}),
    ...(slot.lease ? {
      async onDurableProgress(bytes: string, context: JsHostContext) {
        check(slot, context);
        if (slot.handover) return;
        if (slot.session!.channel === 'local_wifi') {
          await slot.lease!.flush('device', Number(bytes));
        } else slot.lease!.device(Number(bytes));
        check(slot, context);
      },
    } : {}),
    async authorization(context) { check(slot, context); return slot.authorization!.slice(); },
    ...(slot.retryAcceptedAuthorization ? {
      async retainedAuthorizationExpired(context: JsHostContext) {
        check(slot, context);
        if (!slot.retryAcceptedAuthorization || !slot.entry?.sessionId) return;
        slot.retryAcceptedAuthorization = false;
        const record = reduce(slot.input, { type: 'MarkRetainedAuthorizationExpired',
          record: slot.journal, entry: slot.entry }).record;
        await track(slot, persist(slot, record));
      },
    } : {}),
    async localWifiRecovery(checkpoint, context) {
      check(slot, context);
      return reduce(slot.input, { type: 'LocalWifiRecovery', record: slot.journal, checkpoint }).recovery;
    },
    async localWifiControlGrant(sessionId, context) {
      check(slot, context);
      const bytes = await nonce(slot);
      try {
        const plan = reduce(slot.input, { type: 'LocalControlGrant', sessionId, nonce: Array.from(bytes),
          publishedWifi: slot.session?.state === 'published' && slot.session.channel === 'local_wifi' });
        const response = await http(slot, plan.path, plan.bodyJSON);
        check(slot, context); return response;
      } finally { bytes.fill(0); }
    },
    async reconcileStaging(bytes, evidence, context) {
      check(slot, context); reduce(slot.input, { type: 'VerifyEvidence', evidence: mapEvidence(evidence) });
      if (!slot.uploadCiphertext) return false;
      if (slot.handover === 'active') {
        const state = await deliver(slot, true);
        check(slot, context);
        if (state !== 'await_publication' && state !== 'pending_confirmation') throw failure('BOTA_UPLOAD_PENDING');
        slot.uploadCiphertext = false;
        slot.needsManifest = false;
        return false;
      }
      await slot.lease?.flush('device', Number(object(evidence).ciphertext_length));
      // An external manifest can be accepted before the object is present.
      if (slot.externalTarget) return true;
      try { await retry(slot, () => manifest(slot, bytes, evidence, context)); return false; }
      catch (error) { if (error instanceof HttpFailure && error.stagingMissing) return true; throw error; }
    },
    async stageCiphertext(sink, evidence, context) {
      check(slot, context); reduce(slot.input, { type: 'VerifyEvidence', evidence: mapEvidence(evidence) });
      if (!slot.uploadCiphertext) return;
      if (sink.scope !== namespace || sink.kind !== 'file') throw failure('BOTA_UPLOAD_IDENTITY_CONFLICT');
      // Only renew the target. An uncertain file upload needs manifest reconciliation.
      const stagingRequest = () => {
        check(slot, context);
        return reduce(slot.input, { type: 'StagingRequest', entry: slot.entry, evidence: mapEvidence(evidence),
          expiresAt: slot.session!.expires_at, nowMs: String(now()) });
      };
      const length = Number(object(evidence).ciphertext_length);
      const parts = slot.lease && options.fetch.supportsFileRange === true && length > CHUNK_BYTES && length <= 512 * CHUNK_BYTES;
      const text = parts ? undefined : await retry(slot, () => {
        const plan = stagingRequest();
        // Credential refresh can outlive the session.
        return http(slot, plan.path, plan.bodyJSON, { validateRenewal: stagingRequest });
      }, 'stagingRenewal');
      const target = text === undefined ? undefined : reduce(slot.input, { type: 'Staging', responseJson: text, genericTarget: slot.externalTarget, expiresAt: slot.session!.expires_at, nowMs: String(now()) });
      if (target) exactUrl(target.url);
      check(slot, context);
      const proof = await inspectCiphertext(slot, sink, String(object(evidence).ciphertext_length), context);
      reduce(slot.input, { type: 'VerifyEvidence', evidence: { ...mapEvidence(evidence),
        ciphertextLength: proof.length, ciphertextSha256: proof.sha256 } });
      stagingRequest(); // Recheck expiry after hashing the file.
      if (parts) {
        const revision = slot.session!.owner_revision;
        await uploadRelayParts(slot.session!.session_id, length, (offset, count, restore) => retry(slot, () =>
          http(slot, sessionPath(slot) + (restore ? '/parts/restore' : '/parts'), restore ? '{"action":"restore"}' : undefined, {
            parts: { revision, ...(offset === undefined ? {} : { range: { handle: sink, offset: String(offset), length: count! } }) },
            validateRenewal: stagingRequest,
          })), offset => slot.lease!.flush('cloud', offset));
      } else {
        await track(slot, options.uploadFile(target as JsV2UploadTarget, sink, context));
        await slot.lease?.flush('cloud', length);
      }
      check(slot, context);
    },
    async submitManifest(bytes, evidence, context) { await retry(slot, () => manifest(slot, bytes, evidence, context)); },
    ...(slot.input.recording.markersRequired ? {
      async submitMarkers(documents: readonly JsEncryptedUploadV2MarkerDocument[], evidence: JsValue, context: JsHostContext) {
        check(slot, context);
        if (slot.session?.state === 'published' || slot.handover === 'active') return;
        const plan = reduce(slot.input, { type: 'MarkerBatch', entry: slot.entry, evidence: mapEvidence(evidence), count: documents.length });
        const encoded: string[] = [];
        for (let index = 0; index < documents.length; index++) {
          check(slot, context);
          const document = documents[index]!;
          if (document.index !== index || document.count !== documents.length || document.handle.scope !== namespace) {
            throw failure('BOTA_UPLOAD_IDENTITY_CONFLICT');
          }
          const proof = await options.files.metadata(document.handle, context);
          const bytes = await options.files.read(document.handle, '0', 403, context);
          if (!(bytes instanceof Uint8Array)) throw failure('BOTA_UPLOAD_INVALID_DOCUMENT');
          try {
            const value = reduce(slot.input, { type: 'MarkerDocument', index, count: documents.length,
              bytes: Array.from(bytes), expectedSha256: Array.from(wireBytes(document.sha256)), durableLength: proof.durableUnits });
            encoded.push(value.base64);
          } finally { bytes.fill(0); }
        }
        await retry(slot, () => http(slot, plan.path, JSON.stringify({ owner_revision: plan.ownerRevision,
          seal_base64: encoded[0], pages_base64: encoded.slice(1) })));
        check(slot, context);
      },
    } : {}),
    async finalize(evidence, context) {
      check(slot, context);
      const limits = reduce(slot.input, { type: 'Limits' });
      for (let poll = 0; poll < limits.maximumPolls; poll++) {
        const text = slot.publishedStatus ?? await statusOf(slot, slot.entry!);
        const decision = reduce(slot.input, { type: 'Finalize', entry: slot.entry, responseJson: text,
          expectedChannel: slot.session?.channel, evidence: mapEvidence(evidence) });
        check(slot, context);
        if (decision.published) {
          await notify(slot, 'awaiting_device_confirmation');
          check(slot, context);
          slot.receipt?.fill(0);
          slot.receipt = undefined;
          slot.receiptProvided = false;
          slot.receipt = await currentReceipt(slot,text,mapEvidence(evidence),Uint8Array.from(decision.receipt),context);
          check(slot,context);
          return;
        }
        await wait(decision.waitMs, slot.controller.signal);
      }
      throw failure('BOTA_UPLOAD_PENDING');
    },
    async completionReceipt(evidence, context) {
      check(slot, context); reduce(slot.input, { type: 'VerifyEvidence', evidence: mapEvidence(evidence) });
      if (!slot.receipt) throw failure('BOTA_UPLOAD_STATE');
      // A queued BLE handoff may cross the expiry boundary after finalization.
      if (receiptPolicy(slot, slot.receipt).expired) throw failure('BOTA_UPLOAD_WIFI_CONFIRMATION_REQUIRED');
      slot.receiptProvided = true; return slot.receipt.slice();
    },
    async confirmed(context) {
      check(slot, context);
      if (!slot.receiptProvided) throw failure('BOTA_UPLOAD_STATE');
      slot.receiptDelivered = true;
      // The verified CONFIRM handoff outlives the transport owner's terminal signal.
      for (const [signal, listener] of slot.ownerSignals) signal.removeEventListener('abort', listener);
      slot.ownerSignals.clear();
    },
    uploadContext: {
      async challenge(attemptId, bytes, context) {
        check(slot, context);
        const plan = reduce(slot.input, { type: 'ContextCreate', nonce: Array.from(bytes) });
        const text = await retry(slot, () => http(slot, plan.path, plan.bodyJSON));
        const initial = reduce(slot.input, { type: 'ContextInitial', responseJson: text });
        check(slot, context);
        slot.contexts.set(attemptId, initial.initial);
        return Uint8Array.from(initial.challenge);
      },
      async result(attemptId, proof, context) {
        check(slot, context);
        const initial = slot.contexts.get(attemptId);
        if (!initial) throw failure('BOTA_UPLOAD_STATE');
        const plan = reduce(slot.input, { type: 'ContextProof', initial, proof: Array.from(proof) });
        let text = await retry(slot, () => http(slot, plan.path, plan.bodyJSON));
        const limits = reduce(slot.input, { type: 'Limits' });
        for (let poll = 0; poll <= limits.contextMaximumPolls; poll++) {
          const decision = reduce(slot.input, { type: 'ContextResult', initial, responseJson: text });
          check(slot, context);
          if (decision.complete) { slot.contexts.delete(attemptId); return Uint8Array.from(decision.result); }
          if (poll === limits.contextMaximumPolls) break;
          await wait(decision.waitMs, slot.controller.signal);
          text = await retry(slot, () => http(slot, plan.path.replace(/\/proof$/, '')));
        }
        throw failure('BOTA_UPLOAD_PENDING');
      },
    },
    async cancel() { await cancelSlot(slot); },
  });
  const release = (slot: Slot): Promise<void> => {
    return slot.release ??= (async () => {
      try {
        for (const child of slot.children ?? []) await cancelSlot(child);
        if (slot.registration) await options.unregisterMaterial(slot.registration);
      } finally {
        slot.registration = undefined;
        slot.authorization?.fill(0); slot.receipt?.fill(0); slot.contexts.clear(); slot.releaseScope();
        for (const [signal, listener] of slot.ownerSignals) signal.removeEventListener('abort', listener);
        slot.ownerSignals.clear();
        if (slots.get(slot.input.operationId) === slot) slots.delete(slot.input.operationId);
        if (leases.get(slot.key) === slot) leases.delete(slot.key);
      }
    })();
  };
  const cancelSlot = async (slot: Slot) => {
    slot.cancelled = true; slot.controller.abort();
    for (const controller of slot.cancellable) controller.abort();
    await drainSlot(slot);
    if (!slot.preparing) await release(slot);
  };
  const drainSlot = async (slot: Slot) => {
    // Pending work may schedule its durable commit after the HTTP promise settles.
    await slot.work.catch(() => {});
    await slot.completion?.catch(() => {});
    while (slot.pending.size) await Promise.allSettled([...slot.pending]);
  };
  const prepareSlot = async (slot: Slot): Promise<string> => {
    try {
      check(slot);
      const saved = await options.persistence.load(slot.key, slot.context);
      check(slot);
      const inspection = reduce(slot.input, { type: 'Inspect', record: saved, pendingPhase: slot.pendingPhase ?? null });
      slot.journal = inspection.record;
      slot.entry = inspection.entry ?? undefined;
      // An imported native journal is a one-time seed. Never replace a newer
      // managed owner or replay stale app evidence on subsequent starts.
      if (!slot.journal && (slot.entry || slot.pendingPhase)) {
        await save(slot, slot.entry, slot.pendingPhase ?? 'ready', {
          authorizationNonceSha256: slot.recovery?.priorAuthorizationNonceSha256,
          recoveryNonceBase64: slot.recovery?.priorRecoveryNonceBase64 });
      } else if (saved !== null && canonical(saved) !== canonical(slot.journal)) {
        await persist(slot, slot.journal!);
      }
      let response: string;
      let restoring = true;
      const dashboard = !!preparePlan(slot).path;
      if (slot.recovery?.directReturnKey && (!dashboard || slot.key !== 'managed-encrypted-v2/'+slot.recovery.directReturnKey ||
          slot.recovery.allowCreate !== false)) throw failure('BOTA_UPLOAD_IDENTITY_CONFLICT');
      if (slot.recovery?.confirmationOnly) {
        if (!dashboard || slot.recovery.allowCreate !== false || slot.recovery.batch || slot.recovery.directReturnKey ||
            !slot.entry?.sessionId || slot.journal?.transport !== 'local_wifi' || slot.journal.recoveryNonceBase64 ||
            !object(slot.input.capability).localWifiRawValueHex) throw failure('BOTA_UPLOAD_WIFI_CONFIRMATION_REQUIRED');
        response = await statusOf(slot, slot.entry);
        const proof = reduce(slot.input, { type: 'ReconciledAuthorization', entry: slot.entry,
          expectedChannel: 'local_wifi', expectedNonceSha256: slot.journal.authorizationNonceSha256, responseJson: response });
        if (!proof.published) throw failure('BOTA_UPLOAD_PENDING');
      } else if (dashboard) {
        const local = await checkpoints(slot.input, slot.context);
        check(slot);
        if (local?.transport === 'local_wifi') {
          slot.wifiCheckpoint = true;
          slot.fullWifiCheckpoint = local.checkpoint.next_ciphertext_offset === slot.input.recording.ciphertextLength;
          slot.checkpointOwner = reduce(slot.input, { type: 'CheckLocalCapture', checkpoint: local.checkpoint }) as Slot['checkpointOwner'];
          if (local.priorBle?.native) {
            const native = object(local.priorBle.native);
            slot.retainedBleOwner = { sessionId: native.uploadSessionId, ownerRevision: native.ownerRevision };
          }
        } else if (local?.native || slot.input.checkpoint) {
          const native = object(local?.native ?? slot.input.checkpoint);
          slot.checkpointOwner = { sessionId: native.uploadSessionId, ownerRevision: native.ownerRevision };
        }
        const direct = await restoreDirect(slot);
        if (!direct && slot.recovery?.directReturnKey) throw failure('BOTA_UPLOAD_RECORDING_UNAVAILABLE');
        response = direct ?? await prepareCapture(slot, preparePlan(slot));
      } else if (slot.entry?.sessionId) {
        response = await restore(slot, await statusOf(slot, slot.entry));
      } else {
        if (slot.recovery?.allowCreate === false) throw failure('BOTA_UPLOAD_RECORDING_UNAVAILABLE');
        if (!slot.entry) {
          const plan = reduce(slot.input, { type: 'CreateRecording' });
          await createRecording(slot, { path: plan.path, bodyJSON: plan.bodyJSON });
        }
        response = await createSession(slot);
        // V1 create only returns a session pointer. Check the server's persisted
        // requirement before handing any marked local authorization to a device.
        restoring = !!slot.input.recording.markersRequired && !!object(slot.input.capability).localWifiRawValueHex;
        if (restoring) response = await statusOf(slot, slot.entry!);
      }
      check(slot);
      // After the audio manifest, publication can be waiting for our marker batch.
      // Replay it under the same local owner without another audio PUT or manifest.
      if (dashboard && slot.processing) {
        if (slot.input.recording.markersRequired === true && slot.journal?.transport === 'local_wifi') {
          if (!object(slot.input.capability).localWifiRawValueHex) throw failure('BOTA_UPLOAD_WIFI_CONFIRMATION_REQUIRED');
        } else {
          response = await awaitPublished(slot);
        }
      }
      const selected = reduce(slot.input, { type: 'Session', entry: slot.entry, responseJson: response, restore: restoring });
      slot.session = selected.session; slot.uploadCiphertext = selected.uploadCiphertext; slot.needsManifest = selected.needsManifest;
      if (slot.session!.state === 'published') {
        if (dashboard) slot.publishedStatus = response;
        await notify(slot, 'awaiting_device_confirmation');
      }
      let marker: string | undefined;
      if (slot.input.recording.markersRequired) {
        const plan = reduce(slot.input, { type: 'MarkerAdmissionPlan', entry: slot.entry });
        try { marker = await retry(slot, () => http(slot, plan.path + `?owner_revision=${slot.entry!.ownerRevision}`)); }
        catch (error) {
          if (slot.historyOnly || slot.recovery?.confirmationOnly ||
              !(error instanceof HttpFailure) || !reduce(slot.input, { type: 'MarkerAdmission', status: error.status, state: slot.session!.state ?? null }).create) throw error;
          marker = await retry(slot, () => http(slot, plan.path, plan.bodyJSON));
        }
      }
      slot.authorization = Uint8Array.from(reduce(slot.input, { type: 'Authorization', responseJson: response, markerResponseJson: marker ?? null }).bytes);
      check(slot);
      slot.externalTarget = (slot.authorization[30]! & 0x10) !== 0;
      if (slot.historyOnly) {
        slot.handover = 'active';
      } else if (dashboard && requestsLease(slot) && !slot.externalTarget && slot.uploadCiphertext && JSON.parse(response).lease_supported === true) {
        const capabilities = JSON.parse(response);
        slot.directSupported=slot.input.recording.markersRequired
          ? capabilities.marked_direct_v1===true && capabilities.marked_ble_recovery_v1===true && !!options.verifyWifiOff
          : capabilities.direct_delivery_v1===true;
        if (Number.isSafeInteger(capabilities.batch_max_items) && capabilities.batch_max_items>=2 && capabilities.batch_max_items<=8) {
          slot.batchLimit=capabilities.batch_max_items;
        }
        slot.preaccept = slot.session!.channel === 'local_wifi' && (slot.input.recording.markersRequired
          ? canUseMarked(slot) && capabilities.marked_offline_delivery_v1 === true
          : options.preacceptLocalWifiManifest === true && capabilities.offline_delivery_v1 === true);
        if (slot.preaccept && (!options.checkScope || !options.fetch.supportsFileRange
            || !options.files.open || (!options.files.inspectPrefix && !options.files.read))) {
          throw failure('unsupported_capability');
        }
        slot.lease = new RelayLease(slot.session!, Number(slot.input.recording.ciphertextLength),
          body => retry(slot, () => http(slot, sessionPath(slot) + '/lease', JSON.stringify(body))), now, JSON.parse(response).lease_phase === 'cloud');
      }
      if (!slot.parent) slot.registration = options.registerMaterial(slot.input.operationId, material(slot));
      check(slot);
      slot.preparing = false;
      return JSON.stringify({ profile: 'encrypted_upload_v2', uploadSessionId: slot.session!.session_id,
        ownerRevision: slot.session!.owner_revision, securityPolicy: slot.session!.policy,
        ...(['created', 'staging', 'staged'].includes(slot.session!.state ?? '')
          ? { authorizationExpiresAt: slot.session!.expires_at } : {}),
        materialRegistrationId: slot.registration, recordingId: slot.entry!.recordingId });
    } catch (error) {
      slot.cancelled = true; slot.controller.abort();
      for (const controller of slot.cancellable) controller.abort();
      slot.preparing = false;
      await release(slot);
      throw error;
    }
  };
  const reserve = (inputJSON: string, cloudRecovery: boolean,
    params: Pick<Slot, 'pendingPhase' | 'onState' | 'recovery' | 'parent'> = {}): Slot => {
    checkScope();
    if (typeof inputJSON !== 'string' || Buffer.byteLength(inputJSON, 'utf8') > 16384) throw failure('BOTA_UPLOAD_INVALID_INPUT');
    let input: Input;
    try { input = JSON.parse(inputJSON); } catch { throw failure('BOTA_UPLOAD_INVALID_INPUT'); }
    const identity = reduce(input, { type: 'Identity' });
    if (!params.parent && used.has(input.operationId)) throw failure('BOTA_UPLOAD_CANCELLED');
    const key = `managed-encrypted-v2/${identity.journalKey}`;
    if (leases.has(key)) throw failure('BOTA_UPLOAD_STATE');
    used.add(input.operationId);
    const controller = new AbortController();
    const context: JsHostContext = cloudRecovery
      ? { operation:'EncryptedUploadV2', operationId:input.operationId, generation:'0', requestId:'0',
          cancellationId:'0', signal:controller.signal }
      : { ...options.context(input.operationId, controller.signal), signal: controller.signal };
    const abort = () => { void backend.cancel!(input.operationId).catch(() => {}); };
    options.signal?.addEventListener('abort', abort, { once: true });
    const slot: Slot = { input, context, controller, key, cloudRecovery, ...params, pending: new Set(), cancellable: new Set(), contexts: new Map(), ownerSignals: new Map(),
      releaseScope: () => options.signal?.removeEventListener('abort', abort), preparing: true, cancelled: false,
      work: Promise.resolve(''), journal: null, receiptDelivered: false, receiptProvided: false, uploadCiphertext: true, needsManifest: true };
    if (slot.parent) (slot.parent.children ??= []).push(slot);
    else slots.set(input.operationId, slot);
    leases.set(key, slot);
    return slot;
  };

  const localIdentity = (input: Input) => object(options.core.codec('encryptedUploadV2LocalIdentity', {
    scope: namespace, serialNumber: input.scope.serialNumber, recording: input.recording,
  } as JsValue));
  const deliver = async (slot: Slot, wake: boolean, abandon = false, retire?: () => Promise<boolean>): Promise<LocalWifiRecoveryResult> => {
    const { input, context } = slot;
    check(slot);
    if (!requestsLease(slot) || (input.recording.markersRequired && !canUseMarked(slot)) || !preparePlan(slot).path) {
      throw failure('BOTA_UPLOAD_INVALID_INPUT');
    }
    const record = await options.persistence.load(slot.key, context);
    check(slot);
    const inspection = reduce(input, { type: 'Inspect', record, pendingPhase: null });
    if (!abandon && inspection.record?.transport==='ble' && inspection.entry?.sessionId) {
      const pending=await options.persistence.load(slot.key+'/direct',context);
      check(slot);
      if (pending) {
        const row=object(pending);
        if (row.namespace===namespace && inspection.record.localRecoveryParents?.some((source:Entry)=>canonical(source)===canonical(row.entry))) {
          return input.recording.markersRequired ? 'return_marked_ble' : 'return_ble';
        }
      }
    }
    if (!record || inspection.record?.transport !== 'local_wifi' || !inspection.entry?.sessionId) {
      return 'needs_reconciliation';
    }
    slot.entry = inspection.entry;
    let returnEpoch: string | undefined;
    let phoneDelivery: Record<string,any> | undefined;
    let markedReturn: Record<string,any> | undefined;
    if (!abandon) {
      const saved = await options.persistence.load(slot.key+'/direct',context);
      check(slot);
      if (saved !== null) {
        const row = object(saved);
        if (row.namespace !== namespace || canonical(row.entry) !== canonical(slot.entry) ||
            row.request?.identity?.session_id !== slot.entry!.sessionId ||
            row.request.identity.owner_revision !== slot.entry!.ownerRevision) throw failure('BOTA_UPLOAD_IDENTITY_CONFLICT');
        const marked = input.recording.markersRequired === true;
        const stored = await options.persistence.load(deliveryKey(localIdentity(input).journalKey),context);
        check(slot);
        const delivery = stored && object(object(stored).delivery);
        if (!wake && delivery) {
          const action = options.core.codec('localWifiTransfer', {op:'DeliveryAction',
            delivery, expected:delivery.config, now_ms:String(now()), wake});
          if (action === 'dormant') return 'dormant';
        }
        const status = await directStatus(slot,row.request);
        // A phone that resumed with the original EOF still owes device confirmation.
        if (marked && delivery && !missingMarkedEof(delivery.eof)) {
          const acceptance = object(delivery.acceptance);
          if (acceptance.delivery_id !== row.request.delivery_id ||
              canonical(acceptance.identity) !== canonical(row.request.identity)) throw failure('BOTA_UPLOAD_IDENTITY_CONFLICT');
          phoneDelivery = row;
        }
        if (status.state === 'published' && !phoneDelivery) {
          if (retire && await retire()) {
            check(slot);
            await retirePartial(slot,slot.entry!,marked);
            await indexCapture(slot,true);
            await retireDirect(slot,row);
          }
          return 'direct_published';
        }
        if (status.state === 'needs_reconciliation') {
          if (!status.can_resume_with_eof) return 'needs_reconciliation';
          returnEpoch = status.writer_epoch;
          if (status.can_reauthorize_ble === true) markedReturn = row.request;
        }
        if (status.state === 'returning' || status.state === 'phone') {
          if (status.state === 'phone' && !inspection.record.recoveryNonceBase64) return 'needs_reconciliation';
          if (input.recording.markersRequired) {
            return status.state === 'phone' && inspection.record.recoveryRoute?.channel === 'ble'
              ? 'return_marked_ble' : 'needs_reconciliation';
          }
          return inspection.record.recoveryNonceBase64 && inspection.record.recoveryRoute?.channel !== 'ble'
            ? 'needs_device' : 'return_ble';
        }
        if (status.state === 'pending' || status.state === 'device') return 'await_device_return';
      }
    }
    const local = localIdentity(input);
    const stored = await options.persistence.load(deliveryKey(local.journalKey), context);
    check(slot);
    if (!stored) {
      if (abandon) throw failure('BOTA_UPLOAD_IDENTITY_CONFLICT');
      const result = wake ? await discoverOffer(slot) : undefined;
      check(slot);
      return result?.state ?? 'needs_reconciliation';
    }
    const row = object(stored);
    if (returnEpoch && missingMarkedEof(object(row.delivery).eof)) {
      if (!markedReturn || !options.verifyWifiOff) return 'needs_reconciliation';
      checkMarkedReturn(stored,markedReturn);
      return 'return_marked_ble';
    }
    const config = object(object(row.delivery).config);
    const prepare = object(config.prepare);
    const hex = (value: JsValue) => Buffer.from(wireBytes(value)).toString('hex');
    if (row.namespace !== namespace || row.scope !== namespace || typeof row.sinkId !== 'string' || !row.sinkId
      || hex(prepare.upload_session_uuid) !== slot.entry!.sessionId!.replaceAll('-', '')
      || prepare.owner_revision !== slot.entry!.ownerRevision
      || hex(prepare.recording_uuid) !== String(input.recording.uuid).replaceAll('-', '')
      || prepare.recording_generation !== input.recording.generation
      || config.ciphertext_length !== input.recording.ciphertextLength
      || hex(config.ciphertext_sha256) !== input.recording.ciphertextSha256) {
      throw failure('BOTA_UPLOAD_IDENTITY_CONFLICT');
    }
    const route = sessionPath(slot);
    const parse = (text: string) => {
      try { return object(JSON.parse(text)); } catch { throw failure('BOTA_UPLOAD_INVALID_DOCUMENT'); }
    };
    if (abandon) {
      const accepted = object(object(row.delivery).acceptance);
      const identity = object(accepted.identity);
      const matching = (remote: Record<string, JsValue>) => {
        check(slot);
        if (identity.session_id !== slot.entry!.sessionId || identity.owner_revision !== slot.entry!.ownerRevision ||
            accepted.state !== 'accepted' || !/^[0-9a-f]{32}$/.test(accepted.delivery_id) ||
            remote.delivery_id !== accepted.delivery_id || canonical(remote.identity) !== canonical(identity)) {
          throw failure('BOTA_UPLOAD_IDENTITY_CONFLICT');
        }
      };
      const remote = parse(await http(slot, route + '/delivery'));
      matching(remote);
      if (remote.state !== 'cancelled') {
        if (remote.state !== 'accepted') throw failure('BOTA_UPLOAD_STATE');
        let result;
        try { result = parse(await http(slot, route + '/delivery/abandon', JSON.stringify(accepted))); }
        catch (error) {
          check(slot);
          if (!(error instanceof BotaJsHostError && error.code === 'BOTA_UPLOAD_TRANSPORT') &&
              !(error instanceof HttpFailure && (error.status >= 500 || error.status === 408))) throw error;
          result = parse(await http(slot, route + '/delivery'));
        }
        matching(result);
        if (result.state !== 'cancelled') throw failure('BOTA_UPLOAD_PENDING');
      }
      // Preserve the device copy and local evidence. Only automatic delivery is retired.
      await indexCapture(slot, true);
      return 'stopped';
    }
    let file: OpaqueHostHandle | undefined;
    const result = await resumeLocalWifiDelivery({
      core: options.core, ports: { persistence: options.persistence }, journalKey: local.journalKey,
      sink: { id: row.sinkId, scope: namespace, kind: 'file' }, expected: config, now,
      checkOwner: ctx => check(slot, ctx),
      status: async () => parse(await http(slot, route + '/delivery')),
      ...(input.recording.markersRequired ? {
        async ensureMarkers(acceptance:JsValue) {
          const accepted = object(acceptance);
          const snapshot = object(await options.persistence.load(deliveryKey(local.journalKey).replace(/delivery$/, 'marker-snapshot'),context));
          check(slot,context);
          if (snapshot.deliveryId !== accepted.delivery_id || canonical(snapshot.identity) !== canonical(accepted.identity)) {
            throw failure('BOTA_UPLOAD_IDENTITY_CONFLICT');
          }
          const markerRoute = route + '/delivery/markers';
          const status = parse(await http(slot, markerRoute));
          check(slot, context);
          const docs: Buffer[] = [];
          const replay = openMarkerSnapshot(options.core, prepare, snapshot);
          try {
            const digest = markerDigest(options.core, wireBytes(snapshot.descriptor), context.operationId);
            if (status.delivery_id !== accepted.delivery_id || canonical(status.identity) !== canonical(accepted.identity) ||
                status.descriptor_sha256 !== digest.toString('hex')) throw failure('BOTA_UPLOAD_IDENTITY_CONFLICT');
            if (status.markers_verified === true) return;
            if (status.markers_verified !== false) throw failure('BOTA_UPLOAD_INVALID_DOCUMENT');
            const path = markerSnapshotKey(local.journalKey, accepted.delivery_id);
            for (let i = 0; i < replay.count; i++) {
              check(slot, context);
              const handle = await options.files.open(path + '/' + i, 'file', context);
              check(slot, context);
              if (handle.kind !== 'file' || handle.scope !== namespace || handle.id === row.sinkId) throw failure('BOTA_UPLOAD_IDENTITY_CONFLICT');
              const metadata = await options.files.metadata(handle, context);
              check(slot, context);
              const doc = await options.files.read(handle, '0', replay.maximum + 1, context);
              check(slot, context);
              if (!(doc instanceof Uint8Array) || metadata.durableUnits !== String(doc.length)) throw failure('BOTA_UPLOAD_INVALID_DOCUMENT');
              replay.readback(doc);
              docs.push(Buffer.from(doc));
            }
            replay.finish();
          } finally { replay.free(); }
          check(slot,context);
          const response = parse(await http(slot,markerRoute,JSON.stringify({...accepted,seal_base64:docs[0]!.toString('base64'),
            pages_base64:docs.slice(1).map(doc=>doc.toString('base64'))})));
          if (response.delivery_id !== accepted.delivery_id || !['verified','completed'].includes(response.state)) {
            throw failure('BOTA_UPLOAD_INVALID_DOCUMENT');
          }
        },
      } : {}),
      async inspect(length) {
        const files = options.files;
        if (!options.fetch.supportsFileRange || (!files.inspectPrefix && !files.read)) throw failure('unsupported_capability');
        file = await files.open(local.sinkId, 'file', context);
        check(slot);
        if (file.kind !== 'file' || file.scope !== namespace || file.id !== row.sinkId) {
          throw failure('BOTA_UPLOAD_IDENTITY_CONFLICT');
        }
        return inspectCiphertext(slot, file, length, context);
      },
      async resumeCloud(acceptance) {
        const eof = Buffer.from(wireBytes(object(row.delivery).eof));
        if (eof.length!==128) throw failure('BOTA_UPLOAD_IDENTITY_CONFLICT');
        const reply = parse(await http(slot, route + '/resume-cloud', JSON.stringify(acceptance),
          {deliveryEof:eof.toString('base64'),returnEpoch}));
        return { status: reply.status, writer_epoch: reply.writer_epoch, expires_in_seconds: reply.expires_in_seconds,
          deviceContributing:reply.device_contributing===true };
      },
      async append({ writerEpoch, offset, length, checkWriter }) {
        if (!file) throw failure('BOTA_UPLOAD_STATE');
        const reply = parse(await http(slot, route + '/delivery/parts', undefined, {
          parts: { revision: slot.entry!.ownerRevision!, writerEpoch, range: { handle: file, offset, length } },
          validateRenewal: checkWriter,
        }));
        return { status: reply.status, writer_epoch: reply.writer_epoch };
      },
      async submit({ writerEpoch, acceptance, evidence, eof, checkWriter }) {
        reduce(input, { type: 'VerifyEvidence', evidence: mapEvidence(evidence) });
        await http(slot, route + '/delivery/submit', JSON.stringify({ ...object(acceptance),
          writer_epoch: writerEpoch, eof_base64: Buffer.from(wireBytes(eof)).toString('base64') }),
          { validateRenewal: checkWriter });
      },
    }, context, wake);
    if (result === 'pending_confirmation' && phoneDelivery) await retireDirect(slot,phoneDelivery);
    return result;
  };
  const backend: JsEncryptedUploadV2Backend = {
    supportsConfirmationOnly: true,
    ...(options.checkScope ? {
      async listOfflineDeliveries(scopeJSON: string, signal: AbortSignal) {
        await indexWork;
        const scope = object(JSON.parse(scopeJSON));
        const rows = await readIndex({ operation: 'EncryptedUploadV2', operationId: 'offline-list',
          generation: '0', requestId: '0', cancellationId: '0', signal });
        if (signal.aborted) throw failure('BOTA_UPLOAD_CANCELLED');
        return rows.flatMap(row => {
          if (!options.localWifiHandover && !(options.fetch.supportsFileRange && object(row.recording).markersRequired)) return [];
          const { serialNumber, nativeDeviceId, ...owner } = object(row.scope);
          if (canonical(scope) !== canonical(owner)) return [];
          const input = { scope: { ...scope, serialNumber, nativeDeviceId }, recording: row.recording, capability: row.capability };
          const key = reduce({ ...input, operationId: 'offline-list' } as unknown as Input, { type: 'Identity' }).journalKey;
          if ('managed-encrypted-v2/' + key !== row.key) throw failure('BOTA_UPLOAD_IDENTITY_CONFLICT');
          return [JSON.stringify({ input, key })];
        });
      },
    } : {}),
    async downloadAcceptedBatch(owner,context) {
      const slot=slots.get(context.operationId);
      const leader=owner.items[0];
      if (!slot || !leader || !options.checkScope || !requestsLease(slot) || !slot.entry || slot.handover ||
          slot.entry.recordingId!==leader.recordingId || slot.entry.sessionId!==leader.sessionId ||
          slot.entry.ownerRevision!==leader.revision || !slot.lease || slot.lease.remaining()<=0 ||
          slot.session?.channel!=='local_wifi') throw failure('BOTA_UPLOAD_IDENTITY_CONFLICT');
      check(slot,context);
      return downloadAcceptedBatch(owner,context,async request=>{
        const verified = JSON.parse(request).items[0];
        if (verified.recording_id!==slot.entry?.recordingId || verified.session_id!==slot.entry?.sessionId ||
            verified.owner_revision!==slot.entry?.ownerRevision) throw failure('BOTA_UPLOAD_IDENTITY_CONFLICT');
        const reply=await retry(slot,()=>http(slot,sessionPath(slot)+'/delivery/batch-grant',request,{ handoverRequest: 'grant' }));
        check(slot,context);
        if (!slot.lease || slot.lease.remaining()<=0) throw failure('BOTA_UPLOAD_EXPIRED');
        return reply;
      },now);
    },
    async abandonOfflineDelivery(inputJSON) {
      if (!options.checkScope) throw failure('unsupported_capability');
      const slot = reserve(inputJSON, true);
      const work = deliver(slot, true, true).finally(() => release(slot));
      slot.work = work;
      if (await work !== 'stopped') throw failure('BOTA_UPLOAD_PENDING');
      return 'stopped' as const;
    },
    async resumeOfflineDelivery(inputJSON, wake, retire) {
      if (!options.checkScope || typeof wake !== 'boolean' ||
          (options.preacceptLocalWifiManifest !== true && !options.fetch.supportsFileRange)) {
        throw failure('unsupported_capability');
      }
      const slot = reserve(inputJSON, true);
      const work = (options.preacceptLocalWifiManifest || canUseMarked(slot)
        ? deliver(slot, wake, false, retire) : Promise.reject(failure('unsupported_capability'))).finally(() => release(slot));
      slot.work = work;
      return work;
    },
    remainingRelayMs: id => slots.get(id)?.handover === 'active' ? Infinity : slots.get(id)?.lease?.remaining(),
    async inspectManagedRecovery(captureJSON, signal) {
      const check = () => { checkScope(); if (signal.aborted) throw failure('BOTA_UPLOAD_CANCELLED'); };
      check();
      const capture = JSON.parse(captureJSON);
      const lookup = (record: JsValue) => {
        const reply = object(options.core.codec('reduceManagedUpload', { lookup: { ...capture, record } }));
        if (reply.error) throw failure(object(reply.error).code as string);
        return object(reply.value);
      };
      const key = `managed-encrypted-v2/${lookup(null).journalKey}`;
      const context: JsHostContext = { operation: 'EncryptedUploadV2', operationId: 'inspect-recovery',
        generation: '0', cancellationId: '0', requestId: '0', signal };
      const record = await options.persistence.load(key, context);
      check();
      const { transport } = lookup(record);
      if (transport) return { transport };
      const local = await checkpoints(capture, context);
      check();
      return local && { transport: local.transport };
    },
    prepare(inputJSON) { return backend.prepareWithRecovery!(inputJSON); },
    prepareWithRecovery(inputJSON, pendingPhase, onState, recovery) {
      const slot = reserve(inputJSON, false, {pendingPhase, onState, recovery});
      slot.work = prepareSlot(slot);
      void slot.work.catch(() => {});
      return slot.work;
    },
    async cancel(operationId) {
      used.add(operationId);
      const slot = slots.get(operationId);
      if (slot) await cancelSlot(slot);
    },
    async complete(operationId) {
      checkScope();
      const slot = slots.get(operationId);
      if (!slot || slot.preparing || slot.cancelled || !slot.receiptDelivered) throw failure('BOTA_UPLOAD_STATE');
      return slot.completion ??= (async () => {
        const proof = await options.persistence.load(slot.key, persistenceContext(slot));
        checkScope();
        if (slot.cancelled) throw failure('BOTA_UPLOAD_CANCELLED');
        reduce(slot.input, { type: 'CompleteJournal', record: proof, expected: slot.entry,
          receiptDelivered: slot.receiptDelivered });
        if ((options.preacceptLocalWifiManifest || canUseMarked(slot)) && slot.session?.channel === 'local_wifi') {
          const key = deliveryKey(localIdentity(slot.input).journalKey);
          const context = persistenceContext(slot);
          const row = await options.persistence.load(key, context);
          checkScope();
          if (slot.cancelled) throw failure('BOTA_UPLOAD_CANCELLED');
          if (row !== null) {
            const stored = object(row);
            const identity = object(object(object(stored.delivery).acceptance).identity);
            if (stored.namespace === namespace && stored.scope === namespace
                && identity.session_id === slot.entry!.sessionId && identity.owner_revision === slot.entry!.ownerRevision) {
              if (canUseMarked(slot)) await retireMarkerSnapshot(slot, key, stored, context);
              if (options.localWifiHandover || canUseMarked(slot)) await indexCapture(slot, true);
              await retireCheckpoint(options.persistence, key, context, stored);
              await options.persistence.remove(key.replace(/delivery$/, 'handover'), context);
            }
          }
        }
        await remove(slot);
        await release(slot);
      })();
    },
    async drain(operationId) { const slot = slots.get(operationId); if (slot) await drainSlot(slot); },
    dispose() {
      if (disposal) return disposal;
      disposed = true;
      disposal = Promise.allSettled([...slots.values()].map(cancelSlot)).then(results => {
        const failed = results.find(result => result.status === 'rejected');
        if (failed?.status === 'rejected') throw failed.reason;
      });
      return disposal;
    },
  };
  return backend;
}

class HttpFailure extends Error {
  constructor(readonly status: number, readonly stagingMissing: boolean, readonly recordingDeleted: boolean) {
    super(`BOTA_UPLOAD_HTTP_${status}`);
  }
}
function object(value: unknown): Record<string, any> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw failure('BOTA_UPLOAD_INVALID_DOCUMENT');
  return value as Record<string, any>;
}
function failure(code: string): BotaJsHostError { return new BotaJsHostError(code, 'EncryptedUploadV2'); }
function wireBytes(value: JsValue): Uint8Array {
  if (!Array.isArray(value) || value.some(v => typeof v !== 'number' || !Number.isInteger(v) || v < 0 || v > 255)) throw failure('BOTA_UPLOAD_INVALID_DOCUMENT');
  return Uint8Array.from(value as number[]);
}
function openMarkerSnapshot(core: JsEncryptedUploadV2BackendOptions['core'], prepare: JsValue,
  snapshot: Record<string, JsValue>) {
  const invoke = (op: string, args: Record<string, JsValue>) => {
    try { return core.codec('localWifiTransfer', { op, ...args }); }
    catch { throw failure(op === 'MarkerSnapshotFinish' ? 'BOTA_UPLOAD_IDENTITY_CONFLICT' : 'BOTA_UPLOAD_INVALID_DOCUMENT'); }
  };
  const plan = object(invoke('MarkerSnapshotCreate', {
    prepare, context_digest: snapshot.contextDigest!, descriptor: snapshot.descriptor!,
  }));
  const id = Number(plan.id);
  return {
    count: Number(plan.count), maximum: Number(plan.maximum),
    readback(bytes: Uint8Array) { invoke('MarkerSnapshotReadback', { id, bytes: Array.from(bytes) }); },
    finish() { invoke('MarkerSnapshotFinish', { id }); },
    free() { invoke('MarkerSnapshotFree', { id }); },
  };
}
function mapEvidence(value: JsValue): Record<string, unknown> {
  const fields = object(value);
  return { ciphertextLength: fields.ciphertext_length, ciphertextSha256: fields.ciphertext_sha256,
    manifestLength: fields.manifest_length, manifestSha256: fields.manifest_sha256 };
}
function canonical(value: unknown): string {
  if (Array.isArray(value)) return '[' + value.map(canonical).join(',') + ']';
  if (value && typeof value === 'object') return '{' + Object.keys(value).sort().map(key => JSON.stringify(key) + ':' + canonical((value as Record<string, unknown>)[key])).join(',') + '}';
  return JSON.stringify(value);
}
function exactUrl(value: string): string {
  let url: URL;
  try { url = new URL(value); } catch { throw failure('BOTA_UPLOAD_INVALID_DOCUMENT'); }
  if (url.protocol !== 'https:' || !url.hostname || url.username || url.password || url.hash || url.href !== value) throw failure('BOTA_UPLOAD_INVALID_DOCUMENT');
  return value;
}
async function readBody(response: JsV2HttpResponse, maximum: number, signal: AbortSignal): Promise<string> {
  const length = response.headers?.get('content-length');
  if (length != null && (!/^(0|[1-9][0-9]*)$/.test(length) || BigInt(length) > BigInt(maximum))) throw failure('BOTA_UPLOAD_INVALID_DOCUMENT');
  if (!response.body) {
    const text = await response.text();
    if (signal.aborted) throw failure('BOTA_UPLOAD_TRANSPORT');
    if (Buffer.byteLength(text, 'utf8') > maximum) throw failure('BOTA_UPLOAD_INVALID_DOCUMENT');
    return text;
  }
  const reader = response.body.getReader();
  const chunks: Uint8Array[] = [];
  let size = 0;
  const abort = () => { void reader.cancel().catch(() => {}); };
  signal.addEventListener('abort', abort, { once: true });
  try {
    for (;;) {
      if (signal.aborted) throw failure('BOTA_UPLOAD_TRANSPORT');
      const part = await reader.read();
      if (signal.aborted) throw failure('BOTA_UPLOAD_TRANSPORT');
      if (part.done) break;
      if (!(part.value instanceof Uint8Array) || part.value.byteLength > maximum - size) throw failure('BOTA_UPLOAD_INVALID_DOCUMENT');
      chunks.push(part.value); size += part.value.byteLength;
    }
    const bytes = Buffer.concat(chunks, size);
    const text = bytes.toString('utf8');
    if (!Buffer.from(text, 'utf8').equals(bytes)) throw failure('BOTA_UPLOAD_INVALID_DOCUMENT');
    return text;
  } finally {
    signal.removeEventListener('abort', abort);
    await reader.cancel().catch(() => {}); reader.releaseLock?.();
  }
}

// Keep the JS deadline as a backstop if the native task disappears. Draining
// creates have their own deadline even after the caller cancels the operation.
function requestDeadline(request: AbortController, ms: number, lifecycle: JsEncryptedUploadV2BackendOptions['lifecycle']) {
  const deadline = setTimeout(() => request.abort(), ms);
  if (!lifecycle?.waitForBlePoll) return () => clearTimeout(deadline);
  const clock = new AbortController();
  const nativeDeadline = async () => {
    // Both native bridges accept at most 30 seconds per wait.
    for (let remaining = ms; remaining > 0; remaining -= 30_000) {
      const pending = lifecycle.waitForBlePoll?.(Math.min(remaining, 30_000), clock.signal);
      if (!pending) return;
      await pending;
      if (clock.signal.aborted || request.signal.aborted) return;
    }
    request.abort();
  };
  void nativeDeadline().catch(() => { /* The JS deadline remains armed. */ });
  return () => { clearTimeout(deadline); clock.abort(); };
}

function delay(milliseconds: number, signal: AbortSignal): Promise<void> {
  return new Promise((resolve, reject) => {
    const abort = () => { clearTimeout(timer); signal.removeEventListener('abort', abort); reject(failure('BOTA_UPLOAD_CANCELLED')); };
    const timer = setTimeout(() => { signal.removeEventListener('abort', abort); resolve(); }, milliseconds);
    signal.addEventListener('abort', abort, { once: true });
    if (signal.aborted) abort();
  });
}
