import { Buffer } from 'buffer';
import { readUntil } from './localWifiHandover';
import type { JsFilePort, JsHostContext, JsValue, RawJsCoreFactory } from './contracts';
import { BotaJsHostError } from './executor';
import type { JsLocalWifiLease, JsLocalWifiReader } from './localWifi';

declare const performance: { now(): number };

export function markerDigest(core: Pick<RawJsCoreFactory, 'codec'>, bytes: Uint8Array, id: string) {
  const decoderId = 'marker-digest:' + id;
  core.codec('hasherNew', { decoderId });
  try {
    for (let i = 0; i < bytes.length; i += 32768) {
      core.codec('hasherUpdate', { decoderId, bytes: Array.from(bytes.subarray(i, i + 32768)) });
    }
    const proof = core.codec('hasherSnapshot', { decoderId }) as { length:string; sha256:number[] };
    if (proof.length !== String(bytes.length) || proof.sha256.length !== 32) {
      throw new BotaJsHostError('integrity_failed', 'TransferRecording');
    }
    return Buffer.from(proof.sha256);
  } finally { core.codec('hasherFree', { decoderId }); }
}

export function markerSnapshotKey(journalKey:string, deliveryId:string) {
  if (!/^[a-f0-9]{32}$/.test(deliveryId)) throw new BotaJsHostError('identity_mismatch', 'TransferRecording');
  return 'encrypted-upload-v2/' + journalKey + '/marker/' + deliveryId;
}

/** The transfer host authenticates the marked grant, descriptor and
 * durable ACTIVE record, holds the exclusive lease, and scopes storage to that snapshot. */
interface MarkerDownload {
  core: Pick<RawJsCoreFactory, 'codec'>;
  lease: Pick<JsLocalWifiLease, 'open' | 'rejoinHandover'>;
  readonly batchDeadline?: number;
  remainingMs?(): number;
  consumeRetry?(): boolean;
  admission: {
    format: string;
    phase: string;
    durable: boolean;
    prepare: JsValue;
    contextDigest: Uint8Array;
    descriptor: Uint8Array;
  };
  /** Reject an expired grant, changed owner, lease or snapshot. No live BLE dependency. */
  checkOwner(context: JsHostContext): void;
  /** Return the original or shorter absolute monotonic deadline after a verified STATUS. */
  verifyActive?(context: JsHostContext): Promise<number>;
  readSaved(index: number, context: JsHostContext, expectedLength: number): Promise<Uint8Array | null>;
  saveAndFlush(index: number, document: Uint8Array, context: JsHostContext): Promise<void>;
}

type Request = { path: string; offset: string; length: string; etag: string };
type DocumentPlan = [number, number] | null;

/** The caller links the signal to STOP and the current absolute deadline.
 * Keep the committed lease for audio, even after closing a marker reader. */
export async function downloadMarkerBundle(options: MarkerDownload, context: JsHostContext): Promise<void> {
  const { admission, core, lease } = options;
  const identity = () => JSON.stringify([
    core.codec('localWifiTransfer', { op: 'MarkerHttpsPrepare', prepare: admission.prepare }),
    Array.from(admission.contextDigest), Array.from(admission.descriptor),
  ]);
  const expected = identity();
  let deadline = Infinity;
  const cutoff = () => readUntil(deadline, options.batchDeadline);
  const check = () => {
    if (context.signal.aborted) throw new BotaJsHostError('cancelled', context.operation);
    options.checkOwner(context);
    if (performance.now() >= cutoff()) throw new BotaJsHostError('timeout', context.operation);
    if (admission !== options.admission || core !== options.core || lease !== options.lease ||
        admission.phase !== 'ACTIVE' || !admission.durable || identity() !== expected) {
      throw new BotaJsHostError('identity_mismatch', context.operation);
    }
  };
  for (let attempts = 0; ; attempts++) {
    check();
    try {
      await readMarkerBundle(options, context, cutoff);
      check();
      return;
    }
    catch (error) {
      check();
      if (!(error instanceof InterruptedRead)) throw error;
      if (attempts >= 2 || !options.verifyActive || options.consumeRetry?.() === false) throw error.cause;
      if ((error.cause as { code?: string })?.code === 'local_wifi_lease_lost') {
        const now = performance.now();
        const budget = Math.min(options.remainingMs?.() ?? 0, deadline - now);
        if (!lease.rejoinHandover || !Number.isFinite(budget) || now >= readUntil(now + budget, options.batchDeadline)) throw error.cause;
        await lease.rejoinHandover(budget, context);
        check();
      }
      const until = await options.verifyActive(context);
      if (!Number.isFinite(until)) throw new BotaJsHostError('invalid_response', context.operation);
      deadline = Math.min(deadline, until);
      check();
    }
  }
}

class InterruptedRead {
  constructor(readonly cause: unknown) {}
}

async function networkRead<T>(call: () => Promise<T>): Promise<T> {
  try { return await call(); }
  catch (error) {
    const code = (error as {code?: string})?.code;
    if (code === 'local_wifi_interrupted' || code === 'local_wifi_lease_lost') throw new InterruptedRead(error);
    throw error;
  }
}

async function readMarkerBundle(options: MarkerDownload, context: JsHostContext, deadline: () => number): Promise<void> {
  const { admission, core, lease } = options;
  const fail = () => new BotaJsHostError('invalid_response', context.operation);
  const check = () => {
    if (context.signal.aborted) throw new BotaJsHostError('cancelled', context.operation);
    if (performance.now() >= deadline()) throw new BotaJsHostError('timeout', context.operation);
    if (admission.format !== 'bota-local-wifi-handover-marked-v1' ||
        admission.phase !== 'ACTIVE' || admission.durable !== true) {
      throw new BotaJsHostError('identity_mismatch', context.operation);
    }
    options.checkOwner(context);
  };
  async function readExact(reader: JsLocalWifiReader, length: number): Promise<Uint8Array> {
    const bytes = new Uint8Array(length);
    for (let pos = 0; pos < length;) {
      check();
      const max = Math.min(65536, length - pos);
      const chunk = await networkRead(() => reader.read(max, context));
      check();
      if (!chunk || !chunk.length || chunk.length > max) throw fail();
      bytes.set(chunk, pos);
      pos += chunk.length;
    }
    return bytes;
  }
  async function get<T>(plan: Request, consume: (reader: JsLocalWifiReader) => Promise<T>): Promise<T> {
    check();
    const reader = await networkRead(() => lease.open({ path: plan.path, offset: String(plan.offset), etag: plan.etag }, context));
    try {
      check();
      return await consume(reader);
    } finally {
      await reader.close();
    }
  }
  check();
  const [id, index] = core.codec('localWifiTransfer', { op: 'MarkerHttpsCreate',
    prepare: admission.prepare, context_digest: Array.from(admission.contextDigest),
    descriptor: Array.from(admission.descriptor) }) as [number, Request];
  const rpc = (op: string, fields: Record<string, JsValue> = {}) =>
    core.codec('localWifiTransfer', { op, id, ...fields });
  const readback = (bytes: Uint8Array, restore: boolean) =>
    rpc('MarkerHttpsReadback', { bytes: Array.from(bytes), restore }) as DocumentPlan;
  try {
    let next = await get(index, async reader => {
      const bytes = await readExact(reader, Number(index.length));
      if (await networkRead(() => reader.read(1, context)) !== null) throw fail();
      check();
      return rpc('MarkerHttpsIndex', { bytes: Array.from(bytes), response: reader.response }) as DocumentPlan;
    });
    check();
    while (next) {
      const saved = await options.readSaved(Number(next[0]), context, Number(next[1]));
      check();
      if (saved === null) break;
      next = readback(saved, true);
    }
    const request = rpc('MarkerHttpsNext') as Request | null;
    if (request) {
      await get(request, async reader => {
        rpc('MarkerHttpsResponse', { response: reader.response });
        let remaining = Number(request.length);
        while (next) {
          const position = Number(next[0]);
          const bytes = await readExact(reader, Number(next[1]));
          remaining -= bytes.length;
          if (remaining === 0 && await networkRead(() => reader.read(1, context)) !== null) throw fail();
          check();
          rpc('MarkerHttpsVerify', { bytes: Array.from(bytes) });
          await options.saveAndFlush(position, bytes, context);
          check();
          const saved = await options.readSaved(position, context, bytes.length);
          check();
          if (!saved) throw fail();
          next = readback(saved, false);
        }
        if (remaining !== 0) throw fail();
      });
    }
    check();
    rpc('MarkerHttpsFinish');
  } finally {
    rpc('MarkerHttpsFree');
  }
}

/** The delivery journal supplies a stable file namespace bound to the verified
 * descriptor and owner. Reuse the BLE marker file recovery rules for torn writes. */
export function markerHttpsFiles(store: Pick<MarkerDownload, 'core' | 'checkOwner'> & {
  files: JsFilePort;
  scope: string;
  snapshotKey: string;
  audioId: string;
}): Pick<MarkerDownload, 'readSaved' | 'saveAndFlush'> {
  const { files, core } = store;
  function check(context: JsHostContext) {
    if (context.signal.aborted) throw new BotaJsHostError('cancelled', context.operation);
    store.checkOwner(context);
  }
  async function retained(i: number, expected: number, context: JsHostContext) {
    check(context);
    if (!files.flush || !store.snapshotKey || !store.scope) throw new BotaJsHostError('invalid_scope', context.operation);
    const handle = await files.open(store.snapshotKey + '/' + i, 'file', context);
    check(context);
    if (handle.kind !== 'file' || handle.scope !== store.scope || handle.id === store.audioId) {
      throw new BotaJsHostError('invalid_scope', context.operation);
    }
    const { durableUnits } = await files.metadata(handle, context);
    check(context);
    if (!/^(0|[1-9][0-9]*)$/.test(durableUnits) || Number(durableUnits) > expected) {
      throw new BotaJsHostError('durable_file_mismatch', context.operation);
    }
    const bytes = durableUnits === '0' ? new Uint8Array() : await files.read(handle, '0', expected, context);
    check(context);
    if (!(bytes instanceof Uint8Array) || String(bytes.length) !== durableUnits) {
      throw new BotaJsHostError('durable_file_mismatch', context.operation);
    }
    return { handle, bytes, durableUnits };
  }
  return {
    async readSaved(i, context, expected) {
      const { bytes } = await retained(i, expected, context);
      return bytes.length === expected ? bytes : null;
    },
    async saveAndFlush(i, bytes, context) {
      const saved = await retained(i, bytes.length, context);
      check(context);
      const plan = core.codec('planEncryptedUploadV2MarkerFileRecovery', {
        bytes: Array.from(bytes), existingBytes: Array.from(saved.bytes), durableLength: saved.durableUnits,
      }) as { truncate: boolean; write: boolean };
      if (plan.truncate) {
        await files.truncate(saved.handle, '0', context);
        check(context);
      }
      if (plan.write) {
        const written = await files.append(saved.handle, '0', bytes, context);
        check(context);
        if (written.durableUnits !== String(bytes.length)) {
          throw new BotaJsHostError('durable_file_mismatch', context.operation);
        }
      }
      await files.flush!(saved.handle, context);
      check(context);
    },
  };
}
