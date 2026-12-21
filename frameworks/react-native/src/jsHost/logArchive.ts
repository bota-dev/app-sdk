import { diagnosticError } from './activeDiagnosticChannel';
import type { JsBlePort, JsHostContext, JsHostSubscription, JsValue, RawJsCoreFactory } from './contracts';

/** Caller-owned private temporary file. Calls are synchronous and bounded to one window or one read. */
export interface FirmwareLogFile {
  prepare(size: number, offset: number): void;
  append(offset: number, bytes: Uint8Array): void;
  size(): number;
  read(offset: number, length: number): Uint8Array;
}
export type LogCheckpoint = { size: number; block_size: number; crc32: number; offset: number };
type Action =
  | { kind: 'ignore' | 'progress' }
  | { kind: 'fail'; code: string }
  | { kind: 'start'; write: number[]; checkpoint: LogCheckpoint }
  | { kind: 'request'; offset: number; data: number[]; write: number[] }
  | { kind: 'verify'; offset: number; data: number[] }
  | { kind: 'ack'; write: number[]; valid: boolean };

interface Transfer {
  id: string;
  mtu: number;
  file: FirmwareLogFile;
  checkpoint?: LogCheckpoint;
  ble: JsBlePort;
  codec: RawJsCoreFactory['codec'];
  metadata: Record<string, JsValue>;
  gatt<T>(body: () => Promise<T>): Promise<T>;
  check(): void;
  cancel(): void;
  cleanupFailed(error: unknown): void;
}

async function verify({ file, codec, check }: Transfer, size: number) {
  const decoderId = 'firmware-logs';
  codec('hasherNew', { decoderId });
  try {
    if (file.size() === size) {
      for (let offset = 0; offset < size;) {
        check();
        const length = Math.min(16384, size - offset);
        const bytes = file.read(offset, length);
        if (bytes.length !== length) break;
        codec('hasherUpdate', { decoderId, bytes: Array.from(bytes) });
        offset += length;
        if (offset < size) await new Promise<void>((resolve) => setTimeout(resolve, 0));
      }
    }
    check();
    const hash = codec('hasherSnapshot', { decoderId }) as { length: string; crc32: number };
    return { length: file.size() === size ? Number(hash.length) : 0, crc32: hash.crc32 };
  } finally {
    codec('hasherFree', { decoderId });
  }
}

export async function receiveFirmwareLogs(
  owner: Transfer,
  context: JsHostContext,
  committed: (checkpoint?: LogCheckpoint) => void
): Promise<void> {
  const { id, mtu, file, ble, codec, metadata, gatt, check } = owner;
  const serviceUuid = String(metadata.SERVICE_BOTA_DIAGNOSTICS);
  const control = String(metadata.CHAR_LOG_ARCHIVE_CONTROL);
  const data = String(metadata.CHAR_LOG_ARCHIVE_DATA);
  const address = (characteristicUuid: string) => ({ peripheralId: id, serviceUuid, characteristicUuid });
  if ((!ble.ensureSecure && !ble.verifyDiagnosticSecurity) || !ble.hasDiagnosticPair)
    throw diagnosticError('diagnostic_transport_unavailable');
  if (!(await gatt(() => ble.hasDiagnosticPair!(id, serviceUuid, control, data, context, 'notification'))))
    throw diagnosticError('unsupported_firmware');
  // The connection owner already secured this generation. Re-probing would
  // revoke access for existing subscriptions while a cancellable export starts.
  if (!ble.ensureSecure) await gatt(() => ble.verifyDiagnosticSecurity!(id, context));
  check();

  const step = (input: JsValue) => codec('logArchive', input) as Action;
  let subscription: JsHostSubscription | undefined;
  let checkpoint: LogCheckpoint | undefined;
  let receive: ((data: Uint8Array) => void) | undefined;
  let failure: unknown;
  let rejectWait: ((reason: unknown) => void) | undefined;
  const fail = (error: unknown) => {
    failure = error ?? diagnosticError('interrupted');
    rejectWait?.(failure);
  };
  const abort = () => fail(diagnosticError('interrupted'));
  context.signal.addEventListener('abort', abort, { once: true });

  // Install before CCCD or REQUEST. PLX may deliver the entire window before the
  // write promise settles. Rust buffers one prefix and the host holds one action.
  async function exchange(send: () => Promise<void>): Promise<Action> {
    let pending: Action | undefined;
    let resolveWait: ((action: Action) => void) | undefined;
    let timer: ReturnType<typeof setTimeout> | undefined;
    const arm = () => {
      clearTimeout(timer);
      timer = setTimeout(() => {
        try {
          check();
          resolveWait?.(checkpoint ? step({ action: 'timeout' }) : { kind: 'fail', code: 'timeout' });
        } catch (error) {
          fail(error);
        }
      }, Number(metadata.LOG_ARCHIVE_TIMEOUT_MS));
    };
    receive = (bytes) => {
      if (pending || failure) return;
      try {
        check();
        if (bytes.length > Number(metadata.LOG_ARCHIVE_MAX_PACKET)) throw diagnosticError('invalid_archive');
        const action = checkpoint
          ? step({ action: 'push', bytes: Array.from(bytes) })
          : step({ action: 'start', bytes: Array.from(bytes), mtu, resume: owner.checkpoint ?? null });
        if (action.kind === 'ignore') return;
        if (action.kind === 'progress') {
          if (resolveWait) arm();
          return;
        }
        pending = action;
        resolveWait?.(action);
      } catch (error) {
        fail(error);
      }
    };
    try {
      check();
      await send();
      check();
      if (failure) throw failure;
      if (pending) return pending;
      return await new Promise<Action>((resolve, reject) => {
        resolveWait = resolve;
        rejectWait = reject;
        arm();
      });
    } finally {
      clearTimeout(timer);
      receive = rejectWait = undefined;
    }
  }

  const write = (bytes: number[]) =>
    gatt(async () => {
      // Cancel and join this exact response write before releasing the GATT queue.
      let expired = false;
      const timer = setTimeout(() => {
        expired = true;
        owner.cancel();
      }, Number(metadata.LOG_ARCHIVE_TIMEOUT_MS));
      try {
        await ble.write(address(control), Uint8Array.from(bytes), true, context);
      } catch (error) {
        if (!expired || (error as { code?: string })?.code === 'cleanup_incomplete') throw error;
      } finally {
        clearTimeout(timer);
      }
      if (expired) throw diagnosticError('timeout');
    });
  try {
    let action = await exchange(async () => {
      subscription = await gatt(() =>
        ble.subscribe(
          address(data),
          (bytes) => {
            if (bytes instanceof Uint8Array) receive?.(bytes);
            else fail(diagnosticError('invalid_archive'));
          },
          context,
          fail
        )
      );
    });
    while (true) {
      check();
      if (failure) throw failure;
      if (action.kind === 'fail') throw diagnosticError(action.code);
      if (action.kind === 'start') {
        checkpoint = action.checkpoint;
        file.prepare(checkpoint.size, checkpoint.offset);
      } else if ((action.kind === 'request' || action.kind === 'verify') && checkpoint) {
        if (action.offset !== checkpoint.offset || action.offset + action.data.length > checkpoint.size)
          throw diagnosticError('invalid_archive');
        if (action.data.length) file.append(action.offset, Uint8Array.from(action.data));
        checkpoint = { ...checkpoint, offset: action.offset + action.data.length };
        if (action.kind === 'verify') {
          committed(checkpoint);
          const hash = await verify(owner, checkpoint.size);
          check();
          if (failure) throw failure;
          const ack = step({ action: 'finish', ...hash });
          if (ack.kind !== 'ack') throw diagnosticError('invalid_archive');
          if (!ack.valid) committed(undefined);
          await write(ack.write);
          if (!ack.valid) throw diagnosticError('checksum_failed');
          return;
        }
      } else throw diagnosticError('invalid_archive');
      committed(checkpoint);
      const packet = action.write;
      action = await exchange(() => write(packet));
    }
  } finally {
    receive = undefined;
    context.signal.removeEventListener('abort', abort);
    try {
      await subscription?.remove();
    } catch (error) {
      owner.cleanupFailed(error);
      throw error;
    } finally {
      step({ action: 'reset' });
    }
  }
}
