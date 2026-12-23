/**
 * Internal BBL1 build only. No BLE handle, application credentials, recording
 * selection, or backend ports. Production runtime does not import this module.
 */
import { Buffer } from 'buffer';
import { createGeneratedJsCore } from '../../src/jsHost/core';
import type { JsValue } from '../../src/jsHost/contracts';

export interface BenchInput {
  id: number;
  payload: number;
  window: number;
  length: number;
  hash: string;
}
export type Proof = { durableUnits: string; sha256: string; hashedBytes?: number };
export interface BenchIO {
  append(offset: string, bytes: Uint8Array): Promise<Proof>;
  inspect(offset: string): Promise<Proof>;
  saveAndReadBack(serialized: string): Promise<string>;
}
export type Stage = 'C2' | 'C2S' | 'C3' | 'D';
type Dict = { readonly [key: string]: JsValue };
function ensure(ok: unknown): asserts ok {
  if (!ok) throw new Error('BBL1 validation failed');
}
function fields(v: JsValue): Dict {
  ensure(v && typeof v === 'object' && !Array.isArray(v));
  return v as Dict;
}
function bytes(v: JsValue): number[] {
  ensure(Array.isArray(v) && v.every((n) => Number.isInteger(n) && n >= 0 && n <= 255));
  return v as number[];
}
function hash(s: string): number[] {
  ensure(/^[a-f0-9]{64}$/.test(s));
  return Array.from(Buffer.from(s, 'hex'));
}
export class BenchStats {
  private readonly metrics = new Map<string, number[]>();
  add(k: string, ms: number) {
    ensure(ms >= 0 && Number.isFinite(ms));
    const a = this.metrics.get(k) ?? [];
    a.push(ms);
    this.metrics.set(k, a);
  }
  count(key: string): number {
    return this.metrics.get(key)?.length ?? 0;
  }
  latest(key: string): number | undefined {
    const samples = this.metrics.get(key);
    return samples?.[samples.length - 1];
  }
  read() {
    const result: Record<string, { count: number; sum: number; mean: number; p95: number; p50: number }> = {};
    for (const [k, values] of this.metrics) {
      const a = values.slice().sort((x, y) => x - y),
        n = a.length,
        total = a.reduce((x, y) => x + y, 0);
      const round = (x: number) => Math.round(x * 1000) / 1000;
      result[k] = {
        count: n,
        sum: round(total),
        mean: round(total / n),
        p95: round(a[Math.ceil(0.95 * n) - 1]!),
        p50: round(a[Math.ceil(0.5 * n) - 1]!),
      };
    }
    return result;
  }
}
export class BenchReceiver {
  private readonly core: ReturnType<typeof createGeneratedJsCore>;
  private readonly receiverId: number;
  private offset = 0;
  private closed = false;
  private started = false;
  private failed = false;
  private working = false;
  readonly stats = new BenchStats();
  constructor(
    private readonly stage: Stage,
    private readonly config: BenchInput,
    private readonly io: BenchIO | null,
    private readonly now: () => number,
    private readonly alive: () => boolean = () => true,
  ) {
    const { id, window, payload, length, hash: expected } = config;
    ensure(['C2', 'C2S', 'C3', 'D'].includes(stage) && (io !== null) === (stage === 'D' || stage === 'C3'));
    ensure(
      Number.isSafeInteger(id) &&
        id > 0 &&
        id <= 2147483647 &&
        [16, 32, 64].includes(window) &&
        [216, 467, 481].includes(payload) &&
        Number.isSafeInteger(length) &&
        length > 0 &&
        length <= 5000000,
    );
    const digest = hash(expected);
    this.core = createGeneratedJsCore();
    try {
      const checkpoint = this.core.codec('initialEncryptedUploadV2ReceiverCheckpoint', {});
      const created = fields(
        this.core.codec('createEncryptedUploadV2Receiver', {
          manifest_length: null,
          config: {
            transport_session_id: String(id),
            expected_ciphertext_length: String(length),
            expected_ciphertext_sha256: digest,
            maximum_data_payload_bytes: payload,
            maximum_window_packets: window,
            maximum_missing_sequences: window,
            checkpoint,
            markers_required: false,
          },
        }),
      );
      ensure(typeof created.receiverId === 'number');
      this.receiverId = created.receiverId;
    } catch (e) {
      this.core.dispose();
      throw e;
    }
  }
  private guard() {
    ensure(!this.failed && !this.closed && this.alive());
  }
  async start() {
    this.guard();
    ensure(!this.started);
    const a = this.core.codec('startEncryptedUploadV2Receiver', { receiverId: this.receiverId });
    ensure((await this.apply(a)) === null);
    this.started = true;
  }
  async push(value: Uint8Array, localProof?: string) {
    this.guard();
    ensure(this.started && !this.working);
    this.working = true;
    try {
      const boundary = value[0] === 0x42;
      ensure((value[0] === 0x41 || boundary) && value.length <= this.config.payload + 28);
      let t = this.now();
      // Keep C2S as a single JSON receive for a same-build comparison.
      // C2, C3 and D use the production byte-buffer path.
      if (this.stage !== 'C2S') {
        const action = this.core.tryReceiveData!(this.receiverId, value);
        if (!boundary) {
          ensure(action === 'None');
          this.stats.add('dataBinaryReceiver', this.now() - t);
          return null;
        }
        ensure(action === null);
      }
      if (this.stage !== 'C2S') {
        const parsed = fields(
          this.core.codec('decodeEncryptedUploadV2Transfer', { bytes: Array.from(value) }),
        );
        ensure(parsed.kind === (boundary ? 'window_end' : 'data'));
        this.stats.add(boundary ? 'endDecode' : 'dataDecode', this.now() - t);
      }
      t = this.now();
      if (boundary && this.stage !== 'C2S') {
        const { action, ciphertext } = this.core.receiveWindow!(this.receiverId, value);
        this.stats.add('endReceiver', this.now() - t);
        if (ciphertext) this.stats.add('binaryWindowBytes', ciphertext.length);
        try {
          return await this.apply(action, localProof, ciphertext);
        } finally {
          ciphertext?.fill(0);
        }
      }
      const a = this.core.codec('receiveEncryptedUploadV2Receiver', {
        receiverId: this.receiverId,
        bytes: Array.from(value),
      });
      this.stats.add(boundary ? 'endReceiver' : 'dataReceiver', this.now() - t);
      if (a === 'None') return null;
      return await this.apply(a, localProof);
    } catch (e) {
      this.failed = true;
      throw e;
    } finally {
      this.working = false;
    }
  }
  private async apply(action: JsValue, localProof?: string, binary?: Uint8Array) {
    let proof: Proof | undefined;
    let saved = 0;
    while (action !== 'None') {
      this.guard();
      const entry = Object.entries(fields(action))[0];
      ensure(entry);
      const [kind, body] = entry,
        f = fields(body);
      let event: JsValue = { Applied: { request_id: f.request_id! } };
      let t = this.now();
      if (kind === 'InspectSink') {
        const length = String(f.prefix_length);
        if (!this.io) {
          // Memory-only offline core replay. Its injected prefix can never be sent on air.
          proof = {
            durableUnits: length,
            sha256:
              length === '0'
                ? 'e3b0c44298fc1c149afbf4c8996fb92427ae41e4649b934ca495991b7852b855'
                : (localProof ?? ''),
          };
        } else if (!proof || proof.durableUnits !== length || f.flush !== true) {
          proof = await this.io.inspect(length);
        }
        ensure(proof.durableUnits === length);
        event = {
          SinkProof: { request_id: f.request_id!, byte_length: length, prefix_sha256: hash(proof.sha256) },
        };
        proof = undefined;
        this.stats.add('proof', this.now() - t);
      } else if (kind === 'AppendCiphertext') {
        if (this.io) {
          const block = binary ?? Uint8Array.from(bytes(f.bytes!));
          binary = undefined;
          this.stats.add('cipherConversion', this.now() - t);
          t = this.now();
          proof = await this.io.append(String(f.offset), block);
          ensure(proof.durableUnits === String(Number(f.offset) + block.length));
          this.stats.add('appendVerified', this.now() - t);
        }
      } else if (kind === 'PersistCheckpoint') {
        const cp = fields(f.checkpoint!);
        saved = Number(cp.next_ciphertext_offset);
        ensure(saved > this.offset && saved <= this.config.length);
        if (this.io) {
          const journal = JSON.stringify({
            version: 1,
            scope: 'bbl1-scratch',
            receiverCheckpoint: cp,
            checkpoint: {
              ...cp,
              transport_session_id: String(this.config.id),
              window_packets: this.config.window,
              data_payload_bytes: this.config.payload,
            },
          });
          const actual = await this.io.saveAndReadBack(journal);
          this.guard();
          ensure(actual === journal);
          this.stats.add('saveAndReadBack', this.now() - t);
        }
      } else if (kind === 'Control') {
        const frame = Buffer.from(bytes(f.frame!));
        const ack = fields(this.core.codec('decodeEncryptedUploadV2Transfer', { bytes: Array.from(frame) }));
        ensure(frame[0] === 0x21 && Array.isArray(ack.missingSequences));
        const repair = ack.missingSequences.length > 0;
        const offset = Number(ack.nextCiphertextOffset);
        if (!repair) {
          ensure((saved !== 0 && offset === saved) || (saved === 0 && offset === this.offset && offset > 0));
          this.offset = offset;
        } else ensure(saved === 0);
        this.guard();
        return { frame, offset, repair };
      } else throw new Error('Unexpected BBL1 action');
      this.guard();
      t = this.now();
      action = this.core.codec('applyEncryptedUploadV2Receiver', { receiverId: this.receiverId, event });
      this.stats.add(kind === 'PersistCheckpoint' ? 'ackAndFingerprints' : 'apply' + kind, this.now() - t);
    }
    return null;
  }
  async verify() {
    this.guard();
    ensure(this.offset === this.config.length && !this.working);
    if (this.io) {
      const proof = await this.io.inspect(String(this.offset));
      ensure(proof.durableUnits === String(this.offset) && proof.sha256 === this.config.hash);
    }
    this.guard();
  }
  close() {
    if (this.closed) return;
    this.closed = true;
    try {
      this.core.codec('freeEncryptedUploadV2Receiver', { receiverId: this.receiverId });
    } finally {
      this.core.dispose();
    }
  }
}
