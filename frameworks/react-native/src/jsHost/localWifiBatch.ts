import { Buffer } from 'buffer';
import type { JsHostContext, RawJsCoreFactory } from './contracts';
import { BotaJsHostError } from './executor';
import type { JsLocalWifiLease, JsLocalWifiReader } from './localWifi';

/** A verified entry from one immutable batch manifest. All deadlines use the
 * N2 monotonic clock. A single-recording grant must never produce this plan. */
export interface BatchRecording {
  readonly id: string;
  readonly revision: number;
  readonly deadline: number;
  readonly path: string;
  readonly etag: string;
  readonly marked: boolean;
}

type ItemReply = Pick<BatchRecording, 'id' | 'revision'> & { batchId: string };
type ControlChannel = Pick<JsLocalWifiLease, 'post'>;
type ReaderPort = Pick<JsLocalWifiLease, 'open'>;

/** Only the authenticated control port can report an uncertain mutation. It
 * retains the original encrypted frame for replay. A timeout is never proof
 * of non-commit and an authorization failure must reject the operation. */
interface PendingReply<T> {
  phase: 'unknown';
  requestId: string;
  status(context: JsHostContext): Promise<{
    requestId: string;
    outcome: 'unknown' | 'absent';
  } | {
    requestId: string;
    outcome: 'committed';
    result: T;
  }>;
  replay(context: JsHostContext): Promise<{ requestId: string; result?: T }>;
}
type BatchResult<T> = Promise<T | PendingReply<T>>;


interface BatchControl {
  takeover(channel: ControlChannel, context: JsHostContext, batchDeadline: number, deadlines: readonly number[]): BatchResult<{ batchId: string; phase: 'active' }>;
  select(channel: ControlChannel, item: BatchRecording, context: JsHostContext):
    BatchResult<ItemReply & { phase: 'selected' | 'expired' | 'revoked' }>;
  finish(channel: ControlChannel, item: BatchRecording, finish: Uint8Array, context: JsHostContext):
    BatchResult<ItemReply & { phase: 'finished'; eof: Uint8Array }>;
  release(channel: ControlChannel, action: 'stop' | 'close', context: JsHostContext): Promise<void>;
}

interface BatchOwner {
  readonly batchId: string;
  readonly deadline: number;
  readonly items: readonly BatchRecording[];
  readonly control: BatchControl;
  now(): number;
  checkOwner(context: JsHostContext): void;
  join(context: JsHostContext): Promise<JsLocalWifiLease>;
  /** Save the batch identity and phase and verify durable readback. */
  persist(phase: 'pending' | 'active', context: JsHostContext): Promise<void>;
  onActive(): void;
  /** Each SDK receiver owns its own verified marker and audio prefixes. */
  receive(item: BatchRecording, reader: ReaderPort, context: JsHostContext): Promise<Uint8Array>;
  /** Verify the exact EOF against the item's PREPARED, then persist and read it back. */
  saveEof(item: BatchRecording, eof: Uint8Array, context: JsHostContext): Promise<void>;
}

export interface BatchMember extends BatchRecording {
  readonly recordingId:string;
  readonly sessionId:string;
  readonly deliveryId:string;
  readonly authorizationSha256:string;
  readonly manifestSha256:string;
  readonly envelopeSha256:string;
  readonly descriptorSha256:string|null;
}

export interface BatchPage {
  readonly batchId: string;
  readonly count: number;
}

export interface BatchAdmission extends Omit<BatchOwner,'items'|'join'> {
  /** Present only after 000B admission. Each page is a normal signed B1. */
  readonly pages?: readonly BatchPage[];
  join(context:JsHostContext, joinDeadline:number):Promise<JsLocalWifiLease>;
  readonly core: Pick<RawJsCoreFactory, 'codec'>;
  readonly items: readonly BatchMember[];
  /** Earliest member control/cloud cutoff on the same monotonic clock as now(). */
  readonly joinBy: number;
  /** The device must authenticate the opaque envelope and match every installed
   * grant. Only an authenticated acknowledgement may resolve this operation. */
  install(envelope:Uint8Array, context:JsHostContext, page:BatchPage):Promise<void>;
}

const hex = (value:string, size:number) => typeof value==='string' && value.length===size &&
  /^[0-9a-f]+$/.test(value) && !/^0+$/.test(value);

export async function downloadAcceptedBatch(owner:BatchAdmission, context:JsHostContext,
  grant:(request:string, firstIndex:number)=>Promise<string>, utcMs:()=>number) {
  const {batchId,joinBy,deadline}=owner;
  const members=owner.items.map(i=>Object.freeze({...i}));
  const pages=(owner.pages ?? [{batchId,count:members.length}]).map(p=>Object.freeze({...p}));
  if (pages[0]?.batchId!==batchId || new Set(pages.map(p=>p.batchId)).size!==pages.length ||
      pages.some(p=>!hex(p.batchId,32) || !Number.isInteger(p.count) || p.count<2 || p.count>8) ||
      pages.reduce((n,p)=>n+p.count,0)!==members.length || !Number.isFinite(joinBy) ||
      !Number.isFinite(deadline) || joinBy>deadline ||
      [new Set(members.map(i=>i.recordingId)),new Set(members.map(i=>i.sessionId)),
       new Set(members.map(i=>i.deliveryId)),new Set(members.map(i=>i.path)),new Set(members.map(i=>i.id))]
        .some(keys=>keys.size!==members.length)) throw mismatch();
  const items=members.map(i=>{
    if (!i.recordingId || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/.test(i.sessionId) ||
        !hex(i.deliveryId,32) || !hex(i.authorizationSha256,64) || !hex(i.manifestSha256,64) ||
        !hex(i.envelopeSha256,64) || !Number.isSafeInteger(i.revision) || i.revision<=0 ||
        !Number.isFinite(i.deadline) || i.deadline<joinBy || i.deadline>deadline ||
        (i.marked ? !i.descriptorSha256 || !hex(i.descriptorSha256,64) : i.descriptorSha256!==null)) throw mismatch();
    return {recording_id:i.recordingId,session_id:i.sessionId,delivery_id:i.deliveryId,owner_revision:i.revision,
      authorization_sha256:i.authorizationSha256,manifest_sha256:i.manifestSha256,envelope_sha256:i.envelopeSha256,
      descriptor_sha256:i.descriptorSha256};
  });
  const check = (until:number) => {
    if (context.signal.aborted) throw failure('operation_cancelled');
    owner.checkOwner(context);
    if (!(owner.now()<until)) throw failure('timeout');
  };
  let joinDeadline=joinBy, end=0, start=0;
  const grants: {page:BatchPage; envelope:Buffer}[]=[];
  try {
    // Validate the entire selection before dispatching any installation or LINK_OPEN.
    for (const page of pages) {
      check(joinDeadline);
      const requestAt=owner.now(), wall=utcMs();
      const slice=items.slice(start,start+page.count);
      const reply=JSON.parse(await grant(JSON.stringify({batch_id:page.batchId,items:slice,
        ...(pages.length>1?{sequence:true}:{})}),start));
      if (reply?.format!=='bota-local-wifi-batch-v1' || reply.batch_id!==page.batchId || !Array.isArray(reply.items) ||
          reply.items.length!==page.count || !Number.isSafeInteger(reply.join_by) ||
          !Number.isSafeInteger(reply.expires_at) || reply.expires_at<reply.join_by ||
          typeof reply.envelope_base64!=='string' || reply.envelope_base64.length>2396 ||
          slice.some((item,n)=>!reply.items[n] || Object.keys(reply.items[n]).length!==Object.keys(item).length ||
            Object.entries(item).some(([key,value])=>reply.items[n][key]!==value))) throw mismatch();
      const envelope=Buffer.from(reply.envelope_base64,'base64');
      grants.push({page,envelope});
      joinDeadline=Math.min(joinDeadline,requestAt+60000,requestAt+(reply.join_by*1000-wall));
      // expires_at is the latest member expiry in this page, never a renewal.
      const pageEnd=requestAt+(reply.expires_at*1000-wall);
      if (envelope.toString('base64')!==reply.envelope_base64 || !Number.isFinite(pageEnd)) throw mismatch();
      try {
        if (owner.core.codec('localWifiTransfer', {
          op:'BatchEnvelope', bytes:Array.from(envelope), count:page.count,
        })!==true) throw mismatch();
      } catch { throw mismatch(); }
      end=Math.max(end,pageEnd);
      for (let i=0;i<page.count;i++) {
        const item=members[start+i]!;
        const until=Math.min(pageEnd,item.deadline);
        members[start+i]=Object.freeze({...item,deadline:until});
      }
      start+=page.count;
    }
    check(joinDeadline);
    // A final ATT response can be lost after the device pins the list.
    await owner.persist('pending',context);
    for (const {page,envelope} of grants) {
      check(joinDeadline);
      await owner.install(envelope,context,page);
    }
    check(joinDeadline);
  } finally { for (const {envelope} of grants) envelope.fill(0); }
  return downloadLocalWifiBatch({batchId,deadline:Math.min(deadline,end),items:members,control:owner.control,
    now:()=>owner.now(),checkOwner:c=>owner.checkOwner(c),onActive:()=>owner.onActive(),
    join:c=>{check(joinDeadline);return owner.join(c,joinDeadline);},
    persist:async (phase,c)=>{if (phase==='pending') check(joinDeadline);else await owner.persist(phase,c);},
    receive:(item,reader,c)=>owner.receive(item,reader,c),saveEof:(item,eof,c)=>owner.saveEof(item,eof,c),
  },context);
}

const failure = (code: string) => new BotaJsHostError(code, 'TransferRecording');
const mismatch = () => failure('identity_mismatch');

/** The receiver can open serial GETs for its own objects only. Keep the network
 * lease and all batch control operations out of the per-recording receiver. */
function itemReaders(lease: JsLocalWifiLease, item: BatchRecording, context: JsHostContext, check: () => void) {
  let active: Promise<JsLocalWifiReader> | undefined;
  let retired = false;
  const guard = () => {
    if (retired || context.signal.aborted) throw failure('operation_cancelled');
    check();
  };
  // Preserve a receiver's shorter timeout as well as the item deadline and batch STOP.
  // Ordinary reads use the same signal throughout, without per-chunk listeners.
  const scoped = async <T>(caller: JsHostContext, run: (ctx: JsHostContext) => Promise<T>): Promise<T> => {
    guard();
    if (caller.operationId !== context.operationId || caller.generation !== context.generation ||
        caller.cancellationId !== context.cancellationId) throw mismatch();
    if (caller.signal === context.signal) return run(context);
    if (caller.signal.aborted) throw failure('operation_cancelled');
    const linked = new AbortController();
    const abort = () => linked.abort();
    context.signal.addEventListener('abort', abort, { once: true });
    caller.signal.addEventListener('abort', abort, { once: true });
    try {
      const result = await run({ ...context, signal: linked.signal });
      if (linked.signal.aborted) throw failure('operation_cancelled');
      return result;
    } finally {
      context.signal.removeEventListener('abort', abort);
      caller.signal.removeEventListener('abort', abort);
    }
  };
  const port: ReaderPort = {
    async open(request, caller) {
      guard();
      if (active) throw failure('operation_in_progress');
      const audio = request.path === item.path && request.etag === item.etag;
      const markers = item.marked && (request.path === item.path + '/markers' ||
        request.path === item.path + '/markers/index');
      if (!audio && !markers) throw mismatch();
      const reader = await scoped(caller, ctx => {
        const pending = lease.open({ ...request }, ctx);
        active = pending;
        return pending.catch(error => {
          if (active === pending) active = undefined;
          throw error;
        });
      });
      const opening = active;
      guard();
      let closing: Promise<void> | undefined;
      return {
        response: reader.response,
        async read(maximum, ctx) {
          if (closing || active !== opening) throw failure('stale_host_owner');
          const bytes = await scoped(ctx, local => reader.read(maximum, local));
          guard();
          if (closing || active !== opening) throw failure('stale_host_owner');
          return bytes;
        },
        close() {
          closing ??= reader.close().then(() => { if (active === opening) active = undefined; });
          return closing;
        },
      };
    },
  };
  return {
    port,
    async drain() {
      retired = true;
      // A rejected open has already joined its socket under the native port contract.
      const reader = await active?.catch(() => undefined);
      if (reader) await reader.close();
    },
  };
}

/** One committed hotspot for an already authorized batch. Selection and an
 * individual FINISH never own AP shutdown or trigger a change of cloud writer. */
export async function downloadLocalWifiBatch(owner: BatchOwner, context: JsHostContext) {
  const { batchId, deadline, control } = owner;
  const items = owner.items.map(item => Object.freeze({ ...item }));
  const completed: string[] = [], pending: string[] = [];
  const check = () => {
    if (context.signal.aborted) throw failure('operation_cancelled');
    owner.checkOwner(context);
    const now = owner.now();
    if (!Number.isFinite(now) || now >= deadline) throw failure('timeout');
  };
  if (!batchId || !Number.isFinite(deadline) || !items.length ||
      new Set(items.map(i => i.id)).size !== items.length ||
      new Set(items.map(i => i.path)).size !== items.length ||
      items.some(i => !i.id || !Number.isSafeInteger(i.revision) || i.revision <= 0 ||
        typeof i.marked !== 'boolean' || !Number.isFinite(i.deadline) || !/^\/recordings\/[A-Za-z0-9-]+\/[0-9]+$/.test(i.path) ||
        !/^"[0-9a-f]{64}"$/.test(i.etag))) throw mismatch();
  check();
  const lease = await owner.join(context);
  let active = false, drained = true, done = false, uncertain = false;
  const resolve = async <T extends { phase: 'active' | 'selected' | 'expired' | 'revoked' | 'finished' }>(
    mutation: BatchResult<T>, cutoff = deadline,
  ): Promise<T> => {
    const first = await mutation;
    if (first.phase !== 'unknown') return first as T;
    uncertain = true;
    const pending = first as PendingReply<T>;
    const id = pending.requestId;
    if (!id) throw mismatch();
    const remaining = () => {
      check();
      if (owner.now() >= cutoff) throw failure('local_wifi_outcome_unknown');
    };
    for (let attempt = 0; attempt < 2; attempt++) {
      remaining();
      const status = await pending.status(context);
      check();
      if (status.requestId !== id || pending.requestId !== id) throw mismatch();
      if (status.outcome === 'committed') return status.result;
      if (status.outcome === 'absent' && attempt === 0) {
        remaining();
        const replay = await pending.replay(context);
        check();
        if (replay.requestId !== id || pending.requestId !== id) throw mismatch();
        if (replay.result) return replay.result;
      }
    }
    throw failure('local_wifi_outcome_unknown');
  };
  try {
    check();
    if (!lease.commitHandover) throw failure('unsupported_capability');
    await owner.persist('pending', context);
    check();
    const takeover = await resolve(control.takeover(lease, context, deadline, items.map(item => item.deadline)));
    if (takeover.batchId !== batchId || takeover.phase !== 'active') throw mismatch();
    uncertain = false;
    active = true;
    check();
    await lease.commitHandover(deadline - owner.now(), context);
    check();
    await owner.persist('active', context);
    check();
    owner.onActive();
    for (const item of items) {
      check();
      const match = (reply: ItemReply) => {
        check();
        if (reply.batchId !== batchId || reply.id !== item.id || reply.revision !== item.revision) throw mismatch();
      };
      if (owner.now() >= item.deadline) { pending.push(item.id); continue; }
      const selected = await resolve(control.select(lease, item, context), item.deadline);
      match(selected);
      uncertain = false;
      if (selected.phase === 'revoked' || selected.phase === 'expired') { pending.push(item.id); continue; }
      if (selected.phase !== 'selected') throw mismatch();
      const expiry = Math.min(item.deadline, deadline);
      const cancellation = new AbortController();
      const cancel = () => cancellation.abort();
      const timer = setTimeout(cancel, Math.max(0, expiry - owner.now()));
      context.signal.addEventListener('abort', cancel, { once: true });
      const local = { ...context, signal: cancellation.signal };
      const readers = itemReaders(lease, item, local, () => {
        check();
        if (owner.now() >= expiry) throw failure('timeout');
      });
      let finish: Uint8Array;
      drained = false;
      try {
        if (owner.now() >= expiry) { pending.push(item.id); continue; }
        finish = await owner.receive(item, readers.port, local);
      } catch (error) {
        check();
        if (owner.now() >= item.deadline && cancellation.signal.aborted) { pending.push(item.id); continue; }
        throw error;
      } finally {
        clearTimeout(timer);
        context.signal.removeEventListener('abort', cancel);
        await readers.drain();
        drained = true;
      }
      check();
      if (owner.now() >= item.deadline) { pending.push(item.id); continue; }
      const result = await resolve(control.finish(lease, item, finish, context), item.deadline);
      match(result);
      if (result.phase !== 'finished') throw mismatch();
      await owner.saveEof(item, result.eof, context);
      uncertain = false;
      check();
      completed.push(item.id);
    }
    done = true;
    return { completed, pending };
  } finally {
    try {
      if (active && drained && (!uncertain || context.signal.aborted) && owner.now() < deadline) {
        const cleanup = { ...context, signal: new AbortController().signal };
        let current = true;
        try { owner.checkOwner(cleanup); } catch { current = false; }
        if (current) await control.release(lease, done ? 'close' : 'stop', cleanup);
      }
    } finally {
      await lease.close();
    }
  }
}
