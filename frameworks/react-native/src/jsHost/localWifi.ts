import { Buffer } from 'buffer';
import { downloadMarkerBundle, markerDigest, markerHttpsFiles, markerSnapshotKey } from './markerHttps';
import type { BatchAdmission, BatchMember, BatchPage } from './localWifiBatch';
import { Handover } from './localWifiHandover';
import type { BotaJsHostPorts, GattAddress, JsHostContext, JsHostSubscription, JsValue, OpaqueHostHandle, RawJsCoreFactory } from './contracts';
import { BotaJsHostError } from './executor';
import { checkLocalWifiMarkers } from './localWifiMarkers';
import { verifiedPrefix } from './contracts';
import { loadDelivery, publishedDelivery, saveDelivery, type LocalWifiRegistration } from './localWifiDelivery';

declare const performance: { now(): number };
const CONTROL_LIFETIME_MS = 270_000;
import { canonical, checkpointCoversRecording, retireCheckpoint, handoffProof, type SavedTransfer, type TransferOwner } from './transferCheckpoint';
import { logger } from '../utils/logger';

function storageReply(kind: JsValue): boolean { return kind === 'manifest' || kind === 'marker'; }

// Only report protocol labels. Never pass a frame, connection identity or key to a log handler.
function reportOrder(action: 'buffered' | 'rejected', expected: string, kind: JsValue, storage = storageReply(kind)): void {
  const received = kind === 'prepared' || storageReply(kind) || kind === 'link' || kind === 'eof' ? kind : 'unknown';
  try {
    logger.warn('[LocalWiFi] Event order', { action, expected, received, source: storage ? 'storage' : 'control' });
  } catch { /* A host log handler must never affect transfer or cleanup. */ }
}

/** Ephemeral secure-BLE material. Never log, persist, notify or reuse across connections. */
export interface JsLocalWifiMaterial {
  ssid: string;
  password: Uint8Array;
  ipv4: readonly number[];
  port: number;
  expiresInSeconds: number;
  tlsSpkiSha256: Uint8Array;
  downloadToken: Uint8Array;
}
export interface JsLocalWifiReader {
  readonly response: {
    status: number; content_length: string; content_range: string | null;
    etag: string; content_encoding: string | null;
  };
  /** At most maximumLength bytes; null only at EOF. Cancellation must settle read. */
  read(maximumLength: number, context: JsHostContext): Promise<Uint8Array | null>;
  /** Abort and join the actual socket reader before resolving, including after cancellation. */
  close(): Promise<void>;
}
export interface JsLocalWifiLease {
  post?(path: string, body: Uint8Array, timeoutMs: number, context: JsHostContext): Promise<{ status: number; bytes: Uint8Array }>;
  commitHandover?(remainingMs: number, context: JsHostContext): Promise<void>;
  rejoinHandover?(remainingMs: number, context: JsHostContext): Promise<void>;
  /** TLS 1.3 + exact SPKI pin, Bearer base64url(token), identity encoding, no redirects.
   * Route this socket through the acquired AP network; do not bind cloud traffic globally.
   * Apply Range/If-Match only for offset > 0. Resolve after response headers, before body reads.
   * If open fails or is cancelled, it must close/join every socket it created. */
  open(request: { path: string; offset: string; etag: string }, context: JsHostContext): Promise<JsLocalWifiReader>;
  /** Release the captured network lease only; resolve after OS cleanup. */
  close(): Promise<void>;
}
export interface JsLocalWifiPort {
  /** Both the native lease and this host support durable handover before the first GET. */
  readonly supportsHandover?: boolean;
  /** Verify OS availability and current App owner. Shared Rust control authentication
   * runs separately before any local command or hotspot material is accepted.
   * A full checkpoint may only need receipt delivery. Always recheck on join. */
  preflight(peripheralId: string, context: JsHostContext, requiresNetwork?: boolean): Promise<void>;
  /** Join WPA2-CCMP SoftAP. Never infer authorization from a BLE name/JustWorks.
   * On rejection/cancellation, join must clean up any partially acquired network. */
  join(material: JsLocalWifiMaterial, context: JsHostContext, controlRemainingMs?: number, progressSaved?: () => boolean): Promise<JsLocalWifiLease>;
  /** Called after the joined reader and authenticated CLOSE/OFF drain, never to extend a key. */
  controlRenewalRequired?(offset: string): void;
  controlExpired?(progressSaved: boolean): void;
}
type Result = { manifest: Uint8Array; evidence: JsValue };
type Plan = Record<string, JsValue>;
export interface BatchChain {
  count: number;
  members: JsLocalWifiTransfer[];
  pages?: BatchPage[];
  firstMarked?: number;
  next(index: number, chain: BatchChain, signal: AbortSignal): Promise<void>;
  download(owner: BatchAdmission, context: JsHostContext): Promise<{ completed: string[]; pending: string[] }>;
}
interface Options {
  chain?: BatchChain;
  recordingId?: string;
  accepted?(): Promise<void>;
  stored?(): Promise<void>;
  delivery?: LocalWifiRegistration;
  savedTransfer?: SavedTransfer;
  transfer?: TransferOwner;
  allowHotspotJoin?: boolean;
  core: Pick<RawJsCoreFactory, 'codec'>;
  ports: Pick<BotaJsHostPorts, 'ble' | 'files' | 'persistence' | 'localWifi'> & Partial<Pick<BotaJsHostPorts, 'randomBytes'>>;
  request: JsValue;
  sink: OpaqueHostHandle;
  journalKey: string;
  peripheralId: string;
  maximumWriteBytes: number;
  gatt<T>(context: JsHostContext, body: () => Promise<T>): Promise<T>;
  isLinkRetired?(): boolean;
  onHandoverDispatch?(context: JsHostContext): void;
  checkOwner(context: JsHostContext): void;
  inspect(prefix: string, flush: boolean, context: JsHostContext, final?: boolean): Promise<{ length: string; sha256: JsValue }>;
  onDurableProgress?(bytes: string, context: JsHostContext): Promise<void>;
  controlGrant(sessionId: string, context: JsHostContext): Promise<string>;
  recovery?(checkpoint: JsValue, context: JsHostContext): Promise<JsValue>;
  sendSignedBlob(kind: number, envelope: Uint8Array, context: JsHostContext): Promise<void>;
  appendMarker?(document: Record<string, JsValue>, context: JsHostContext): Promise<void>;
  onTransferEvent(value: Uint8Array): void;
  onProgress?(completed: string, total: string): void;
  onCleanupFailure(error: unknown): void;
}
/** I/O executor only. Rust decides frame acceptance, ranges, durability and FINISH. */
export class JsLocalWifiTransfer {
  private readonly metadata: Record<string, JsValue>;
  private readonly request: Record<string, JsValue>;
  private readonly controller = new AbortController();
  private readonly subscriptions: JsHostSubscription[] = [];
  private readonly queue: { kind: JsValue; frame: Uint8Array }[] = [];
  private wake: (() => void) | undefined;
  private failure: unknown;
  private receiverId: number | undefined;
  private controlId: number | undefined;
  private controlExpiry: ReturnType<typeof setTimeout> | undefined;
  private reader: JsLocalWifiReader | undefined;
  private lease: JsLocalWifiLease | undefined;
  private material: JsLocalWifiMaterial | undefined;
  private active: Promise<Result | null> | undefined;
  private closePromise: Promise<void> | undefined;
  private context: JsHostContext | undefined;
  private expiry: ReturnType<typeof setTimeout> | undefined;
  private controlDeadline = 0;
  private progressSaved = false;
  private renewalOffset: string | undefined;
  private controlAttempted = false;
  private controlFinished = false;
  private transferred = false;
  private closeContext: JsHostContext | undefined;
  private closeListener: ((frame: Uint8Array) => void) | undefined;
  private closed = false;
  private preflightDone = false;
  private markerContextDigest: JsValue = null;
  private get markersRequired(): boolean { return this.markerContextDigest !== null; }
  private readonly key: string;
  private delivery: JsValue = null;
  private negotiated = false;
  private legacyHistory = false;
  private descriptor?: Uint8Array;
  private get markerHttps() { return this.negotiated && this.markersRequired; }
  private pair?: { id: number; started: number; duration: number; grantId: number[]; prepared: number[] };
  private handover: Handover | undefined;
  private dispatchStarted = false;
  private envelopeHash?: string;
  private staged?: { item: BatchMember; plan: Plan; resume: () => Promise<Plan>; result?: Result | null };

  private batchAddress(sequence = false): GattAddress {
    return this.address(sequence ? 'CHAR_LOCAL_WIFI_SEQUENCE' : 'CHAR_LOCAL_WIFI_BATCH');
  }
  async discoverBatch(context: JsHostContext, chain: BatchChain) {
    const sequence = chain.count > 8;
    const unsupported = () => new BotaJsHostError('unsupported_capability', context.operation);
    if (!this.negotiated || !this.options.recordingId || chain.count < 2) {
      if (sequence) throw unsupported();
      return;
    }
    const endpoint = this.batchAddress();
    let value: Uint8Array;
    try {
      value = bytes(await this.step(context, () => this.options.gatt(context, () => this.options.ports.ble.read(endpoint,context))));
    } catch (error) {
      const e = error as Partial<GattAddress> & {code?: string};
      if (e.code === 'characteristic_not_found' && e.characteristicUuid === endpoint.characteristicUuid &&
          e.serviceUuid === endpoint.serviceUuid && e.peripheralId === endpoint.peripheralId) {
        if (sequence) throw unsupported();
        return;
      }
      throw error;
    }
    let count: number;
    try { count = number(this.rpc('BatchCapability', { bytes: Array.from(value) })); }
    catch { throw new BotaJsHostError('invalid_response', context.operation); }
    if (sequence) {
      if (count !== 8 || !this.options.ports.randomBytes) throw unsupported();
      const address = this.batchAddress(true);
      let capability: Uint8Array;
      try {
        capability = bytes(await this.step(context, () => this.options.gatt(context,
          () => this.options.ports.ble.read(address, context))));
      } catch (error) {
        if ((error as {code?:string})?.code === 'characteristic_not_found') throw unsupported();
        throw error;
      }
      const nonce = await this.options.ports.randomBytes(16);
      try {
        const plan = this.rpc('BatchSequence', {bytes:Array.from(capability), nonce:Array.from(nonce), total:chain.count});
        if (!Array.isArray(plan)) throw unsupported();
        chain.pages = plan.map(value => {
          const page = obj(value);
          return {batchId:Buffer.from(bytes(page.batch_id)).toString('hex'), count:number(page.count)};
        });
      } catch { throw unsupported(); }
    } else chain.count = Math.min(chain.count, count);
    const marked = chain.firstMarked ?? -1;
    if (!this.markersRequired && marked >= 0 && marked < chain.count - 1) {
      if (!await this.supportsMarkedHandover(context, true)) {
        if (sequence) throw unsupported();
        chain.count = marked + 1;
      }
    }
    if (chain.count >= 2) this.options.chain = chain;
  }
  private hashEnvelope(value: unknown, session: string) {
    if (!this.options.chain || typeof value !== 'string') return;
    const data = Buffer.from(value,'base64');
    try { this.envelopeHash = markerDigest(this.options.core,data,session).toString('hex'); }
    finally { data.fill(0); }
  }
  private published?: { delivery: Record<string, JsValue>; evidence: JsValue };
  get needsTerminalStatus() { return this.dispatchStarted || !!this.published; }

  async restorePublished(context: JsHostContext, digest: JsValue): Promise<boolean> {
    if (!this.options.transfer?.published) return false;
    const delivery = await publishedDelivery(this.options, context);
    if (!delivery) return false;
    if (this.markersRequired) {
      const snapshot = obj(await this.step(context, () => this.options.ports.persistence.load(this.key + '/marker-snapshot', context)));
      if (snapshot.deliveryId !== obj(delivery.acceptance).delivery_id ||
          canonical(snapshot.contextDigest) !== canonical(this.markerContextDigest)) {
        throw new BotaJsHostError('identity_mismatch', context.operation);
      }
    }
    this.published = await this.verifyStoredDelivery(delivery, digest, context);
    return true;
  }

  private async verifyStoredDelivery(delivery: Record<string, JsValue>, digest: JsValue, context: JsHostContext) {
    const old = obj(obj(delivery.config).prepare).transport_session_id;
    const expected = { prepare: { transport_session_id: old, recording_uuid: this.request.recording!,
      recording_generation: this.request.recording_generation!, owner_revision: this.request.owner_revision!,
      upload_session_uuid: this.request.upload_session_uuid!, authorization_sha256: digest },
      ciphertext_length: this.request.ciphertext_length!, ciphertext_sha256: this.request.ciphertext_sha256! };
    const proof = await this.step(context, () => this.options.inspect(decimal(expected.ciphertext_length), false, context, true));
    const evidence = this.rpc('VerifyDelivery', { delivery, expected,
      proof: { byte_length: proof.length, prefix_sha256: proof.sha256 } });
    return { delivery, evidence };
  }

  constructor(private readonly options: Options) {
    this.metadata = obj(options.core.codec('protocolMetadata', {}));
    for (const key of ['SERVICE_BOTA_LOCAL_WIFI', 'CHAR_LOCAL_WIFI_CAPABILITIES', 'CHAR_LOCAL_WIFI_CONTROL', 'CHAR_LOCAL_WIFI_EVENT', 'SERVICE_BOTA_STORAGE', 'CHAR_RECORDING_TRANSFER_V2']) {
      if (typeof this.metadata[key] !== 'string') throw new BotaJsHostError('unsupported_capability', 'TransferRecording');
    }
    this.request = obj(JSON.parse(JSON.stringify(options.request)) as JsValue);
    this.key = `encrypted-upload-v2/${options.journalKey}/local-wifi`;
  }
  async preflight(context: JsHostContext): Promise<void> {
    this.check(context);
    if (!this.options.ports.localWifi || !this.options.ports.files?.flush || this.options.maximumWriteBytes < 182) {
      throw new BotaJsHostError('unsupported_capability', context.operation);
    }
    const requiresNetwork = !this.options.transfer?.recoveryOnly && !checkpointCoversRecording(this.options.savedTransfer, this.request.ciphertext_length);
    await this.step(context, () => this.options.ports.localWifi!.preflight(this.options.peripheralId, context, requiresNetwork));
    const value = await this.step(context, () => this.options.gatt(context, () =>
      this.options.ports.ble.read(this.address('CHAR_LOCAL_WIFI_CAPABILITIES'), context)));
    this.rpc('Capabilities', { bytes: Array.from(bytes(value)), att_mtu: this.options.maximumWriteBytes + 3 });
    if (this.options.delivery?.handoverGrant) {
      if (!this.options.onHandoverDispatch || !this.options.ports.randomBytes) {
        throw new BotaJsHostError('unsupported_capability', context.operation);
      }
      this.negotiated = await this.readCapability('CHAR_LOCAL_WIFI_HANDOVER', context);
    }
    this.preflightDone = true;
  }

  // Resolve only missing features on this peer or an explicit legacy 0005 as unsupported.
  // Malformed replies, stale connections and read failures stop admission.
  private async readCapability(
    name: 'CHAR_LOCAL_WIFI_MARKERS' | 'CHAR_LOCAL_WIFI_HANDOVER' | 'CHAR_LOCAL_WIFI_MARKER_HTTPS',
    context: JsHostContext, optional = true,
  ): Promise<boolean> {
    if (typeof this.metadata[name] !== 'string' || typeof this.metadata.SERVICE_BOTA_LOCAL_WIFI !== 'string') {
      throw new BotaJsHostError('unsupported_capability', context.operation);
    }
    const endpoint = this.address(name);
    let raw;
    try {
      raw = await this.step(context, () => this.options.gatt(context, () => this.options.ports.ble.read(endpoint, context)));
    } catch (error) {
      this.check(context);
      const e = error as Partial<GattAddress> & { code?: string };
      if (optional && e?.code === 'characteristic_not_found' && e.peripheralId === endpoint.peripheralId &&
          e.serviceUuid === endpoint.serviceUuid && e.characteristicUuid === endpoint.characteristicUuid) return false;
      throw error;
    }
    if (name === 'CHAR_LOCAL_WIFI_MARKERS') {
      checkLocalWifiMarkers(this.options.core, raw, context);
      return true;
    }
    const handover = name === 'CHAR_LOCAL_WIFI_HANDOVER';
    const result = this.rpc(handover ? 'HandoverCapability' : 'MarkerHttpsCapability', { bytes: Array.from(bytes(raw)) });
    if (handover && result === false) {
      // Revision 1 still supports looking up earlier grants with a fresh BLE control key.
      this.legacyHistory = true;
      return false;
    }
    if (result !== true) throw new BotaJsHostError('invalid_response', context.operation);
    return true;
  }

  private async supportsMarkedHandover(context: JsHostContext, batchTail: boolean): Promise<boolean> {
    // A batch may omit a marked tail. The current marked recording always needs 0004.
    if (!await this.readCapability('CHAR_LOCAL_WIFI_MARKERS', context, batchTail)) return false;
    if (!batchTail && !this.options.delivery?.markedControlGrant) return false;
    // Ordinary preflight has already checked 0005 for mixed batches.
    const handover = this.options.delivery?.handoverGrant ? this.negotiated
      : await this.readCapability('CHAR_LOCAL_WIFI_HANDOVER', context);
    return handover && this.readCapability('CHAR_LOCAL_WIFI_MARKER_HTTPS', context);
  }

  async requireMarkers(context: JsHostContext, digest: JsValue): Promise<void> {
    if (!this.preflightDone || this.active || !this.options.appendMarker) {
      throw new BotaJsHostError('unsupported_capability', context.operation);
    }
    if (!Array.isArray(digest) || digest.length !== 32 || !digest.every(v => Number.isInteger(v) && v >= 0 && v <= 255)) {
      throw new BotaJsHostError('invalid_marker_context', context.operation);
    }
    const https = await this.supportsMarkedHandover(context, false);
    if (https && (!this.options.onHandoverDispatch || !this.options.ports.randomBytes ||
        !this.options.ports.files?.open || !this.options.ports.localWifi?.supportsHandover)) {
      throw new BotaJsHostError('unsupported_capability', context.operation);
    }
    this.negotiated = https;
    this.markerContextDigest = [...digest];
  }
  run(context: JsHostContext, authorizationSha256: JsValue, manifestLength: string | null = null): Promise<Result | null> {
    if (this.active || !this.preflightDone || this.closed) throw new BotaJsHostError('stale_host_owner', context.operation);
    const abort = () => this.cancel();
    context.signal.addEventListener('abort', abort, { once: true });
    if (context.signal.aborted) abort();
    this.context = { ...context, signal: this.controller.signal };
    this.active = this.transfer(this.context, authorizationSha256, manifestLength).finally(async () => {
      try {
        await this.releaseNetwork();
        if (this.renewalOffset !== undefined) {
          // No continuation on uncertain CLOSE/OFF, owner retirement, or Stop.
          this.check(this.context!);
          this.retireControl();
          if (await this.removeSubscriptions()) throw new BotaJsHostError('cleanup_incomplete', context.operation);
          this.check(this.context!);
          // Return to the authenticated cloud connection only after CLOSE/OFF.
          await this.options.onDurableProgress?.(this.renewalOffset, this.context!);
          this.check(this.context!);
          this.options.ports.localWifi!.controlRenewalRequired!(this.renewalOffset);
        }
      } finally { context.signal.removeEventListener('abort', abort); }
    });
    return this.active;
  }
  assertHealthy(context: JsHostContext): void { this.check(context); }
  cancel(): void { this.handover?.cancel(); this.controller.abort(); this.wake?.(); }
  close(): Promise<void> {
    if (this.closePromise) return this.closePromise;
    this.closed = true;
    this.cancel();
    this.closePromise = (async () => {
      await this.active?.catch(() => undefined);
      let failure: unknown;
      try { await this.releaseNetwork(); } catch (error) { failure = error; }
      const removalFailure = await this.removeSubscriptions();
      failure ??= removalFailure;
      if (this.receiverId !== undefined) {
        this.rpc('Free', { id: this.receiverId }); this.receiverId = undefined;
      }
      this.retireControl();
      for (const { frame } of this.queue) frame.fill(0);
      this.queue.length = 0;
      if (failure) throw failure;
    })();
    void this.closePromise.catch(() => { this.closePromise = undefined; });
    return this.closePromise;
  }
  private async removeSubscriptions(): Promise<unknown> {
    let failure: unknown;
    // A failed close remains owned and retryable. Even if a later cleanup
    // succeeds, the failed attempt must not have authorized a successor.
    for (const subscription of [...this.subscriptions].reverse()) {
      try { await subscription.remove(); this.subscriptions.splice(this.subscriptions.indexOf(subscription), 1); }
      catch (error) {
        failure ??= error ?? new BotaJsHostError('cleanup_incomplete', 'TransferRecording');
        this.options.onCleanupFailure(error);
      }
    }
    return failure;
  }
  async removeCheckpoint(context: JsHostContext): Promise<void> {
    await this.step(context, () => this.options.ports.persistence.remove(this.key, context));
    if (this.dispatchStarted) await this.step(context, () => this.options.ports.persistence.remove(this.key + '/handover', context));
  }
  private async transfer(context: JsHostContext, authorizationSha256: JsValue, manifestLength: string | null): Promise<Result | null> {
    const definition = { manifest_length: manifestLength, request: this.request,
      authorization_sha256: authorizationSha256, ...(this.markersRequired && !this.markerHttps
        ? { markers_required: true, marker_context_digest: this.markerContextDigest } : {}) };
    const created = obj(this.rpc('Create', definition));
    this.receiverId = number(created.id);
    // LINK_CLOSE is acknowledged on the same monitor after the transfer signal aborts.
    const controlMonitor = new AbortController();
    const controlContext = { ...context, signal: controlMonitor.signal };
    let phase: 'control' | 'manifest' | 'marker' | 'history' = 'control';
    const accept = (characteristic: string, value: unknown) => {
      if (this.dispatchStarted && (!this.transferred || this.options.isLinkRetired?.())) return;
      if (characteristic === 'CHAR_LOCAL_WIFI_EVENT' && this.controlFinished) return;
      let frame: Uint8Array | undefined;
      try {
        this.options.checkOwner(characteristic === 'CHAR_LOCAL_WIFI_EVENT' ? (this.closeContext ?? controlContext) : context);
        frame = characteristic === 'CHAR_LOCAL_WIFI_EVENT'
          ? bytes(this.rpc('ControlOpen', { id: this.controlId!, bytes: Array.from(bytes(value)) })) : Uint8Array.from(bytes(value));
        if (characteristic === 'CHAR_LOCAL_WIFI_EVENT' && this.closeListener) { this.closeListener(frame); return; }
        if (this.closed || this.controller.signal.aborted) return;
        this.check(context);
        // A verified manifest permits a bounded burst during marker file I/O.
        // Early storage events and all ordinary sessions keep the old limit.
        const queueLimit = phase === 'marker' ? 1024 : 32;
        if (frame.length > 182 || this.queue.length >= queueLimit) throw new BotaJsHostError('payload_too_large', context.operation);
        if (this.transferred) {
          if (characteristic === 'CHAR_RECORDING_TRANSFER_V2') this.options.onTransferEvent(frame);
          return;
        }
        if (phase === 'history' && characteristic === 'CHAR_LOCAL_WIFI_EVENT') {
          this.queue.push({ kind: 'history', frame: frame.slice() });
          this.wake?.();
          return;
        }
        if (this.markerHttps && phase === 'manifest' && characteristic === 'CHAR_LOCAL_WIFI_EVENT' && frame[0] === 0xb2) {
          if (frame.length !== 116) throw new BotaJsHostError('invalid_response', context.operation);
          this.queue.push({kind:'descriptor',frame:frame.slice()});
          this.wake?.();
          return;
        }
        const kind = this.rpc('Event', { bytes: Array.from(frame), session_id: this.request.transport_session_id! });
        const storage = characteristic === 'CHAR_RECORDING_TRANSFER_V2';
        const prepareReply = kind === 'prepared' || storageReply(kind);
        const inPhase = phase === 'marker' ? kind === 'marker' : prepareReply === (phase === 'manifest');
        if (storageReply(kind) !== storage || !inPhase || (kind === 'marker' && !this.markersRequired)) {
          const expected = phase === 'control' ? 'link or eof' : phase === 'marker' || storage ? phase : 'prepared';
          reportOrder('rejected', expected, kind, storage);
          throw new BotaJsHostError('unexpected_event', context.operation);
        }
        this.queue.push({ kind, frame: frame.slice() }); this.wake?.();
      } catch (error) { this.failure ??= error; this.cancel(); }
      finally { frame?.fill(0); }
    };
    const onError = (error: unknown) => { if (this.dispatchStarted) return; this.failure ??= error; this.cancel(); };
    const abortSetup = () => controlMonitor.abort();
    context.signal.addEventListener('abort', abortSetup, { once: true });
    try {
      this.check(context);
      for (const characteristic of ['CHAR_LOCAL_WIFI_EVENT', 'CHAR_RECORDING_TRANSFER_V2']) {
        const monitorContext = characteristic === 'CHAR_LOCAL_WIFI_EVENT' ? controlContext : context;
        // Keep acquired handles even when cancellation wins the awaited subscribe.
        const subscription = await this.options.gatt(context, () => this.options.ports.ble.subscribe(
          this.address(characteristic), value => accept(characteristic, value), monitorContext, onError));
        this.subscriptions.push(subscription); this.check(context);
      }
    } finally {
      context.signal.removeEventListener('abort', abortSetup);
    }
    // The original upload authorization has already consumed its own nonce.
    // Allow at most 270 seconds locally: the device nonce can be 30 seconds old.
    const started = performance.now();
    this.controlDeadline = started + CONTROL_LIFETIME_MS;
    this.controlExpiry = setTimeout(() => this.expire(context), CONTROL_LIFETIME_MS);
    const session = String(this.request.transport_session_id);
    let grant = await this.step(context, () => this.markerHttps
      ? this.options.delivery!.markedControlGrant!(session, authorizationSha256, context)
      : this.negotiated
      ? this.options.delivery!.handoverGrant!(session, authorizationSha256, context)
      : this.options.controlGrant(session, context));
    let admitted: Record<string, JsValue>;
    let markedControl = this.markerHttps ? grant : '';
    const paired = this.negotiated && !this.markerHttps;
    try {
      if (paired && this.options.chain) this.hashEnvelope(JSON.parse(grant).handover_envelope_base64,session);
      admitted = obj(this.rpc(paired ? 'HandoverCreate' : 'ControlCreate', { session_id: session,
        ...(paired ? { owner_revision: this.request.owner_revision! } : {}), response_json: grant }));
    } finally { grant = ''; }
    this.controlId = number(admitted.id);
    if (this.negotiated && performance.now() - started >= 30000) throw new BotaJsHostError('timeout', context.operation);
    if (paired) {
      this.pair = { id: this.controlId, started, duration: number(admitted.duration), grantId: admitted.grantId as number[], prepared: [] };
    }
    const envelope = bytes(admitted.envelope);
    try { await this.options.sendSignedBlob(number(admitted.blobKind), envelope, context); }
    finally { envelope.fill(0); (admitted.envelope as number[]).fill(0); }
    const query = number(this.metadata.LOCAL_WIFI_LINK_QUERY);
    await this.write(bytes(this.rpc('Link', { command: query, session_id: this.request.transport_session_id! })), context);
    const keyProof = await this.next('link', context);
    try {
      const result = obj(this.rpc('LinkState', { bytes: Array.from(keyProof), session_id: this.request.transport_session_id!, command: query }));
      if (result.state !== 0) throw new BotaJsHostError('protocol_rejected', context.operation);
    } finally { keyProof.fill(0); }
    if (this.published || this.negotiated || this.legacyHistory || this.options.transfer?.recoveryOnly === 'history') {
      const key = this.key + '/handover';
      const saved = await this.step(context, () => this.options.ports.persistence.load(key, context));
      if (saved !== null) {
        const row = obj(saved);
        if (row.namespace !== this.options.ports.persistence.namespace || row.scope !== this.options.sink.scope ||
            row.sinkId !== this.options.sink.id) throw new BotaJsHostError('checkpoint_scope_mismatch', context.operation);
        const prior = this.published?.delivery ?? await loadDelivery(this.options, context);
        if (!prior) throw new BotaJsHostError('checkpoint_scope_mismatch', context.operation);
        const old = obj(obj(prior.config).prepare);
        const session_id = this.request.transport_session_id!;
        const grant_id = row.grantId!;
        const frame = this.rpc('ResultQuery', { session_id, old_session_id: row.sessionId ?? old.transport_session_id!, grant_id });
        phase = 'history';
        await this.write(bytes(frame), context);
        const reply = await this.next('history', context);
        const snapshot = this.rpc('ResultRead', { session_id, grant_id, prepared: row.prepared!, bytes: Array.from(reply) });
        phase = 'control';
        const record = { ...row, phase: snapshot === null ? 'unknown' : obj(snapshot).link === 0 ? 'off' : 'failed', snapshot };
        await this.step(context, () => this.options.ports.persistence.save(key, record, context));
        const proof = await this.step(context, () => this.options.ports.persistence.load(key, context));
        if (canonical(proof) !== canonical(record)) throw new BotaJsHostError('checkpoint_commit_mismatch', context.operation);
        if (snapshot !== null && obj(snapshot).link === 4) throw new BotaJsHostError('cleanup_incomplete', context.operation);
        if (!this.published && snapshot !== null && obj(snapshot).phase === 2 &&
            canonical(old.upload_session_uuid!) === canonical(this.request.upload_session_uuid!) && old.owner_revision === this.request.owner_revision &&
            old.transport_session_id === (row.sessionId ?? old.transport_session_id) &&
            canonical(old.authorization_sha256!) === canonical(authorizationSha256)) {
          const complete = { ...prior, eof: obj(snapshot).evidence!, local_bytes: this.request.ciphertext_length! };
          const recovered = await this.verifyStoredDelivery(complete, authorizationSha256, context);
          await saveDelivery(this.options, complete, context);
          this.published = recovered;
        }
      }
    }
    if (this.published) {
      this.transferred = true;
      return { manifest: Uint8Array.from(Buffer.from(String(this.published.delivery.manifest_base64), 'base64')),
        evidence: this.published.evidence };
    }
    if (this.options.transfer?.recoveryOnly) throw new BotaJsHostError('BOTA_UPLOAD_WIFI_CONFIRMATION_REQUIRED', context.operation);
    this.controlAttempted = true;
    const prepare = {transport_session_id:session,recording_uuid:this.request.recording!,
      recording_generation:this.request.recording_generation!,owner_revision:this.request.owner_revision!,
      upload_session_uuid:this.request.upload_session_uuid!,authorization_sha256:authorizationSha256};
    const frame = this.markerHttps ? this.rpc('MarkerHttpsPrepare',{prepare}) : created.frame;
    await this.write(bytes(frame), context, () => { phase = 'manifest'; });
    const prepared = Array.from(await this.next('prepared', context));
    this.rpc('Prepared', { id: this.receiverId, bytes: prepared });
    if (this.pair) this.pair.prepared = prepared;
    const manifestFrames: number[][] = [];
    for (;;) {
      const fragment = Array.from(await this.next('manifest', context));
      const complete = this.rpc('Manifest', { id: this.receiverId, bytes: fragment });
      if (this.negotiated) manifestFrames.push(fragment);
      if (complete === true) break;
    }
    if (this.markerHttps) {
      this.descriptor = await this.next('descriptor', context);
      const [probe] = this.rpc('MarkerHttpsCreate', {prepare,context_digest:this.markerContextDigest,
        descriptor:Array.from(this.descriptor)}) as number[];
      this.rpc('MarkerHttpsFree',{id:probe!});
    } else if (this.markersRequired) {
      phase = 'marker';
      await this.receiveMarkers(context);
    }
    phase = 'control';
    // The bounded FIFO may already contain a duplicate PREPARED or extra fragment.
    if (this.queue.length) {
      reportOrder('rejected', this.markersRequired ? 'end of markers' : 'end of manifest', this.queue[0]!.kind);
      throw new BotaJsHostError('unexpected_event', context.operation);
    }
    const journal = await this.step(context, () => this.options.ports.persistence.load(this.key, context));
    const saved = journal === null ? null : obj(journal);
    if (saved && (saved.scope !== this.options.sink.scope || saved.sinkId !== this.options.sink.id)) {
      throw new BotaJsHostError('checkpoint_scope_mismatch', context.operation);
    }
    let checkpoint = saved?.checkpoint ?? null;
    let rebased = false;
    const prior = this.options.savedTransfer;
    const bleKey = 'encrypted-upload-v2/' + this.options.journalKey;
    if (prior?.transport === 'local_wifi' && canonical(journal) !== canonical(prior.journal)) {
      throw new BotaJsHostError('checkpoint_scope_mismatch', context.operation);
    }
    if (prior?.transport === 'ble') {
      if (saved) throw new BotaJsHostError('checkpoint_scope_mismatch', context.operation);
      const current = await this.step(context, () => this.options.ports.persistence.load(bleKey, context));
      if (canonical(current) !== canonical(prior.journal)) throw new BotaJsHostError('checkpoint_scope_mismatch', context.operation);
      checkpoint = this.rpc('ImportBle', { id: this.receiverId, checkpoint: prior.checkpoint,
        recovery: handoffProof(this.options.transfer, this.request) });
      rebased = true;
    } else if (checkpoint !== null && this.options.recovery) {
      const recovery = await this.step(context, () => this.options.recovery!(checkpoint, context));
      if (recovery !== null) {
        checkpoint = this.rpc('Rebase', { id: this.receiverId, checkpoint, recovery });
        rebased = true;
      }
    }
    const prefix = decimal(this.rpc('Prefix', { id: this.receiverId, checkpoint }));
    const proof = await this.options.inspect(prefix, false, context);
    this.check(context);
    const registration = (this.options.delivery?.handoverGrant || this.options.delivery?.markedControlGrant) &&
      !this.negotiated ? undefined : this.options.delivery;
    if (registration) {
      const request = this.rpc('OfferDelivery', { id: this.receiverId });
      let previous = await this.step(context, () => loadDelivery(this.options, context));
      const predecessor = this.options.transfer?.previousOwner;
      if (previous && predecessor && !previous.eof) {
        const before = obj(obj(previous.acceptance).identity);
        const next = obj(obj(request).identity);
        if (before.session_id === predecessor.sessionId && before.owner_revision === predecessor.ownerRevision &&
            before.session_id !== next.session_id && number(next.owner_revision) > predecessor.ownerRevision) {
          // The managed recovery journal proves this exact successor. Only the
          // verified file prefix crosses owners. The new manifest needs its own acceptance.
          this.rpc('DeliveryAction', { delivery: previous, expected: previous.config, now_ms: String(registration.now()), wake: true });
          previous = null;
        }
      }
      const marked = this.markerHttps ? {descriptor:this.descriptor!,controlEnvelope:JSON.parse(markedControl).envelope_base64 as string} : undefined;
      let acceptance = await this.step(context, () => registration.accept(request, context, marked));
      if (marked) {
        const reply = obj(acceptance);
        if (reply.descriptor_sha256 !== markerDigest(this.options.core,marked.descriptor,session).toString('hex')) {
          throw new BotaJsHostError('identity_mismatch',context.operation);
        }
        if (!reply.grant) throw new BotaJsHostError('local_wifi_outcome_unknown',context.operation);
        const grant = obj(reply.grant);
        this.hashEnvelope(grant.handover_envelope_base64,session);
        if (grant.control !== undefined) throw new BotaJsHostError('invalid_response',context.operation);
        const active = obj(this.rpc('MarkedHandoverCreate',{session_id:session,owner_revision:this.request.owner_revision!,
          response_json:JSON.stringify({...grant,control:JSON.parse(markedControl)})}));
        markedControl = '';
        const id = number(active.id);
        this.rpc('ControlFree',{id});
        this.pair = {id,started,duration:number(active.duration),grantId:active.grantId as number[],prepared};
        acceptance = {identity:reply.identity!,delivery_id:reply.delivery_id!,state:reply.state!};
      }
      this.delivery = this.rpc('AcceptDelivery', { id: this.receiverId, acceptance, previous, now_ms: String(registration.now()) });
      if (this.markerHttps) {
        const key = this.key + '/marker-snapshot';
        const snapshot = {scope:this.options.sink.scope,deliveryId:obj(acceptance).delivery_id!,descriptor:Array.from(this.descriptor!),
          contextDigest:this.markerContextDigest,identity:obj(acceptance).identity!};
        await this.step(context, () => this.options.ports.persistence.save(key,snapshot,context));
        const stored = await this.step(context, () => this.options.ports.persistence.load(key,context));
        if (canonical(stored) !== canonical(snapshot)) throw new BotaJsHostError('checkpoint_commit_mismatch',context.operation);
      }
      await this.step(context, () => saveDelivery(this.options, this.delivery, context));
    }
    const plan = obj(this.rpc('Resume', { id: this.receiverId, checkpoint,
      proof: { byte_length: proof.length, prefix_sha256: proof.sha256 } }));
    if ((plan.download === true || this.negotiated) && this.options.allowHotspotJoin === false) {
      // Receipt delivery may need the original channel. Never join a hotspot
      // implicitly when the user selected BLE.
      throw new BotaJsHostError('BOTA_UPLOAD_WIFI_CONFIRMATION_REQUIRED', context.operation);
    }
    if (plan.truncate_to !== null) await this.step(context, () => this.options.ports.files!.truncate(
      this.options.sink, decimal(plan.truncate_to), context));
    // Commit only after Rust verifies the retained prefix against actual bytes.
    // A crash before or after this write retains the provider's recovery lineage.
    if (rebased) await this.saveCheckpoint(checkpoint, context);
    // Keep the last peer-confirmed window available across partial Wi-Fi
    // downloads, including a reconnect or a rotation of the Wi-Fi grant.
    const ble = prior?.transport === 'ble' ? prior : prior?.priorBle;
    const deferRetirement = ble && this.options.transfer?.blePrefixResume === true
      && !this.options.transfer.published && ble.checkpoint.next_ciphertext_offset !== '0';
    const retire = () => this.step(context, () =>
      retireCheckpoint(this.options.ports.persistence, bleKey, context, ble!.journal));
    if (ble && !deferRetirement) await retire();
    if (plan.download === true || this.negotiated) {
      this.durableCheckpoint = checkpoint;
      const resume = async () => {
        const journal = await this.step(context, () => this.options.ports.persistence.load(this.key, context));
        const checkpoint = this.durableCheckpoint;
        const expected = checkpoint === null ? null : { scope: this.options.sink.scope, sinkId: this.options.sink.id, checkpoint };
        if (canonical(journal) !== canonical(expected)) throw new BotaJsHostError('checkpoint_commit_mismatch', context.operation);
        const next = number(obj(this.rpc('Create', definition)).id);
        this.rpc('Free', { id: this.receiverId! });
        this.receiverId = next;
        this.rpc('Prepared', { id: next, bytes: prepared });
        for (const frame of manifestFrames) this.rpc('Manifest', { id: next, bytes: frame });
        const prefix = decimal(this.rpc('Prefix', { id: next, checkpoint }));
        const actual = await this.step(context, () => this.options.inspect(prefix, false, context,
          prefix === this.request.ciphertext_length));
        const resumed = obj(this.rpc('Resume', { id: next, checkpoint,
          proof: { byte_length: actual.length, prefix_sha256: actual.sha256 } }));
        if (resumed.truncate_to !== null || resumed.path !== plan.path || resumed.etag !== plan.etag ||
            decimal(resumed.offset) !== prefix || (resumed.download !== true && prefix !== this.request.ciphertext_length)) {
          throw new BotaJsHostError('checkpoint_commit_mismatch', context.operation);
        }
        return resumed;
      };
      if (this.options.chain) {
        const result = await this.stageBatch(this.options.chain,plan,resume,context);
        if (result && deferRetirement) await retire();
        return result;
      }
      await this.download(plan,context,resume);
    }
    if (deferRetirement) await retire();
    const finish = bytes(this.rpc('Finish', { id: this.receiverId }));
    let evidence: number[];
    if (this.handover) evidence = await this.handover.finish(context, Array.from(finish));
    else { await this.write(finish, context); evidence = Array.from(await this.next('eof', context)); }
    return this.complete(evidence,context,registration);
  }
  private async complete(evidence: number[], context: JsHostContext, registration?: LocalWifiRegistration) {
    const eof = { id: this.receiverId!, bytes: evidence };
    const result = registration
      ? obj(this.rpc('CompleteDelivery', { ...eof, delivery: this.delivery, now_ms: String(registration.now()) }))
      : obj(this.rpc('Eof', eof));
    if (registration) {
      this.delivery = result.delivery!;
      await this.step(context, () => saveDelivery(this.options, this.delivery, context));
    }
    this.transferred = true;
    return { manifest: bytes(result.manifest), evidence: result.evidence! };
  }
  private async installBatch(batchId:string, count:number, envelope:Uint8Array, context:JsHostContext) {
    const endpoint = this.batchAddress(!!this.options.chain?.pages);
    const plan = obj(this.rpc('BatchInstall', {
      batch_id: Array.from(Buffer.from(batchId, 'hex')), count, bytes: Array.from(envelope),
      maximum_write_bytes: this.options.maximumWriteBytes,
    }));
    const frames = plan.frames;
    if (!Array.isArray(frames) || !frames.length) throw new BotaJsHostError('invalid_response', context.operation);
    try {
      for (const frame of frames) {
        const data = Buffer.from(bytes(frame));
        try {
          await this.step(context, () => this.options.gatt(context, () => this.options.ports.ble.write(endpoint, data, true, context)));
        } finally { data.fill(0); }
      }
    } finally {
      for (const frame of frames) if (Array.isArray(frame)) frame.fill(0);
    }
    const ack = bytes(await this.step(context, () => this.options.gatt(context, () => this.options.ports.ble.read(endpoint, context))));
    if (!Buffer.from(bytes(plan.acknowledgement)).equals(Buffer.from(ack))) {
      throw new BotaJsHostError('identity_mismatch', context.operation);
    }
  }

  private async stageBatch(chain:BatchChain, plan:Plan, resume:()=>Promise<Plan>, context:JsHostContext):Promise<Result | null> {
    const pair = this.pair;
    if (!pair || !this.envelopeHash || !this.options.recordingId || !this.delivery)
      throw new BotaJsHostError('unsupported_capability',context.operation);
    const acceptance = obj(obj(this.delivery).acceptance), identity = obj(acceptance.identity);
    const item:BatchMember = {
      id:String(acceptance.delivery_id), deliveryId:String(acceptance.delivery_id),
      recordingId:this.options.recordingId, sessionId:String(identity.session_id),
      authorizationSha256:String(identity.authorization_sha256), manifestSha256:String(identity.manifest_sha256),
      revision:number(identity.owner_revision), envelopeSha256:this.envelopeHash, marked:this.markerHttps,
      descriptorSha256:this.descriptor ? markerDigest(this.options.core,this.descriptor,String(this.request.transport_session_id)).toString('hex') : null,
      deadline:pair.started + pair.duration * 1000, path:String(plan.path),etag:String(plan.etag),
    };
    this.staged = {item,plan,resume};
    chain.members.push(this);
    await this.options.accepted?.();
    if (chain.members.length < chain.count) {
      const error = await this.removeSubscriptions();
      if (error) throw error;
      // No LINK_OPEN for intermediate contexts. Firmware expires uncommitted staging.
      this.controlAttempted = false;
      await chain.next(chain.members.length - 1,chain,context.signal);
    } else {
      await this.runBatch(chain,context);
    }
    // Only a settled scheduler outcome may leave a sibling without an EOF.
    // The leader still needs its own evidence to finish the parent transfer.
    if (this.staged.result === undefined || (this === chain.members[0] && !this.staged.result))
      throw new BotaJsHostError('local_wifi_interrupted', context.operation);
    return this.staged.result;
  }

  private async runBatch(chain: BatchChain, context: JsHostContext) {
    const members = chain.members, first = members[0]!;
    const items = members.map(m => m.staged!.item);
    const batchId = chain.pages?.[0]?.batchId ?? Buffer.from(await this.options.ports.randomBytes!(16)).toString('hex');
    const pageIds = chain.pages?.flatMap(page => Array<string>(page.count).fill(page.batchId));
    const now = () => performance.now();
    const joinBy = Math.min(...members.map(m => Math.min(m.controlDeadline,
      m.staged!.item.deadline, now() + (m.options.delivery!.admissionRemainingMs?.() ?? 0))));
    let admission = joinBy;
    let batchDeadline: number;
    // The scheduler caps each grant by its signed page. Keep the same limits
    // for TAKEOVER, skipped members, FINISH and cleanup retries.
    let deadlines: readonly number[];
    let current = first;
    let lease: JsLocalWifiLease;
    const check = (ctx:JsHostContext) => { for (const m of members) m.check(ctx); };
    const select = async (index: number, ctx: JsHostContext) => {
      const m = members[index]!;
      const pair = m.pair!;
      const handover = m.handover = new Handover(pair.id,pair.grantId,pair.prepared,pair.started,pair.duration,lease,
        (op,v)=>m.rpc(op,v),async()=>m.options.ports.randomBytes!(16),check,batchDeadline,deadlines[index]!);
      const cutoff = m === first ? admission : deadlines[index]!;
      if (now() >= handover.readDeadline || (m === first && now() >= admission - 30000)) throw new BotaJsHostError('timeout',ctx.operation);
      // If TAKEOVER has an unknown outcome, never close on the previous member.
      current = m;
      await handover.takeover(ctx,cutoff,()=>{
        check(ctx);
        if (m !== first) return;
        if (now() >= admission - 30000) throw new BotaJsHostError('timeout',ctx.operation);
        first.options.onHandoverDispatch!(ctx);
        for (const member of members) {
          member.dispatchStarted = true;
          member.controlAttempted = false;
          member.options.delivery!.onDispatch?.();
        }
      });
    };
    try {
      const outcome = await chain.download({
        core: this.options.core,
        batchId,items,joinBy,deadline:Math.max(...items.map(i=>i.deadline)),now,checkOwner:check,
        pages:chain.pages,
        install:(data,c,page)=>this.installBatch(page.batchId,page.count,data,c),
        join:async (c,until)=>{
          if (now() >= until - 30000) throw new BotaJsHostError('timeout',c.operation);
          const ready = await this.join(c);
          admission = Math.min(admission,ready.readyDeadline,until);
          lease = this.lease!;
          this.lease = undefined;
          return lease;
        },
        persist:async (phase,c)=>{
          for (const [index,m] of members.entries()) {
            const pair = m.pair!, key = m.key+'/handover', store = m.options.ports.persistence;
            const snapshot = {namespace:store.namespace,scope:m.options.sink.scope,sinkId:m.options.sink.id,
              sessionId:m.request.transport_session_id!,grantId:pair.grantId,prepared:pair.prepared,
              phase,prefix:m.staged!.plan.offset!,batchId:pageIds?.[index] ?? batchId};
            await m.step(c,()=>store.save(key,snapshot,c));
            if (canonical(await store.load(key,c)) !== canonical(snapshot))
              throw new BotaJsHostError('checkpoint_commit_mismatch',c.operation);
          }
        },
        onActive: () => {
          for (const member of members) member.options.delivery!.onActive?.();
        },
        control:{
          takeover:async (_,c,end,limits)=>{
            batchDeadline = end;
            deadlines = limits;
            await select(0,c);
            // Authenticated ACTIVE ends admission. Keep the user prompt behind
            // network commit and durable readback of every member below.
            if (this.expiry) clearTimeout(this.expiry);
            for (const member of members) member.retireControl();
            return {batchId,phase:'active'};
          },
          select:async (_,item,c)=>{
            const index = items.findIndex(i=>i.id===item.id);
            if (index > 0) {
              const from=members.indexOf(current);
              // The device independently enforces signed deadlines before accepting a gap.
              if (from<0 || from>=index ||
                  members.slice(from,index).some((m,i)=>!m.staged!.result && now()<deadlines[from+i]!))
                throw new BotaJsHostError('local_wifi_interrupted',c.operation);
              await select(index,c);
            }
            return {batchId,id:current.staged!.item.id,revision:current.staged!.item.revision,phase:'selected'};
          },
          finish:async (_,item,data,c)=>{
            const eof = await current.handover!.finish(c,Array.from(data));
            if (!current.handover!.finished) throw new BotaJsHostError('protocol_rejected',c.operation);
            return {batchId,id:item.id,revision:item.revision,phase:'finished',eof:Uint8Array.from(eof)};
          },
          release:async (_,action,c)=>{
            if (action === 'stop') {
              current.handover?.cancel();
              await current.handover?.release(c);
              return;
            }
            // Only a completed schedule can skip an expired tail. A CLOSE
            // requires a durable FINISH and a still-valid grant for that item.
            for (let i = members.indexOf(current); i >= 0; --i) {
              const { staged, handover } = members[i]!;
              if (staged?.result && handover?.finished && handover.remainingMs > 0) {
                await handover.release(c);
                return;
              }
            }
            throw new BotaJsHostError('local_wifi_interrupted', c.operation);
          },
        },
        receive:async (_,reader,c)=>{
          current.lease = {open:reader.open,close:async()=>{},
            // Rejoin the same AP for its remaining lifetime. The reader still
            // enforces this member's earlier signed cutoff.
            rejoinHandover:lease.rejoinHandover
              ? (_,ctx)=>lease.rejoinHandover!(Math.floor(batchDeadline-now()),ctx) : undefined};
          const {plan,resume} = current.staged!;
          if (current !== first) current.options.onProgress?.(decimal(plan.offset),decimal(current.request.ciphertext_length));
          try {
            await current.receiveAuthorized(plan,c,resume,current.handover!.readDeadline);
            return bytes(current.rpc('Finish',{id:current.receiverId!}));
          } finally { current.lease = undefined; }
        },
        saveEof:async (_,eof,c)=>{
          current.staged!.result = await current.complete(Array.from(eof),c,current.options.delivery);
          await current.options.stored?.();
        },
      },context);
      const pending = new Set(outcome.pending);
      for (const member of members) {
        const staged = member.staged!;
        if (pending.has(staged.item.id) && staged.result === undefined) staged.result = null;
      }
    } finally {
      // Only the scheduler owns STOP/CLOSE and the joined network lease.
      for (const m of members) m.handover = undefined;
    }
  }

  private async receiveMarkers(context: JsHostContext): Promise<void> {
    for (;;) {
      const frame = await this.next('marker', context);
      let result: JsValue;
      try { result = this.rpc('Marker', { id: this.receiverId!, bytes: Array.from(frame) }); }
      finally { frame.fill(0); }
      if (result === null) continue;
      const fields = obj(result);
      // Persist one complete document at a time. Rust advances only on readback.
      try { await this.step(context, () => this.options.appendMarker!(fields, context)); }
      finally { if (Array.isArray(fields.document)) fields.document.fill(0); }
      if (this.rpc('MarkerSaved', { id: this.receiverId!, index: number(fields.document_index) }) === true) return;
    }
  }
  private expire(context: JsHostContext): void {
    if (context.signal.aborted || this.controlFinished || this.transferred) return;
    try { this.options.ports.localWifi?.controlExpired?.(this.progressSaved); }
    finally { this.cancel(); }
  }
  private durableCheckpoint: JsValue = null;
  private async join(context: JsHostContext) {
    const command = number(this.metadata.LOCAL_WIFI_LINK_OPEN);
    await this.write(bytes(this.rpc('Link', { command, session_id: this.request.transport_session_id! })), context);
    const linkDeadline = Date.now() + number(this.metadata.operationTimeoutMs);
    for (;;) {
      const frame = await this.next('link', context, linkDeadline);
      let link: Record<string, JsValue>;
      try { link = obj(this.rpc('LinkState', { bytes: Array.from(frame), session_id: this.request.transport_session_id!, command })); }
      finally { frame.fill(0); }
      if (link.state === 1) continue;
      if (link.state !== 2 || !link.material) throw new BotaJsHostError('protocol_rejected', context.operation);
      const m = obj(link.material);
      this.material = { ssid: String(m.ssid), password: bytes(m.password), ipv4: m.ipv4 as number[],
        port: number(m.port), expiresInSeconds: number(m.expiresInSeconds), tlsSpkiSha256: bytes(m.tlsSpkiSha256), downloadToken: bytes(m.downloadToken) };
      // Scrub transient arrays after copying into the ephemeral native-port input.
      for (const key of ['password', 'tlsSpkiSha256', 'downloadToken']) (m[key] as number[]).fill(0);
      break;
    }
    const ttl = Math.min(this.material.expiresInSeconds, 2147483) * 1000;
    const readyDeadline = performance.now() + ttl;
    this.expiry = setTimeout(() => this.expire(context), ttl);
    // Reserve one normal CLOSE/OFF timeout. Short READY leases keep half their
    // lifetime for useful work. Starting the hotspot never resets the control clock.
    const reserve = number(this.metadata.operationTimeoutMs);
    const renewAt = Math.min(this.controlDeadline - reserve, readyDeadline - Math.min(reserve, ttl / 2));
    // READY cannot extend the lifetime of the original control key, even when
    // Android suspends JS timers. The native reader enforces the shorter deadline.
    const remaining = this.controlDeadline - performance.now();
    if (remaining <= 0) throw new BotaJsHostError('timeout', context.operation);
    this.lease = await this.options.ports.localWifi!.join(this.material, context, remaining, () => this.progressSaved); this.check(context);
    return {readyDeadline,renewAt};
  }
  private async download(plan: Record<string, JsValue>, context: JsHostContext,
    resume: () => Promise<Record<string, JsValue>>): Promise<void> {
    let {readyDeadline,renewAt} = await this.join(context);
    if (this.pair) {
      const pair = this.pair;
      const admission = Math.min(readyDeadline, this.controlDeadline, pair.started + pair.duration * 1000,
        performance.now() + (this.options.delivery?.admissionRemainingMs?.() ?? Infinity));
      if (performance.now() >= admission - 30000) throw new BotaJsHostError('timeout', context.operation);
      const key = this.key + '/handover';
      const row = { namespace: this.options.ports.persistence.namespace, scope: this.options.sink.scope, sinkId: this.options.sink.id,
        sessionId: this.request.transport_session_id!, grantId: pair.grantId, prepared: pair.prepared, phase: 'pending', prefix: plan.offset! };
      const persist = async (phase: string) => {
        const snapshot = { ...row, phase };
        await this.step(context, () => this.options.ports.persistence.save(key, snapshot, context));
        const saved = await this.step(context, () => this.options.ports.persistence.load(key, context));
        if (canonical(snapshot) !== canonical(saved)) throw new BotaJsHostError('checkpoint_commit_mismatch', context.operation);
      };
      const handover = this.handover = new Handover(pair.id, pair.grantId, pair.prepared, pair.started,
        pair.duration, this.lease!, (op, value) => this.rpc(op, value),
        async () => this.options.ports.randomBytes!(16), c => this.options.checkOwner(c));
      await persist('pending');
      await handover.takeover(context, admission, () => {
        this.check(context);
        if (performance.now() >= admission - 30000) throw new BotaJsHostError('timeout', context.operation);
        if ((this.options.delivery?.admissionRemainingMs?.() ?? Infinity) <= 0) {
          throw new BotaJsHostError('BOTA_UPLOAD_EXPIRED', context.operation);
        }
        this.options.onHandoverDispatch!(context);
        this.dispatchStarted = true;
        this.controlAttempted = false;
        this.options.delivery!.onDispatch?.();
      });
      this.check(context);
      this.retireControl();
      if (this.expiry) clearTimeout(this.expiry);
      this.expiry = setTimeout(() => this.cancel(), Math.max(0, handover.remainingMs));
      renewAt = handover.readDeadline;
      await persist('active');
      this.check(context);
      if (performance.now() >= renewAt) throw new BotaJsHostError('timeout', context.operation);
      this.options.delivery!.onActive?.();
    }
    await this.receiveAuthorized(plan,context,resume,renewAt);
  }
  private async receiveAuthorized(plan:Plan, context:JsHostContext, resume:()=>Promise<Plan>, renewAt:number) {
    const handover = this.handover;
    let retries = 0;
    if (handover) {
      if (this.markerHttps) {
        const delivery = obj(this.delivery);
        const core = this.options.core, checkOwner = (c:JsHostContext) => {
          this.check(c);
          if (performance.now() >= handover.readDeadline) throw new BotaJsHostError('timeout',c.operation);
        };
        const snapshotKey = markerSnapshotKey(this.options.journalKey,String(obj(delivery.acceptance).delivery_id));
        await downloadMarkerBundle({core,lease:this.lease!,checkOwner,batchDeadline:handover.batchDeadline,
          remainingMs: () => handover.remainingMs, consumeRetry: () => retries++ < 2,
          admission:{format:'bota-local-wifi-handover-marked-v1',phase:'ACTIVE',durable:true,
            descriptor:this.descriptor!,contextDigest:bytes(this.markerContextDigest),prepare:obj(delivery.config).prepare!},
          verifyActive:async c => {
            const end = await handover.verifyActive(c);
            renewAt = Math.min(renewAt,handover.readDeadline);
            return end;
          },
          ...markerHttpsFiles({core,files:this.options.ports.files!,checkOwner,snapshotKey,
            scope:this.options.sink.scope,audioId:this.options.sink.id}),
        }, context);
        checkOwner(context);
      }
      if (plan.download !== true) return;
      if (performance.now() >= renewAt) throw new BotaJsHostError('timeout', context.operation);
    }
    for (;; retries++) {
      this.check(context);
      if (this.handover && performance.now() >= renewAt) throw new BotaJsHostError('timeout', context.operation);
      try {
        await this.readRange(plan, context, renewAt);
        break;
      } catch (error) {
        this.check(context);
        const code = (error as { code?: string })?.code;
        const lost = code === 'local_wifi_lease_lost';
        if (!this.handover || retries >= 2 || (lost ? !this.lease?.rejoinHandover : code !== 'local_wifi_interrupted') ||
            performance.now() >= renewAt) throw error;
        if (this.reader) {
          await this.reader.close();
          this.reader = undefined;
        }
        this.check(context);
        if (lost) {
          await this.lease!.rejoinHandover!(this.handover.remainingMs, context);
          this.check(context);
        }
        await this.handover.verifyActive(context);
        renewAt = Math.min(renewAt, this.handover.readDeadline);
        this.check(context);
        plan = await resume();
        if (plan.download === false) return;
      }
    }
  }
  private async readRange(plan: Record<string, JsValue>, context: JsHostContext, renewAt: number) {
    this.reader = await this.lease!.open({ path: String(plan.path), offset: decimal(plan.offset), etag: String(plan.etag) }, context); this.check(context);
    this.rpc('Response', { id: this.receiverId!, response: this.reader.response as unknown as JsValue });
    if (!this.handover && !this.options.ports.localWifi!.controlRenewalRequired) {
      await this.receive(decimal(plan.offset), context);
    } else {
      // A single alarm for the whole download. It can stop a stalled read,
      // never a file append, fsync, digest or journal replacement.
      const read = new AbortController();
      const stop = () => read.abort();
      context.signal.addEventListener('abort', stop, { once: true });
      const timer = setTimeout(stop, Math.max(0, renewAt - performance.now()));
      try { await this.receive(decimal(plan.offset), context, { renewAt, read: { ...context, signal: read.signal } }); }
      finally {
        clearTimeout(timer);
        context.signal.removeEventListener('abort', stop);
      }
    }
    await this.reader.close(); this.reader = undefined;
    this.check(context); this.rpc('ReaderClosed', { id: this.receiverId! });
  }
  private async receive(startOffset: string, context: JsHostContext,
    rotation?: { renewAt: number; read: JsHostContext }): Promise<void> {
    let offset = BigInt(startOffset);
    for (;;) {
      const value = await this.readChunk(context, offset.toString(), rotation);
      if (value === null) break;
      try {
        const start = decimal(this.rpc('Chunk', { id: this.receiverId!, length: value.length }));
        const files = this.options.ports.files!;
        offset += BigInt(value.length);
        const end = offset.toString();
        const final = end === this.request.ciphertext_length;
        let proof;
        if (!final && files.appendVerified && files.inspectPrefix) {
          // The native port syncs and verifies the appended bytes before returning.
          proof = verifiedPrefix(await this.step(context, () =>
            files.appendVerified!(this.options.sink, start, value, context)), end);
        } else {
          await this.step(context, () => files.append(this.options.sink, start, value, context));
          proof = await this.options.inspect(end, true, context, final);
        }
        this.check(context);
        const checkpoint = this.rpc('Flushed', { id: this.receiverId!, proof: { byte_length: proof.length, prefix_sha256: proof.sha256 } });
        await this.saveCheckpoint(checkpoint, context);
        this.rpc('Saved', { id: this.receiverId!, checkpoint });
        this.durableCheckpoint = checkpoint;
        if (this.options.delivery && this.delivery !== null) {
          this.delivery = this.rpc('DeliveryProgress', { delivery: this.delivery, bytes: end, now_ms: String(this.options.delivery.now()) });
          await this.step(context, () => saveDelivery(this.options, this.delivery, context));
        }
        this.progressSaved = true;
        // Report new durable bytes only. Final byte progress ends the switch
        // window, while FINISH and the device receipt still gate completion.
        this.options.onProgress?.(end, decimal(this.request.ciphertext_length));
      } finally { value.fill(0); }
    }
  }
  private async readChunk(context: JsHostContext, offset: string,
    rotation?: { renewAt: number; read: JsHostContext }): Promise<Uint8Array | null> {
    // Inherited bytes alone never trigger renewal. After the last chunk,
    // reader EOF, FINISH and the receipt path must still run normally.
    if (!rotation || (!this.handover && (!this.progressSaved || offset === this.request.ciphertext_length))) {
      return this.step(context, () => this.reader!.read(65536, context));
    }
    this.check(context);
    if (!rotation.read.signal.aborted && performance.now() < rotation.renewAt) {
      try {
        const value = await this.reader!.read(65536, rotation.read);
        this.check(context);
        if (!rotation.read.signal.aborted) return value;
        value?.fill(0);
      } catch (error) {
        if (!rotation.read.signal.aborted || (error as { code?: string })?.code === 'cleanup_incomplete') throw error;
      }
    }
    // Cancellation by the owner, authentication failure and expiry take
    // precedence over a scheduled rotation. Only a Rust Saved prefix qualifies.
    this.check(context);
    if (!this.handover) this.renewalOffset = offset;
    throw new BotaJsHostError('operation_cancelled', context.operation);
  }
  private async saveCheckpoint(checkpoint: JsValue, context: JsHostContext): Promise<void> {
    const journal = { scope: this.options.sink.scope, sinkId: this.options.sink.id, checkpoint };
    const expected = canonical(journal);
    await this.step(context, () => this.options.ports.persistence.save(this.key, JSON.parse(expected) as JsValue, context));
    const actual = await this.step(context, () => this.options.ports.persistence.load(this.key, context));
    if (canonical(actual) !== expected) throw new BotaJsHostError('checkpoint_commit_mismatch', context.operation);
  }
  private async releaseNetwork(): Promise<void> {
    let failure: unknown;
    try { await this.reader?.close(); this.reader = undefined; } catch (error) { failure = error; }
    if (this.pair) {
      const cleanup = { ...this.context!, signal: new AbortController().signal };
      try {
        if (!failure && this.handover) await this.handover.release(cleanup);
      } catch (error) {
        // The original grant stays pending for authenticated history. Never infer OFF.
        if ((error as { code?: string })?.code === 'cleanup_incomplete') failure ??= error;
      } finally {
        this.rpc('HandoverFree', { id: this.pair.id });
        this.pair = undefined;
        this.handover = undefined;
      }
    }
    try { await this.lease?.close(); this.lease = undefined; } catch (error) { failure ??= error; }
    if (this.expiry) clearTimeout(this.expiry);
    if (this.options.isLinkRetired?.()) this.controlAttempted = false;
    if (this.controlAttempted && this.context) {
      const cancellation = new AbortController();
      const cleanup = { ...this.context, signal: cancellation.signal };
      try {
        this.options.checkOwner(cleanup);
        const command = number(this.metadata.LOCAL_WIFI_LINK_CLOSE);
        const plain = bytes(this.rpc('Link', { command, session_id: this.request.transport_session_id! }));
        const frame = this.seal(plain); plain.fill(0);
        let resolve!: () => void;
        let reject!: (error: unknown) => void;
        const stopped = new Promise<void>((yes, no) => { resolve = yes; reject = no; });
        void stopped.catch(() => undefined);
        // The same deadline bounds both the submitted GATT write and OFF wait.
        // Cancelling a port must settle its real IO; do not race and abandon it.
        const timer = setTimeout(() => {
          cancellation.abort();
          reject(new BotaJsHostError('timeout', cleanup.operation));
        }, number(this.metadata.operationTimeoutMs));
        this.closeContext = cleanup;
        this.closeListener = value => {
          try {
            this.options.checkOwner(cleanup);
            const state = this.closeState(value, command);
            if (state === undefined) return;
            if (state === 0) resolve();
            else if (state !== 3) reject(new BotaJsHostError('protocol_rejected', cleanup.operation));
          } catch (error) { reject(error); }
        };
        try {
          await this.options.gatt(cleanup, () => this.options.ports.ble.write(this.address('CHAR_LOCAL_WIFI_CONTROL'), frame, true, cleanup));
          await stopped;
          this.controlAttempted = false;
        } finally { clearTimeout(timer); this.closeListener = undefined; this.closeContext = undefined; frame.fill(0); }
      } catch (error) {
        if (this.options.isLinkRetired?.()) this.controlAttempted = false;
        else failure ??= error;
      }
    }
    this.material?.password.fill(0); this.material?.tlsSpkiSha256.fill(0); this.material?.downloadToken.fill(0); this.material = undefined;
    if (failure) {
      this.options.onCleanupFailure(failure);
      throw new BotaJsHostError('cleanup_incomplete', this.context?.operation ?? 'TransferRecording');
    }
    // Cloud publication/receipt keeps its existing owner and storage listener,
    // but no longer needs the hotspot control key or its short expiry timer.
    if (this.transferred && !this.controlAttempted) this.retireControl();
  }
  // Stop can race an earlier reply. ControlOpen already authenticated this frame.
  // Let Rust validate its session and command. Only CLOSE can acknowledge shutdown.
  private closeState(frame: Uint8Array, command: number): JsValue | undefined {
    const input = { bytes: Array.from(frame), session_id: this.request.transport_session_id! };
    try {
      const kind = this.rpc('Event', input);
      if (kind === 'prepared' || kind === 'eof') return;
      try {
        return obj(this.rpc('LinkState', { ...input, command })).state;
      } catch (error) {
        const earlier = obj(this.rpc('LinkState', { ...input, command: number(this.metadata.LOCAL_WIFI_LINK_OPEN) }));
        if (earlier.material) {
          const material = obj(earlier.material);
          for (const key of ['password', 'tlsSpkiSha256', 'downloadToken']) (material[key] as number[]).fill(0);
        }
        if (earlier.state !== 1 && earlier.state !== 2) throw error;
        return;
      }
    } finally { input.bytes.fill(0); }
  }
  private retireControl(): void {
    if (this.controlExpiry) clearTimeout(this.controlExpiry);
    this.controlExpiry = undefined;
    if (this.controlId !== undefined) { this.rpc('ControlFree', { id: this.controlId }); this.controlId = undefined; }
    this.controlFinished = true;
  }
  private async next(kind: string, context: JsHostContext, deadline = Date.now() + number(this.metadata.operationTimeoutMs)): Promise<Uint8Array> {
    let reportedEarly = false;
    for (;;) {
      this.check(context);
      // The storage and control monitors can deliver the same PREPARE's replies
      // in either order. Leave storage chunks in the bounded FIFO until Rust
      // accepts PREPARED. Never skip another control event or extend the deadline.
      const index = kind === 'prepared' ? this.queue.findIndex(entry => !storageReply(entry.kind)) : 0;
      if (kind === 'prepared' && !reportedEarly && this.queue[0]?.kind === 'manifest') {
        reportedEarly = true;
        reportOrder('buffered', kind, 'manifest');
      }
      const entry = this.queue[index];
      if (entry) {
        if (entry.kind !== kind) {
          reportOrder('rejected', kind, entry.kind);
          throw new BotaJsHostError('unexpected_event', context.operation);
        }
        this.queue.splice(index, 1);
        return entry.frame;
      }
      if (Date.now() >= deadline) throw new BotaJsHostError('timeout', context.operation);
      await new Promise<void>(resolve => {
        const timer = setTimeout(() => { this.wake = undefined; resolve(); }, deadline - Date.now());
        this.wake = () => { clearTimeout(timer); this.wake = undefined; resolve(); };
      });
    }
  }
  private address(characteristic: string): GattAddress {
    const service = characteristic === 'CHAR_RECORDING_TRANSFER_V2' ? 'SERVICE_BOTA_STORAGE' : 'SERVICE_BOTA_LOCAL_WIFI';
    return { peripheralId: this.options.peripheralId, serviceUuid: String(this.metadata[service]), characteristicUuid: String(this.metadata[characteristic]) };
  }
  private async write(frame: Uint8Array, context: JsHostContext, onSubmit?: () => void): Promise<void> {
    let wire: Uint8Array | undefined;
    try {
      wire = this.seal(frame);
      await this.step(context, () => this.options.gatt(context, () => {
        onSubmit?.();
        return this.options.ports.ble.write(this.address('CHAR_LOCAL_WIFI_CONTROL'), wire!, true, context);
      }));
    } catch (error) {
      // Rejecting a notification can cancel the still-pending GATT write.
      throw this.failure ?? error;
    } finally { frame.fill(0); wire?.fill(0); }
  }
  private seal(frame: Uint8Array): Uint8Array {
    if (this.controlId === undefined) throw new BotaJsHostError('unsupported_capability', 'TransferRecording');
    return bytes(this.rpc('ControlSeal', { id: this.controlId, bytes: Array.from(frame) }));
  }
  private check(context: JsHostContext): void {
    if (this.failure) throw this.failure;
    if (this.closed || context.signal.aborted) throw new BotaJsHostError('operation_cancelled', context.operation);
    this.options.checkOwner(context);
  }
  private async step<T>(context: JsHostContext, body: () => Promise<T>): Promise<T> { this.check(context); const value = await body(); this.check(context); return value; }
  private rpc(op: string, value: Record<string, JsValue>): JsValue { return this.options.core.codec('localWifiTransfer', { op, ...value }); }
}
function obj(value: JsValue): Record<string, JsValue> { if (!value || Array.isArray(value) || typeof value !== 'object') throw new Error('Invalid local transfer metadata'); return value as Record<string, JsValue>; }
function bytes(value: unknown): Uint8Array { if (value instanceof Uint8Array) return value; if (Array.isArray(value) && value.every(v => Number.isInteger(v) && v >= 0 && v <= 255)) return Uint8Array.from(value); throw new Error('Invalid local transfer bytes'); }
function number(value: JsValue | undefined): number { if (typeof value !== 'number' || !Number.isSafeInteger(value) || value < 0) throw new Error('Invalid local transfer integer'); return value; }
function decimal(value: JsValue | undefined): string { if (typeof value !== 'string' || !/^(0|[1-9][0-9]*)$/.test(value)) throw new Error('Invalid local transfer offset'); return value; }
