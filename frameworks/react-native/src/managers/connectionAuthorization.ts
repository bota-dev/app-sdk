import type { RecordingActivity } from '../recordingActivity';
import type { RecordingTiming } from './recordingTiming';
import type { CloudCommandEnvelope } from '../cloudCommandEnvelope';
import type { BotaDeviceSDKClient, BotaDeviceSDKControlClient } from '../client';
import type { ConnectedDevice } from '../models/Device';
import { DeviceError } from '../utils/errors';

export type TransitionReceipt = { success: boolean; error?: string; rejectedGrant?: true };

export interface OwnedCommandControls {
  assertRecordingWriteReady?(): void;
  nonce(check?: () => void): Promise<string | null>;
  record(action: 'start' | 'stop', grant: string, timing?: RecordingTiming): ReturnType<BotaDeviceSDKControlClient['requestStartRecording']>;
  // Only available while holding the generated runtime's exclusive GATT lease.
  transitions?: {
    activity(): Promise<RecordingActivity | null>;
    send(action: 'pause' | 'resume', grant: string, check: () => void, timing?: RecordingTiming): Promise<TransitionReceipt>;
  };
  relay(envelope: CloudCommandEnvelope): Promise<void>;
}

export type GrantControlLease = <T>(device: ConnectedDevice, attempt: AuthorizationAttempt,
  work: (controls: OwnedCommandControls) => Promise<T>, recordingTraceId?: string) => Promise<T>;

// Only the generated JS host can reserve the complete low-level GATT lease.
export const grantControlLeases = new WeakMap<BotaDeviceSDKClient, GrantControlLease>();

export interface AuthorizationAttempt {
  readonly signal: AbortSignal;
  cancel(): void;
  check(): void;
  renewAfterRejection(): void;
  fetch<T>(request: () => Promise<T>): Promise<T>;
  submit<T>(write: () => Promise<T>): Promise<T>;
}

/** One FIFO for a ConnectedDevice generation. Never abandon an in-flight GATT effect. */
export class ConnectionAuthorization {
  private tail: Promise<unknown> = Promise.resolve();
  private readonly pending = new Set<() => void>();
  private closed = false;

  constructor(private readonly deviceId: string) {}

  close(): void {
    this.closed = true;
    for (const cancel of this.pending) cancel();
  }

  reopen(): void {
    // Failed disconnect: the same physical link and its pending I/O still own the FIFO.
    this.closed = false;
  }

  run<T>(task: (attempt: AuthorizationAttempt) => Promise<T>, parent?: AbortSignal): Promise<T> {
    if (this.closed) return Promise.reject(DeviceError.notConnected(this.deviceId));
    const controller = new AbortController();
    let failure: DeviceError | undefined;
    let rejectCancelled!: (error: DeviceError) => void;
    const cancelled = new Promise<never>((_, reject) => { rejectCancelled = reject; });
    const stop = (error: DeviceError) => {
      if (failure) return;
      failure = error;
      controller.abort();
      rejectCancelled(error);
    };
    const cancel = () => stop(new DeviceError('Device authorization cancelled', 'OPERATION_CANCELLED', this.deviceId));
    const timeout = () => stop(new DeviceError('Device authorization timed out', 'OPERATION_TIMEOUT', this.deviceId));
    let deadline = Date.now() + 15_000;
    const check = () => {
      if (Date.now() >= deadline) timeout(); // Timers can be delayed when the app is backgrounded.
      if (failure) throw failure;
    };
    // Includes time waiting for the preceding command and its RESULT.
    let timer = setTimeout(timeout, 15_000);
    const resetDeadline = (milliseconds: number) => {
      check();
      clearTimeout(timer);
      deadline = Date.now() + milliseconds;
      timer = setTimeout(timeout, milliseconds);
    };
    this.pending.add(cancel);
    parent?.addEventListener('abort', cancel, { once: true });
    if (parent?.aborted) cancel();

    const work = this.tail.then(() => {
      check();
      return task({
        signal: controller.signal, cancel, check,
        // A definitive rejection ends that write. Keep the same link lease and
        // cancellation signal, with a fresh bounded window for authorization.
        renewAfterRejection: () => resetDeadline(15_000),
        fetch: request => {
          check();
          // An HTTP client can ignore abort. It must never resume a write.
          return Promise.race([request(), cancelled]);
        },
        submit: write => {
          // A pending platform effect keeps the physical turn through cleanup even
          // if the caller has timed out. The signed-blob exchange has its own RESULT deadline.
          resetDeadline(60_000);
          return write();
        },
      });
    });
    this.tail = work.catch(() => undefined);
    return Promise.race([work, cancelled]).finally(() => {
      clearTimeout(timer);
      this.pending.delete(cancel);
      parent?.removeEventListener('abort', cancel);
    });
  }
}
