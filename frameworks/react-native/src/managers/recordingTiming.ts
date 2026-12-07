type Stage = 'auth_queue' | 'gatt_lease' | 'activity_before' | 'nonce_read' | 'activity_authorized'
  | 'subscribe' | 'grant_write' | 'stop_delay' | 'opcode_write' | 'receipt' | 'receipt_wait'
  | 'unsubscribe' | 'activity_confirm';
type Code = 'invalid_grant' | 'grant_expired' | 'rejected' | 'timeout' | 'cancelled' | 'failed';
type Finish = (code?: Code) => void;

export type RecordingTimingObserver = (event: {
  stage: Stage; startMs: number; durationMs: number; outcome: 'ok' | 'error'; attempt: number; code?: Code;
}) => void;

const now = () => (globalThis as { performance?: { now?(): number } }).performance?.now?.() ?? Date.now();

function timingFailure(error: unknown): Code {
  try {
    switch ((error as { code?: unknown } | null)?.code) {
      case 'OPERATION_TIMEOUT': case 'timeout': case 'operation_timeout': return 'timeout';
      case 'OPERATION_CANCELLED': case 'cancelled': case 'operation_cancelled': return 'cancelled';
    }
  } catch { /* Never inspect or export arbitrary error data. */ }
  return 'failed';
}

// One instance per invocation, including its optional second authorization.
// Store only open clocks. A deadline may settle the caller before native I/O drains.
export class RecordingTiming {
  private readonly open = new Set<Finish>();
  private closed = false;
  attempt = 1;

  private constructor(private readonly observe: RecordingTimingObserver) {}

  static from(fetch: string | { onRecordingTiming?: RecordingTimingObserver }) {
    try {
      const observer = typeof fetch === 'string' ? undefined : fetch.onRecordingTiming;
      return typeof observer === 'function' ? new RecordingTiming(observer) : undefined;
    } catch { return undefined; }
  }

  begin(stage: Stage): Finish {
    if (this.closed) return () => {};
    const startMs = now();
    const attempt = this.attempt;
    const finish: Finish = code => {
      if (!this.open.delete(finish)) return;
      const durationMs = Math.max(0, now() - startMs);
      // Never call application code in the same turn as a binding check or BLE write.
      void Promise.resolve().then(() => this.observe({ stage, startMs, durationMs, attempt,
        outcome: code ? 'error' : 'ok', ...(code && { code }) })).catch(() => undefined);
    };
    this.open.add(finish);
    return finish;
  }

  fail(error: unknown) {
    this.closed = true;
    for (const finish of this.open) finish(timingFailure(error));
  }

  // Keep this clock per exchange. A notification may precede write completion,
  // and only the first result accepted by the existing decoder settles the wait.
  receipt() {
    let finish: Finish | undefined;
    let settled = false;
    return {
      dispatched: () => { if (!settled) finish = this.begin('receipt'); },
      received: (value: unknown) => {
        if (settled) return;
        settled = true;
        const reply = value as { success?: boolean; error?: string };
        const rejection = reply.error === 'invalid_grant' || reply.error === 'grant_expired' ? reply.error : 'rejected';
        finish?.(reply.success ? undefined : rejection);
      },
      failed: (error: unknown) => {
        settled = true;
        finish?.(timingFailure(error));
      },
    };
  }
}

// Observe settlement without changing the promise returned to the command.
export function timed<T>(timing: RecordingTiming | undefined, stage: Stage, work: () => Promise<T>): Promise<T> {
  if (!timing) return work();
  const finish = timing.begin(stage);
  try {
    const result = work();
    void result.then(() => finish(), error => finish(timingFailure(error)));
    return result;
  } catch (error) {
    finish(timingFailure(error));
    throw error;
  }
}
