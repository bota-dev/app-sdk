import type { GattAddress, JsBlePort, JsGattValue, JsHostContext, JsHostSubscription, JsValue } from './contracts';

type Stage = 'reconnect_discovery' | 'reconnect_total' | 'scan' | 'first_scan' | 'stop_scan' | 'connect' | 'discover' | 'mtu' | 'security' | 'has_service'
  | 'read' | 'write' | 'subscribe' | 'first_notification' | 'unsubscribe' | 'disconnect' | 'link_lost'
  | 'control_queue' | 'gatt' | 'notifications' | 'reads' | 'writes' | 'gatt_summary';
type Failure = {
  code?: 'timeout' | 'cancelled' | 'disconnected' | 'busy' | 'security' | 'failed';
  bleErrorCode?: number; androidErrorCode?: number; iosErrorCode?: number; attErrorCode?: number;
};
type Identity = { operationId: string; operation: string; traceId?: string };
type Queue = { turn?: number; previousTurn?: number; previousOperationId?: string; previousOperation?: string };
export type BleDiagnosticEvent = Readonly<Identity & Queue & Failure & {
  stage: Stage; startMs: number; durationMs: number; outcome: 'ok' | 'error'; slow: boolean;
  characteristic?: string; queueMs?: number; bytes?: number; mtu?: number;
  count?: number; errors?: number; timeouts?: number; maxMs?: number; maxQueueMs?: number;
}>;
export interface BleDiagnostics {
  level(): 'off' | 'summary' | 'debug';
  onEvent(event: BleDiagnosticEvent): void | Promise<void>;
}

const operations = new Set(['Discover', 'Connect', 'Reconnect', 'Disconnect', 'Provision', 'Deprovision',
  'FactoryReset', 'TransferRecording', 'UpdateFirmware', 'FirmwareLogs', 'ListRecordings', 'ConfirmRecording', 'Upload',
  'RecordingControl', 'readStatus', 'readAuthNonce', 'readRecordingActivity', 'readRecordingState',
  'configureSecureWiFi', 'scanWiFiNetworks', 'readWiFiStatus', 'readConnectionSettings', 'writeConnectionSettings']);
const trace = /^rec-[a-z0-9]{1,16}-[a-z0-9]{1,12}-[a-z0-9]{1,12}$/;
const now = () => (globalThis as { performance?: { now?(): number } }).performance?.now?.() ?? Date.now();
const elapsed = (start: number) => Math.max(0, Math.round(now() - start));
const valid = (n: unknown): n is number => typeof n === 'number' && Number.isSafeInteger(n) && n >= 0;
let runtimeNumber = 0;

function failure(error: unknown): Failure {
  const result: Failure = { code: 'failed' };
  try {
    const e = (error ?? {}) as Record<string, unknown>;
    for (const key of ['bleErrorCode', 'androidErrorCode', 'iosErrorCode', 'attErrorCode'] as const) {
      const n = e[key === 'bleErrorCode' ? 'errorCode' : key];
      if (typeof n === 'number' && Number.isSafeInteger(n) && Math.abs(n) <= 2147483647) result[key] = n;
    }
    switch (e.code) {
      case 'timeout': case 'operation_timeout': case 'OPERATION_TIMEOUT': case 'ble_security_timeout': result.code = 'timeout'; break;
      case 'cancelled': case 'operation_cancelled': case 'OPERATION_CANCELLED': case 'stale_host_owner': result.code = 'cancelled'; break;
      case 'not_connected': case 'disconnected': result.code = 'disconnected'; break;
      case 'operation_in_progress': case 'ble_pairing_busy': result.code = 'busy'; break;
      case 'ble_security_failed': case 'ble_pairing_failed': case 'ble_pairing_rejected': result.code = 'security'; break;
      default:
        if (e.errorCode === 2) result.code = 'cancelled';
        if (e.errorCode === 3) result.code = 'timeout';
        if (e.errorCode === 201 || e.errorCode === 205) result.code = 'disconnected';
    }
  } catch { /* A platform exception can contain throwing accessors. */ }
  return result;
}

function size(value: JsGattValue | undefined) {
  try {
    if (value instanceof Uint8Array) return value.byteLength;
    const n = Number(value?.byteLength);
    return valid(n) ? n : undefined;
  } catch { return undefined; }
}

type Stats = {
  stage: 'notifications' | 'reads' | 'writes' | 'gatt_summary'; characteristic?: string;
  startMs: number; durationMs: number; count: number; bytes?: number; errors: number; timeouts: number;
  maxMs: number; maxQueueMs: number; last?: Failure; longestQueue?: Queue;
};
type Owner = { id: Identity; scanStarted?: number; totals: Map<string, Stats>; accesses: number };
export type QueueTicket = {
  owner: Owner; start: number; queue: Queue; entered?: number; characteristic?: string;
  level?: ReturnType<BleDiagnostics['level']>;
  io?: 'read' | 'write'; bytes?: number; ioStart?: number;
};
const transfer = (owner: Owner, alias?: string) =>
  owner.id.operation === 'UpdateFirmware' || owner.id.operation === 'TransferRecording' ||
  owner.id.operation === 'FirmwareLogs' ||
  !!alias && /^CHAR_(AUDIO_DATA|DEVICE_LOG_DATA|RECORDING_TRANSFER|TRANSFER_|RECORDING_LIST)/.test(alias);

// No device addresses, protocol bytes, raw operation names or native messages cross this boundary.
// A generation belongs to one executor. Passive subscriptions retain their own identity after it retires.
export class BleMonitor {
  private readonly runtime = ++runtimeNumber;
  private next = 0;
  private turn = 0;
  private readonly aliases = new Map<string, string>();
  private readonly owners = new Map<string, Owner>();
  private tail?: QueueTicket;
  private readonly active = new WeakMap<JsHostContext, QueueTicket>();

  constructor(private readonly observer: BleDiagnostics, metadata: Record<string, JsValue>,
    private readonly controls: readonly string[]) {
    for (const [key, value] of Object.entries(metadata)) {
      if (/^CHAR_[A-Z0-9_]+$/.test(key) && typeof value === 'string') this.aliases.set(value.toLowerCase(), key);
    }
  }

  private level() {
    try {
      const level = this.observer.level();
      return level === 'debug' || level === 'summary' ? level : 'off';
    } catch { return 'off'; }
  }

  private create(name: string, traceId?: string): Owner {
    const operation = operations.has(name) ? name : this.controls.includes(name) ? 'DeviceControl'
      : name === 'ReadIdentity' ? 'Connect' : name === 'VerifyFirmwareConnection' ? 'UpdateFirmware' : 'unknown';
    const id: Identity = { operationId: `b${this.runtime}-${++this.next}`, operation };
    if (typeof traceId === 'string' && trace.test(traceId)) id.traceId = traceId;
    return { id, totals: new Map(), accesses: 0 };
  }

  private owner(context: JsHostContext) {
    let owner = this.owners.get(context.generation);
    if (!owner) {
      owner = this.create(context.operation);
      this.owners.set(context.generation, owner);
    }
    return owner;
  }

  private emit(owner: Owner, stage: Stage, startMs: number,
    extra: Partial<BleDiagnosticEvent> = {}, summary = false) {
    const durationMs = extra.durationMs ?? elapsed(startMs);
    const slow = (extra.maxMs ?? durationMs) >= 500;
    const outcome = extra.code ? 'error' : 'ok';
    const event: BleDiagnosticEvent = { ...owner.id, stage, startMs, durationMs, outcome, slow, ...extra };
    // Even level() is arbitrary host code. The adapter can be between shifting
    // its FIFO and installing the new owner here. Recheck at delivery so a
    // queued debug event cannot escape after a downgrade or shutdown.
    void Promise.resolve().then(() => {
      const level = this.level();
      if (level === 'off' || (level !== 'debug' && !summary && !slow && outcome === 'ok' && stage !== 'disconnect')) return;
      return this.observer.onEvent(event);
    }).catch(() => undefined);
  }

  private count(owner: Owner, stage: Stats['stage'], characteristic: string | undefined, start: number,
    ms: number, bytes?: number, error?: Failure, queueMs = 0, queue?: Queue) {
    const key = stage + (characteristic ?? '');
    if (this.level() === 'off') { owner.totals.delete(key); return; }
    let stats = owner.totals.get(key);
    if (!stats) {
      stats = { stage, characteristic, startMs: start, durationMs: 0, count: 0, errors: 0, timeouts: 0, maxMs: 0, maxQueueMs: 0 };
      owner.totals.set(key, stats);
    }
    stats.count++;
    stats.durationMs = elapsed(stats.startMs);
    if (bytes !== undefined) stats.bytes = (stats.bytes ?? 0) + bytes;
    stats.maxMs = Math.max(stats.maxMs, ms);
    if (queueMs > stats.maxQueueMs) {
      stats.maxQueueMs = queueMs;
      stats.longestQueue = queue;
    }
    if (error) {
      stats.errors++;
      if (error.code === 'timeout') stats.timeouts++;
      stats.last = error;
    }
    if (stats.durationMs >= 5000) this.flush(owner, key, stats);
  }

  private flush(owner: Owner, key: string, stats: Stats) {
    owner.totals.delete(key);
    const { stage, startMs, last, longestQueue, ...counts } = stats;
    this.emit(owner, stage, startMs, { ...counts, ...last, ...longestQueue }, stage !== 'notifications' ||
      transfer(owner, stats.characteristic) || stats.count >= 32);
  }

  private flushAll(owner: Owner) {
    for (const [key, stats] of owner.totals) this.flush(owner, key, stats);
  }

  finish(generation: string) {
    const owner = this.owners.get(generation);
    if (owner) this.flushAll(owner);
    this.owners.delete(generation);
  }

  private ticket(owner: Owner, previous?: QueueTicket): QueueTicket {
    const queue: Queue = { turn: ++this.turn };
    if (previous) {
      queue.previousTurn = previous.queue.turn;
      queue.previousOperationId = previous.owner.id.operationId;
      queue.previousOperation = previous.owner.id.operation;
    }
    return { owner, start: now(), queue };
  }

  control(name: string, previous?: QueueTicket, traceId?: string) {
    return this.ticket(this.create(name, traceId), previous);
  }

  admit(ticket: QueueTicket, error?: Failure) {
    if (ticket.entered !== undefined) return;
    ticket.entered = now();
    const queueMs = elapsed(ticket.start);
    this.emit(ticket.owner, 'control_queue', ticket.start, { ...ticket.queue, queueMs, durationMs: queueMs, ...error });
  }

  reject(ticket: QueueTicket, error: unknown) {
    if (ticket.entered === undefined) this.admit(ticket, failure(error));
  }

  bind(ticket: QueueTicket, context: JsHostContext) {
    this.owners.set(context.generation, ticket.owner);
  }

  enqueue(context: JsHostContext) {
    const ticket = this.ticket(this.owner(context), this.tail);
    this.tail = ticket;
    return ticket;
  }

  enter(ticket: QueueTicket, context: JsHostContext) {
    ticket.entered = now();
    // The executor has installed its tail and still checks ownership after this.
    // Never call the host between a final binding check and the port invocation.
    ticket.level = this.level();
    this.active.set(context, ticket);
  }

  // Complete hot reads/writes in the executor's existing GATT settlement turn.
  // No packet observer promise, event object or log callback is scheduled.
  settle(ticket: QueueTicket, context: JsHostContext, result?: unknown, error?: Failure) {
    if (this.tail === ticket) this.tail = undefined;
    this.active.delete(context);
    if (ticket.level === 'off') return;
    const queueMs = Math.max(0, Math.round((ticket.entered ?? now()) - ticket.start));
    const { owner, characteristic, io } = ticket;
    if (io || transfer(owner, characteristic)) {
      if (io) this.count(owner, io === 'write' ? 'writes' : 'reads', characteristic, ticket.ioStart!,
        elapsed(ticket.ioStart!), error ? undefined : io === 'write' ? ticket.bytes : size(result as JsGattValue), error);
      this.count(owner, 'gatt_summary', characteristic, ticket.start, elapsed(ticket.start), undefined, error, queueMs, ticket.queue);
    } else {
      this.emit(owner, 'gatt', ticket.start, { ...ticket.queue, characteristic, queueMs, ...error });
    }
  }

  failed(ticket: QueueTicket, context: JsHostContext, error: unknown) {
    this.settle(ticket, context, undefined, failure(error));
  }

  private observe<T>(owner: Owner, stage: Stage, work: () => Promise<T>, characteristic?: string, bytes?: number) {
    const start = now();
    const failed = (error: unknown) => this.emit(owner, stage, start, { characteristic, ...failure(error) });
    try {
      const pending = work();
      void pending.then(value => this.emit(owner, stage, start, {
        characteristic, bytes: stage === 'read' ? size(value as JsGattValue) : bytes,
        ...(stage === 'mtu' && valid(value) && { mtu: value }),
      }), failed);
      return pending;
    } catch (error) { failed(error); throw error; }
  }

  private alias(address: GattAddress) {
    return this.aliases.get(address.characteristicUuid.toLowerCase()) ?? 'UNKNOWN';
  }

  private io<T>(context: JsHostContext, address: GattAddress, stage: 'read' | 'write', work: () => Promise<T>, bytes?: number) {
    const characteristic = this.alias(address);
    const ticket = this.active.get(context);
    if (ticket) {
      if (ticket.level === 'off') return work();
      ticket.characteristic = characteristic;
      // Bound detailed traffic even for a future data characteristic whose
      // protocol alias is not yet known. Ordinary recording turns stay below 32.
      if (transfer(ticket.owner, characteristic) || ++ticket.owner.accesses > 32) {
        ticket.io = stage;
        ticket.bytes = bytes;
        ticket.ioStart = now();
        return work();
      }
    }
    return this.observe(this.owner(context), stage, work, characteristic, bytes);
  }

  private listen<T>(context: JsHostContext, characteristic: string | undefined,
    install: (value: (v: T) => void, error: (e: unknown) => void) => Promise<JsHostSubscription>,
    deliver: (value: T) => void, fail?: (error: unknown) => void) {
    const scan = characteristic === undefined;
    const owner: Owner = { id: this.owner(context).id, totals: new Map(), accesses: 0 };
    const start = now();
    let first = true;
    const onValue = (value: T) => {
      const initial = first;
      first = false;
      const received = now();
      const bytes = scan ? undefined : size(value as JsGattValue);
      try { deliver(value); }
      finally {
        if (initial && this.level() !== 'off') this.emit(owner, scan ? 'first_scan' : 'first_notification',
          start, { characteristic, durationMs: Math.max(0, Math.round(received - start)) });
        if (!scan) this.count(owner, 'notifications', characteristic, received, 0, bytes);
      }
    };
    let reportedFailure = false;
    const onError = (error: unknown) => {
      try { fail?.(error); }
      finally {
        if (scan) this.emit(owner, 'scan', start, failure(error));
        else {
          this.count(owner, 'notifications', characteristic, now(), 0, undefined, failure(error));
          if (!reportedFailure) this.flushAll(owner);
          reportedFailure = true;
        }
      }
    };
    const pending = this.observe(owner, scan ? 'scan' : 'subscribe', () => install(onValue, onError), characteristic);
    return pending.then(subscription => ({
      remove: () => {
        this.flushAll(owner);
        return this.observe(owner, scan ? 'stop_scan' : 'unsubscribe', () => subscription.remove(), characteristic);
      },
    }));
  }

  startReconnect() {
    const owner = this.create('Reconnect');
    const start = now();
    return (error?: unknown) => this.emit(owner, 'reconnect_total', start,
      error === undefined ? {} : failure(error), true);
  }

  wrap(port: JsBlePort): JsBlePort {
    // Forward through the original receiver, including optional class methods.
    return {
      advertisementMetadata: port.advertisementMetadata?.bind(port),
      isSystemConnected: port.isSystemConnected?.bind(port),
      readBluetoothState: port.readBluetoothState?.bind(port),
      observeBluetoothState: port.observeBluetoothState?.bind(port),
      scan: (duplicates, value, context, error) => {
        if (context.operation === 'Reconnect') this.owner(context).scanStarted = now();
        return this.listen(context, undefined,
          (notify, fail) => port.scan(duplicates, notify, context, fail), value, error);
      },
      connect: (id, c, mode) => {
        const owner = this.owner(c);
        if (owner.scanStarted !== undefined) {
          this.emit(owner, 'reconnect_discovery', owner.scanStarted, {}, true);
          owner.scanStarted = undefined;
        }
        return this.observe(owner, 'connect', () => port.connect(id, c, mode));
      },
      discoverServices: (id, c) => this.observe(this.owner(c), 'discover', () => port.discoverServices(id, c)),
      ensureSecure: port.ensureSecure && ((id, c) => this.observe(this.owner(c), 'security', () => port.ensureSecure!(id, c))),
      verifyDiagnosticSecurity: port.verifyDiagnosticSecurity?.bind(port),
      hasDiagnosticPair: port.hasDiagnosticPair?.bind(port),
      hasService: port.hasService && ((id, service, c) =>
        this.observe(this.owner(c), 'has_service', () => port.hasService!(id, service, c))),
      getMtu: port.getMtu && ((id, c) => this.observe(this.owner(c), 'mtu', () => port.getMtu!(id, c))),
      disconnect: (id, c) => this.observe(this.owner(c), 'disconnect', () => port.disconnect(id, c)),
      observeDisconnect: port.observeDisconnect && ((id, lost, c) => {
        const owner = this.owner(c);
        return port.observeDisconnect!(id, error => {
          this.emit(owner, 'link_lost', now(), { code: 'disconnected' });
          lost(error);
        }, c);
      }),
      read: (a, c) => this.io(c, a, 'read', () => port.read(a, c)),
      write: (a, bytes, response, c) => this.io(c, a, 'write', () => port.write(a, bytes, response, c), bytes.byteLength),
      writeOpaque: port.writeOpaque && ((a, handle, offset, max, response, c) =>
        this.io(c, a, 'write', () => port.writeOpaque!(a, handle, offset, max, response, c))),
      subscribe: (a, value, c, error) => this.listen(c, this.alias(a),
        (notify, fail) => port.subscribe(a, notify, c, fail), value, error),
    };
  }
}
