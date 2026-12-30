import type { BotaJsHostPorts, GattAddress, JsHostContext, JsHostSubscription, JsValue, RawJsCoreFactory } from './contracts';
import { BotaJsHostError } from './executor';

export type ResetClaim = { id: string; session: string };
export interface ResetSocket {
  read(limit: number): Promise<Uint8Array>;
  write(bytes: Uint8Array): Promise<void>;
  close(): Promise<void>;
}

type Action = { event: 'ready' | 'data' | 'closed'; bytes: number[] };
type Gatt = <T>(work: () => Promise<T>) => Promise<T>;

/** Keep ownership until both transports are released. Only Rust interprets the wire. */
export async function relayResetStream(
  core: RawJsCoreFactory, ports: BotaJsHostPorts, context: JsHostContext,
  endpoint: GattAddress, gatt: Gatt, check: () => void, cap: number[],
  sid: number, mtu: number, claim: ResetClaim | null, onCleanupFailure: (reason: unknown) => void,
): Promise<void> {
  if (!ports.openResetSocket) throw new BotaJsHostError('reset_transport_unavailable', context.operation);
  const codec = (input: JsValue) => core.codec('resetHttps', input);
  const opening = codec({ op: 'open', cap, sid, mtu, host: 512, claim }) as unknown as { bytes: number[]; limit: number };
  let socket: ResetSocket | undefined;
  let subscription: JsHostSubscription | undefined;
  const controller = new AbortController();
  const stream = { ...context, signal: controller.signal };
  let pump: Promise<void> | undefined;
  let stopped = false;
  let timer: ReturnType<typeof setTimeout> | undefined;
  let finish!: (success: boolean) => void;
  const ended = new Promise<boolean>(resolve => { finish = resolve; });
  const stop = (ok: boolean) => {
    if (stopped) return;
    stopped = true;
    if (timer) clearTimeout(timer);
    controller.abort();
    finish(ok);
  };
  const fail = () => stop(false);
  const activity = () => {
    if (timer) clearTimeout(timer);
    if (!stopped) timer = setTimeout(fail, 30_000);
  };
  const assertLive = () => {
    if (stopped || context.signal.aborted) throw new BotaJsHostError('operation_cancelled', context.operation);
    check();
  };
  const write = (value: number[]) => gatt(() => {
    assertLive();
    return ports.ble.write(endpoint, Uint8Array.from(value), true, stream);
  });
  // Wait for READY; host reads return at most one frame's worth of bytes.
  const downstream = async () => {
    while (!stopped) {
      const bytes = await socket!.read(opening.limit);
      if (stopped) return;
      assertLive();
      if (!bytes.length) {
        await write(codec({ op: 'close', reason: 0 }) as number[]);
        stop(true);
        return;
      }
      await write(codec({ op: 'send', bytes: Array.from(bytes) }) as number[]);
      activity();
    }
  };
  // A mobile stack can acknowledge an indication before its JS callback runs.
  // Bound the queue and abort the whole TLS stream instead of losing a fragment.
  let queued = 0;
  let upstream = Promise.resolve();
  const indication = (bytes: unknown) => {
    if (stopped) return;
    if (!(bytes instanceof Uint8Array) || bytes.length > 512 || ++queued > 32) { fail(); return; }
    const frame = Array.from(bytes);
    upstream = upstream.then(async () => {
      assertLive();
      const action = codec({ op: 'receive', bytes: frame }) as unknown as Action | null;
      if (!action) return;
      activity();
      if (action.event === 'ready') pump = downstream().catch(fail);
      else if (action.event === 'data') await socket!.write(Uint8Array.from(action.bytes));
      else stop(action.bytes[0] === 0);
    }).catch(fail).finally(() => { queued--; });
  };
  context.signal.addEventListener('abort', fail);
  try {
    activity();
    assertLive();
    socket = await ports.openResetSocket(stream);
    assertLive();
    subscription = await gatt(() => ports.ble.subscribe(
      { ...endpoint, subscriptionType: 'indication' }, indication, stream, fail));
    assertLive();
    await write(opening.bytes);
    if (!await ended) throw new BotaJsHostError('reset_transport_failed', context.operation);
  } finally {
    stop(false);
    context.signal.removeEventListener('abort', fail);
    // Closing the socket releases a pending read. A late BLE write must also
    // settle before the executor can hand this connection to another operation.
    const cleanup = await Promise.allSettled([
      Promise.resolve().then(() => subscription?.remove()),
      Promise.resolve().then(() => socket?.close()),
      upstream, pump,
    ]);
    codec({ op: 'drop' });
    for (const result of cleanup) {
      if (result.status === 'rejected') {
        onCleanupFailure(result.reason);
        throw new BotaJsHostError('reset_cleanup_failed', context.operation);
      }
    }
  }
}
