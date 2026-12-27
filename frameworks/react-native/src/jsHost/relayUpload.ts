import { BotaJsHostError } from './executor';
declare const performance: { now(): number };

interface Identity { session_id: string; owner_revision: number; expires_at: string }
type Phase = 'device' | 'cloud';
type Request = (body: { owner_revision: number; phase: Phase; completed_bytes: number }) => Promise<string>;
export const CHUNK_BYTES = 1024 * 1024;
const LEAD_MS = 180_000;
const conflict = () => new BotaJsHostError('BOTA_UPLOAD_IDENTITY_CONFLICT', 'EncryptedUploadV2');
function response(text: string): Record<string, unknown> {
  let value: unknown;
  try { value = JSON.parse(text); } catch { throw conflict(); }
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw conflict();
  return value as Record<string, unknown>;
}

/** Server deadlines never grant transport authority. Only validated, advancing
 * checkpoints may ask for another lease. Keep the BLE ACK path non-blocking. */
export class RelayLease {
  private pending?: Promise<void>;
  private failure?: unknown;
  private readonly reported = { device: 0, cloud: 0 };
  private nextAttempt = 0;
  private deadline: number;
  constructor(private readonly session: Identity, private readonly length: number,
    private readonly request: Request, private readonly now: () => number,
    private cloud = false, private readonly monotonic: () => number = () => performance.now()) {
    this.deadline = this.monotonic() + Date.parse(session.expires_at) - now();
    if (!Number.isFinite(this.deadline) || !Number.isSafeInteger(length) || length <= 0) throw conflict();
  }
  remaining(): number {
    return Math.min(this.deadline - this.monotonic(), Date.parse(this.session.expires_at) - this.now());
  }
  private async renew(phase: Phase, offset: number) {
    const before = Date.parse(this.session.expires_at);
    const receipt = response(await this.request({ owner_revision: this.session.owner_revision, phase, completed_bytes: offset }));
    const end = typeof receipt.expires_at === 'string' ? Date.parse(receipt.expires_at) : NaN;
    if (receipt.session_id !== this.session.session_id || receipt.owner_revision !== this.session.owner_revision ||
        !Number.isFinite(end) || end < before || end > this.now() + 930_000) throw conflict();
    if (end <= this.now()) throw new BotaJsHostError('BOTA_UPLOAD_EXPIRED', 'EncryptedUploadV2');
    this.reported[phase] = offset;
    this.deadline += end - before;
    this.session.expires_at = new Date(end).toISOString();
    if (end === before) this.nextAttempt = this.monotonic() + 30_000;
  }
  private check() {
    if (this.failure) throw this.failure;
    if (this.remaining() <= 0) throw new BotaJsHostError('BOTA_UPLOAD_EXPIRED', 'EncryptedUploadV2');
  }
  private start(phase: Phase, bytes: number) {
    this.check();
    if (!Number.isSafeInteger(bytes) || bytes < 0 || bytes > this.length) throw conflict();
    if (this.cloud && phase === 'device') return;
    if (phase === 'cloud') this.cloud = true;
    if (this.pending || bytes <= this.reported[phase] || this.remaining() > LEAD_MS ||
        this.monotonic() < this.nextAttempt) return;
    this.pending = this.renew(phase, bytes).catch(error => { this.failure = error; })
      .finally(() => { this.pending = undefined; });
  }
  device(bytes: number) {
    // Let a partial expired window reach the coordinator's cancellation and
    // drain callback. Never begin another HTTP request on the expired owner.
    if (this.remaining() > 0) this.start('device', bytes);
  }
  async flush(phase: Phase, bytes: number) {
    await this.pending;
    this.start(phase, bytes);
    await this.pending;
    this.check();
  }
}

export async function uploadRelayParts(
  sessionId: string, length: number, request: (offset?: number, count?: number, restore?: boolean) => Promise<string>,
  acknowledged: (offset: number) => Promise<void>,
): Promise<void> {
  if (!Number.isSafeInteger(length) || length < 1 || length > 512 * CHUNK_BYTES) throw conflict();
  function checkpoint(text: string) {
    const reply = response(text);
    const next = reply.current_offset;
    if (reply.upload_id !== sessionId || reply.writer_epoch !== 1 || typeof next !== 'number' ||
        !Number.isSafeInteger(next) || next < 0 || next > length || reply.complete !== (next === length) ||
        (next !== length && next % CHUNK_BYTES !== 0)) {
      throw conflict();
    }
    return { offset: next, result: reply.result, pending: reply.restore_pending===true };
  }
  let status=checkpoint(await request());
  await acknowledged(status.offset);
  while (status.pending) {
    if (status.offset>=length) throw conflict();
    const next=checkpoint(await request(undefined,undefined,true));
    if (next.offset<=status.offset || next.offset>=length) throw conflict();
    status=next;
    await acknowledged(status.offset);
  }
  let {offset}=status;
  while (offset < length) {
    const count = Math.min(CHUNK_BYTES, length - offset);
    const ack = checkpoint(await request(offset, count));
    const expected = offset + count;
    if (ack.offset < expected || (ack.offset === length ? ack.result !== 'staged'
      : ack.result !== 'accepted' && ack.result !== 'replayed')) throw conflict();
    if (ack.offset > expected) {
      // A replay can report later committed parts. Confirm that position
      // independently before skipping bytes or reporting lease progress.
      if (ack.result === 'accepted') throw conflict();
      offset = checkpoint(await request()).offset;
      if (offset < ack.offset) throw conflict();
    } else offset = ack.offset;
    await acknowledged(offset);
  }
}
