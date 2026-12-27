import type { JsHostContext, JsPersistencePort, JsValue, OpaqueHostHandle, RawJsCoreFactory } from './contracts';
import { BotaJsHostError } from './executor';
import { canonical } from './transferCheckpoint';

/** A registered snapshot alone never authorizes a BLE disconnect. */
export interface LocalWifiRegistration {
  releaseDirect?(request: JsValue, context: JsHostContext): Promise<void>;
  handoverGrant?(sessionId: string, digest: JsValue, context: JsHostContext): Promise<string>;
  markedControlGrant?(sessionId:string, digest:JsValue, context:JsHostContext): Promise<string>;
  admissionRemainingMs?(): number;
  onDispatch?(): void;
  onActive?(): void;
  now(): number;
  accept(request: JsValue, context: JsHostContext, marked?: { descriptor: Uint8Array; controlEnvelope: string }): Promise<JsValue>;
}

type Fields = Record<string, JsValue>;
export interface LocalWifiDeliveryOwner {
  readonly core: Pick<RawJsCoreFactory, 'codec'>;
  readonly sink: OpaqueHostHandle;
  readonly journalKey: string;
  readonly ports: { persistence: JsPersistencePort };
  checkOwner(context: JsHostContext): void;
}

export const deliveryKey = (journalKey: string) => 'encrypted-upload-v2/' + journalKey + '/local-wifi/delivery';
const mismatch = () => new BotaJsHostError('checkpoint_scope_mismatch', 'TransferRecording');
function fields(value: JsValue | undefined): Fields {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw mismatch();
  return value as Fields;
}

function guard(owner: LocalWifiDeliveryOwner, context: JsHostContext) {
  if (context.signal.aborted) throw new BotaJsHostError('operation_cancelled', context.operation);
  owner.checkOwner(context);
}

/** Keep the acceptance and EOF independent of the replaceable transport checkpoint. */
async function readRow(owner: LocalWifiDeliveryOwner, context: JsHostContext): Promise<Fields | null> {
  guard(owner, context);
  const stored = await owner.ports.persistence.load(deliveryKey(owner.journalKey), context);
  guard(owner, context);
  if (stored === null) return null;
  const row = fields(stored);
  if (row.scope !== owner.sink.scope || row.sinkId !== owner.sink.id ||
      row.namespace !== owner.ports.persistence.namespace) throw mismatch();
  if (row.phase !== undefined && row.phase !== 'pending_confirmation' && row.phase !== 'stopped') throw mismatch();
  return row;
}

export async function publishedDelivery(owner: LocalWifiDeliveryOwner, context: JsHostContext): Promise<Fields | null> {
  const row = await readRow(owner, context);
  if (!row || row.phase === 'stopped') return null;
  const delivery = fields(row.delivery);
  return delivery.eof ? delivery : null;
}

export async function loadDelivery(owner: LocalWifiDeliveryOwner, context: JsHostContext): Promise<Fields | null> {
  const row = await readRow(owner, context);
  if (row?.phase) throw mismatch();
  return row ? fields(row.delivery) : null;
}

export async function saveDelivery(owner: LocalWifiDeliveryOwner, delivery: JsValue, context: JsHostContext,
  phase?: 'pending_confirmation' | 'stopped'): Promise<void> {
  guard(owner, context);
  const store = owner.ports.persistence;
  const row = { namespace: store.namespace, scope: owner.sink.scope, sinkId: owner.sink.id, delivery, ...(phase ? { phase } : {}) };
  const expected = canonical(row);
  let read;
  if (store.saveAndReadBack) {
    read = await store.saveAndReadBack(deliveryKey(owner.journalKey), row, context);
  } else {
    await store.save(deliveryKey(owner.journalKey), row, context);
    guard(owner, context);
    read = await store.load(deliveryKey(owner.journalKey), context);
  }
  guard(owner, context);
  if (canonical(read) !== expected) throw new BotaJsHostError('checkpoint_commit_mismatch', context.operation);
}

interface WriterAck {
  readonly status: JsValue;
  readonly writer_epoch: string;
}
interface Writer {
  readonly acceptance: JsValue;
  readonly writerEpoch: string;
  checkWriter(): void;
}

/** Cloud-only effects. The caller supplies a current authenticated scope, never a BLE lease.
 * The backend checks the owner and writer epoch again for every mutation. */
export interface LocalWifiRecoveryOwner extends LocalWifiDeliveryOwner {
  readonly expected: JsValue;
  now(): number;
  inspect(length: string, context: JsHostContext): Promise<{ length: string; sha256: JsValue }>;
  status(acceptance: JsValue, context: JsHostContext): Promise<JsValue>;
  ensureMarkers?(acceptance:JsValue):Promise<void>;
  resumeCloud(acceptance: JsValue, context: JsHostContext): Promise<WriterAck & { expires_in_seconds: number; deviceContributing?: boolean }>;
  append(request: Writer & { sink: OpaqueHostHandle; offset: string; length: number }, context: JsHostContext): Promise<WriterAck>;
  submit(request: Writer & { evidence: JsValue; eof: JsValue }, context: JsHostContext): Promise<void>;
}

declare const performance: { now(): number };
const recovering = new Set<string>();
export type LocalWifiRecoveryResult = 'direct_published' | 'return_ble' | 'return_marked_ble' | 'await_device_return' | 'dormant' | 'needs_reconciliation' | 'needs_device' | 'await_publication' | 'pending_confirmation' | 'stopped' | 'pending_upload';

/** One attempt per wake. Keep the durable record until separate receipt/CONFIRM reconciliation. */
export async function resumeLocalWifiDelivery(owner: LocalWifiRecoveryOwner,
  context: JsHostContext, wake: boolean): Promise<LocalWifiRecoveryResult> {
  const lock = JSON.stringify([owner.ports.persistence.namespace, owner.journalKey]);
  if (recovering.has(lock)) throw new BotaJsHostError('BOTA_UPLOAD_BUSY', context.operation);
  recovering.add(lock);
  try {
    const saved = await readRow(owner, context);
    if (!saved) return 'needs_reconciliation';
    let delivery = fields(saved.delivery);
    const expected = owner.expected;
    const acceptance = delivery.acceptance!;
    const rpc = (op: string, args: Fields) => owner.core.codec('localWifiTransfer', { op, delivery, ...args });
    const action = rpc('DeliveryAction', { expected, now_ms: String(owner.now()), wake });
    if (!wake && (saved.phase === 'pending_confirmation' || saved.phase === 'stopped')) return saved.phase;
    if (action === 'dormant') return 'dormant';
    const step = async <T>(effect: () => Promise<T>) => {
      guard(owner, context);
      const value = await effect();
      guard(owner, context);
      return value;
    };
    const reconcile = async (status: JsValue) => {
      const action = rpc('ReconcileDelivery', { expected, status });
      if (action === 'pending_confirmation' || action === 'stopped') {
        if (saved.phase !== action) await saveDelivery(owner, delivery, context, action);
        return action;
      }
      // A stale server view must never reopen a published or revoked writer.
      if (saved.phase) throw mismatch();
      if (action === 'await_publication' && fields(status).state === 'ready' && owner.ensureMarkers) {
        if (!delivery.eof) throw mismatch();
        await step(() => owner.ensureMarkers!(acceptance));
      }
      switch (action) {
        case 'needs_device': case 'await_publication': case 'verify_file': return action;
        default: throw mismatch();
      }
    };
    const status = () => step(() => owner.status(acceptance, context));
    const initial = await reconcile(await status());
    if (initial !== 'verify_file') return initial;
    const size = String(fields(expected).ciphertext_length);
    const file = await step(() => owner.inspect(size, context));
    const evidence = rpc('VerifyDelivery', { expected, proof: { byte_length: file.length, prefix_sha256: file.sha256 } });
    const start = performance.now();
    const lease = await step(() => owner.resumeCloud(acceptance, context));
    const current = await reconcile(lease.status);
    if (current !== 'verify_file') return current;
    if (lease.deviceContributing) {
      if (lease.expires_in_seconds !== 0 || !/^[1-9][0-9]*$/.test(lease.writer_epoch)) throw mismatch();
      return 'pending_upload';
    }
    const limits = { writer_epoch: lease.writer_epoch, expires_in_seconds: lease.expires_in_seconds };
    const plan = (status: JsValue, ack: JsValue = null) => {
      const part = fields(rpc('PlanDeliveryPart', { writer: limits, status, ack }));
      if (typeof part.offset !== 'string' || typeof part.length !== 'number') throw mismatch();
      return { offset: part.offset, length: part.length };
    };
    let part = plan(lease.status);
    const deadline = start + lease.expires_in_seconds * 1000;
    const checkWriter = () => {
      if (performance.now() >= deadline) throw new BotaJsHostError('BOTA_UPLOAD_EXPIRED', context.operation);
    };
    const writer = { acceptance, writerEpoch: lease.writer_epoch, checkWriter };
    const recordProgress = async () => {
      // C can regress after server staging cleanup. Only a new high-water mark is activity.
      if (BigInt(part.offset) <= BigInt(String(delivery.cloud_bytes))) return;
      delivery = fields(rpc('DeliveryProgress', { bytes: part.offset, now_ms: String(owner.now()) }));
      await saveDelivery(owner, delivery, context);
    };
    await recordProgress();
    while (part.length > 0) {
      checkWriter();
      const ack = await step(() => owner.append({ ...writer, sink: owner.sink, ...part }, context));
      if (ack.writer_epoch !== writer.writerEpoch) throw mismatch();
      const next = await reconcile(ack.status);
      if (next !== 'verify_file') return next;
      part = plan(ack.status, { writer_epoch: ack.writer_epoch, previous_offset: part.offset });
      await recordProgress();
    }
    checkWriter();
    await step(() => owner.submit({ ...writer, evidence, eof: delivery.eof! }, context));
    const final = await reconcile(await status());
    return final === 'verify_file' ? 'pending_upload' : final;
  } finally { recovering.delete(lock); }
}
