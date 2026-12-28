import { Buffer } from 'buffer';
import type { JsHostContext, JsValue } from './contracts';
import type { JsLocalWifiLease } from './localWifi';
import { BotaJsHostError } from './executor';

declare const performance: { now(): number };
type Fields = Record<string, JsValue>;
type Action = 'takeover' | 'finish' | 'stop' | 'close';
type Snapshot = { link: number; phase: number; remaining: number; evidence: number[] };
type Post = { path: string; body: number[] };
const failure = (code: string) => new BotaJsHostError(code, 'TransferRecording');

// One AP needs one cleanup window. A member's signed or shortened deadline is always a hard limit.
export function readUntil(grantEnd: number, batchEnd?: number): number {
  return Math.min(grantEnd, (batchEnd ?? grantEnd) - 30000);
}

/** Single owner, no background requests. Only a validated pinned response can advance state. */
export class Handover {
  private deadline: number;
  private admission = Infinity;
  private blocked = false;
  private stopBy = Infinity;
  private state: 'initial' | 'unknown' | 'active' | 'finished' | 'closing' = 'initial';
  constructor(private readonly id: number, readonly grantId: number[], readonly prepared: number[],
    issued: number, duration: number, private readonly port: JsLocalWifiLease,
    private readonly rpc: (op: string, value: Fields) => JsValue,
    private readonly entropy: () => Promise<Uint8Array>, private readonly check: (c: JsHostContext) => void,
    readonly batchDeadline?: number, memberDeadline = Infinity) {
    if (!port.post || !port.commitHandover) throw failure('unsupported_capability');
    this.deadline = Math.min(issued + duration * 1000, batchDeadline ?? Infinity, memberDeadline);
  }
  get dispatched() { return this.state !== 'initial'; }
  get finished() { return this.state === 'finished'; }
  get readDeadline() { return readUntil(this.deadline, this.batchDeadline); }
  get remainingMs() { return Math.floor(this.deadline - performance.now()); }
  cancel() { this.stopBy = Math.min(this.stopBy, performance.now() + 10000); }
  free() { this.rpc('HandoverFree', { id: this.id }); }
  private async frame(name: Action | 'status', context: JsHostContext, finish: number[] = []): Promise<Post> {
    const request_id = name === 'takeover' ? this.grantId : Array.from(await this.entropy());
    this.check(context);
    return this.rpc('HandoverPost', { id: this.id, name, request_id, prepared: this.prepared, finish }) as unknown as Post;
  }
  private async send(post: Post, context: JsHostContext, until: number): Promise<Snapshot | null> {
    this.check(context);
    const sent = performance.now();
    const budget = Math.min(3000, Math.floor(Math.min(this.deadline, until) - sent));
    if (budget <= 0) return null;
    let result;
    const bytes = Uint8Array.from(post.body);
    try { result = await this.port.post!(post.path, bytes, budget, context); }
    catch (error) {
      this.check(context);
      if (['invalid_input','cleanup_incomplete','stale_host_owner','invalid_certificate'].includes(String((error as {code?: string})?.code))) {
        this.blocked = true;
        throw error;
      }
      return null;
    } finally { bytes.fill(0); }
    this.check(context);
    if (performance.now() >= Math.min(until, this.deadline)) return null;
    if (result.status >= 500 && result.status < 600) return null;
    if (result.status !== 200 && result.status !== 202) {
      if (result.status === 409 && post.path.endsWith('/stop') && Buffer.from(result.bytes).toString('ascii') === 'BAD_STATE') return null;
      this.blocked = true;
      throw failure('protocol_rejected');
    }
    let s: Snapshot;
    try {
      s = this.rpc('HandoverResponse', { id: this.id, request: post.body, status: result.status,
        bytes: Array.from(result.bytes) }) as unknown as Snapshot;
    } catch (error) { this.blocked = true; throw error; }
    if (s.link === 2 && (s.phase === 1 || s.phase === 2)) {
      this.deadline = Math.min(this.deadline, sent + s.remaining * 1000);
    }
    return s;
  }
  private async mutate(action: Action, context: JsHostContext, finish?: number[], onDispatch?: () => void): Promise<Snapshot> {
    const post = await this.frame(action, context, finish);
    const end = Math.min(this.admission, this.deadline, this.stopBy, performance.now() + 10000);
    try {
      if (end <= performance.now()) throw failure('timeout');
      if (onDispatch) { onDispatch(); this.state = 'unknown'; }
      let snapshot = await this.send(post, context, end);
      let retried = false;
      for (let count = 0; !snapshot && count < 2 && performance.now() < end; count++) {
        const status = await this.frame('status', context);
        let current;
        try { current = await this.send(status, context, end); }
        finally { status.body.fill(0); }
        if (!current) continue;
        const { phase, link } = current;
        if ((action === 'takeover' && phase === 1 && link === 2) ||
            (action === 'finish' && phase === 2) ||
            (action === 'stop' && phase === 3) ||
            (action === 'close' && phase === 2 && link !== 2)) {
          snapshot = current; break;
        }
        if (action === 'stop' && phase === 2 && link === 2) {
          this.state = 'finished';
          return await this.mutate('close', context);
        }
        const allowed = link === 2 && phase === ({ takeover: 0, finish: 1, stop: 1, close: 2 })[action];
        if (!allowed || retried) break;
        retried = true;
        snapshot = await this.send(post, context, end);
      }
      if (!snapshot) { this.blocked = true; throw failure('local_wifi_outcome_unknown'); }
      return snapshot;
    } finally { post.body.fill(0); }
  }
  async takeover(context: JsHostContext, admission: number, dispatch: () => void): Promise<void> {
    this.admission = admission;
    await this.mutate('takeover', context, [], dispatch);
    this.state = 'active';
    this.admission = Infinity;
    if (this.remainingMs <= 0) throw failure('timeout');
    if (this.batchDeadline === undefined) await this.port.commitHandover!(this.remainingMs, context);
    this.check(context);
  }
  async verifyActive(context: JsHostContext) {
    if (this.blocked || this.state !== 'active' || performance.now() >= this.readDeadline) throw failure('timeout');
    const end = Math.min(this.readDeadline, this.stopBy, performance.now() + 10000);
    for (let i = 0; i < 2 && performance.now() < end; i++) {
      const status = await this.frame('status', context);
      try {
        const current = await this.send(status, context, end);
        if (!current) continue;
        if (current.phase === 1 && current.link === 2) {
          if (performance.now() >= this.readDeadline) throw failure('timeout');
          return this.deadline;
        }
        this.blocked = true;
        throw failure('protocol_rejected');
      } finally { status.body.fill(0); }
    }
    this.blocked = true;
    throw failure('local_wifi_outcome_unknown');
  }
  async finish(context: JsHostContext, bytes: number[]): Promise<number[]> {
    if (this.state !== 'active') throw failure('protocol_rejected');
    const result = await this.mutate('finish', context, bytes);
    this.state = result.link === 2 ? 'finished' : 'closing';
    return result.evidence;
  }
  async release(context: JsHostContext) {
    if (this.blocked || (this.state !== 'active' && !this.finished)) return;
    const result = await this.mutate(this.finished ? 'close' : 'stop', context);
    this.state = 'closing';
    return result.phase === 3 && (result.link === 3 || result.link === 0);
  }
}
