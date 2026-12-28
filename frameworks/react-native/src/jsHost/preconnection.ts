import { formatAdvertisedMac } from '../deviceModel';
import type { BotaJsHostPorts, JsHostSubscription, JsValue, JsWorkflowResult } from './contracts';
import { createGeneratedJsCore } from './core';
import { BotaJsHostError, BotaJsHostExecutor } from './executor';

export interface BlePreconnection { cancel(): Promise<void> }
export interface PreconnectionClaim { handle: BlePreconnection; bindingKey: string }
interface Target {
  serialNumber: string;
  macAddress: string;
  bindingKey: string;
  isGattConnected?(peripheralId: string): Promise<boolean>;
}
interface Destination {
  executor: BotaJsHostExecutor;
  ports: BotaJsHostPorts;
  signal: AbortSignal;
  serial: string;
  mac?: string | null;
  bindingKey: string;
}
const pending = new WeakMap<BlePreconnection, (destination: Destination) => Promise<JsWorkflowResult | undefined>>();

function reconnectMac(value: unknown): string | null {
  const mac = formatAdvertisedMac(value);
  return mac === '00:00:00:00:00:00' || mac === 'FF:FF:FF:FF:FF:FF' ? null : mac;
}

// Both the authorized path and speculative path use the same Rust reconnect
// command, including the same restrictions on OS-only peripheral hints.
export function reconnectInput(ports: BotaJsHostPorts, serial: string, mac: string | null | undefined,
  hint: JsValue, timings: { scanTimeoutMs: number; connectionTimeoutMs: number },
  androidGattLookup?: Target['isGattConnected']) {
  const saved = hint as { device?: string; candidate?: Record<string, JsValue> } | null;
  const candidate = saved?.device === serial ? saved.candidate ?? {} : {};
  const cached = reconnectMac(candidate.advertised_address);
  const address = reconnectMac(mac) ?? cached;
  const id = address === cached && typeof candidate.peripheral_id === 'string' ? candidate.peripheral_id : undefined;
  const lookup = ports.platform === 'android' ? androidGattLookup : ports.ble.isSystemConnected?.bind(ports.ble);
  const command = { Reconnect: { device: serial, hint: {
    stored_peripheral_id: id ?? null, advertised_address: address, stored_name: candidate.name ?? null,
    scan_timeout_ms: String(timings.scanTimeoutMs), connection_timeout_ms: String(timings.connectionTimeoutMs),
  } } };
  return { command, address, name: typeof candidate.name === 'string' ? candidate.name : null,
    options: { savedConnection: hint, systemCandidate: lookup && id ? { id, lookup } : undefined,
      reconnectTarget: address ? { address, peripheralId: id } : undefined } };
}

export async function claimPreconnection(claim: PreconnectionClaim, destination: Omit<Destination, 'bindingKey'>) {
  const take = pending.get(claim.handle);
  if (!take) { await claim.handle.cancel(); return; }
  pending.delete(claim.handle);
  return take({ ...destination, bindingKey: claim.bindingKey });
}

/** One foreground attempt. The host must check permission without prompting before creating the BLE port. */
export function startBlePreconnection(ports: BotaJsHostPorts, target: Target): BlePreconnection {
  const { serialNumber: serial, bindingKey } = target;
  const address = reconnectMac(target.macAddress);
  const { lifecycle, platform, ble, signal } = ports;
  const namespace = ports.persistence.namespace;
  if (!address || !serial.trim() || !bindingKey.trim() || !namespace.trim() || signal?.aborted ||
      (platform !== 'android' && platform !== 'ios') || lifecycle?.current() !== 'foreground' ||
      !ble.observeDisconnect || !ble.ensureSecure) return { async cancel() {} };
  ports.checkScope?.();
  const controller = new AbortController();
  const core = createGeneratedJsCore();
  const key = 'connection/' + serial;
  let identity: JsValue | undefined;
  // No backend, protected material, file capabilities, events or durable writes.
  const source = new BotaJsHostExecutor(core, {
    apiVersion: 1, platform, ble, lifecycle, signal: controller.signal, randomBytes: ports.randomBytes.bind(ports),
    checkScope() {
      ports.checkScope?.();
      if (signal?.aborted || namespace !== ports.persistence.namespace || lifecycle.current() !== 'foreground') {
        throw new BotaJsHostError('scope_changed', 'Reconnect');
      }
    },
    persistence: { namespace, async load() { return null; }, async remove() {},
      async save(name, value) { if (name === key) identity = value; } },
  });
  let loss: JsHostSubscription | undefined;
  let appState: JsHostSubscription | undefined;
  let closing: Promise<void> | undefined;
  const handle = { cancel };
  const expire = () => { void cancel().catch(() => {}); };
  const timer = setTimeout(expire, 6000);
  signal?.addEventListener('abort', expire, { once: true });

  function cancel(): Promise<void> {
    if (closing) return closing;
    pending.delete(handle);
    clearTimeout(timer);
    signal?.removeEventListener('abort', expire);
    closing = Promise.resolve().then(async () => {
      try {
        const results = await Promise.allSettled([source.destroy(), loss?.remove(), appState?.remove()]);
        if (results.some(item => item.status === 'rejected') || source.cleanupUncertain) {
          throw new BotaJsHostError('cleanup_incomplete', 'Reconnect');
        }
      } finally { core.dispose(); }
    });
    controller.abort();
    return closing;
  }

  async function prepare() {
    appState = lifecycle!.observe(state => { if (state !== 'foreground') expire(); });
    const hint = await source.direct('LoadConnection', async context => {
      let radio = await ble.readBluetoothState?.(context);
      // A new CBCentralManager can briefly report Unknown, even with permission.
      // Only resample this transitional state, inside the original deadline.
      for (let i = 0; platform === 'ios' && radio === 'Unknown' && i < 3; i++) {
        source.check(context);
        await new Promise<void>(resolve => {
          const done = () => {
            clearTimeout(timeout);
            context.signal.removeEventListener('abort', done);
            resolve();
          };
          const timeout = setTimeout(done, 100);
          context.signal.addEventListener('abort', done, { once: true });
        });
        source.check(context);
        radio = await ble.readBluetoothState?.(context);
      }
      if (radio !== 'PoweredOn') throw new BotaJsHostError('bluetooth_unavailable', 'Reconnect');
      source.check(context);
      return ports.persistence.load(key, context);
    });
    const input = reconnectInput(ports, serial, address, hint, { scanTimeoutMs: 5000, connectionTimeoutMs: 10000 },
      target.isGattConnected);
    const result = await source.run(input.command, { operation: 'Reconnect', ...input.options,
      initialAutoReconnect: controller.signal, signal: controller.signal });
    const id = source.connectedPeripheralId;
    if (!id || !identity) throw new BotaJsHostError('connection_not_verified', 'Reconnect');
    await source.direct('ObserveDisconnect', async context => {
      loss = await ble.observeDisconnect!(id, expire, context);
      if (closing) { const late = loss; loss = undefined; await late.remove(); }
    });
    return result;
  }

  const work = prepare().catch(() => { expire(); return undefined; });
  pending.set(handle, async destination => {
    const { ports: authorized, executor, signal: loop } = destination;
    const matches = () => !closing && !loop.aborted && !authorized.signal?.aborted &&
      authorized.platform === platform && authorized.ble === ble && authorized.persistence.namespace === namespace &&
      authorized.lifecycle?.current() === 'foreground' && destination.bindingKey === bindingKey &&
      destination.serial === serial && reconnectMac(destination.mac) === address;
    loop.addEventListener('abort', expire, { once: true });
    authorized.signal?.addEventListener('abort', expire, { once: true });
    try {
      if (!matches()) return;
      const result = await work;
      if (!result || !matches()) return;
      source.checkControlAdmission('Reconnect');
      await executor.direct('SaveConnectionIdentity', async context => {
        if (!matches()) return;
        await authorized.persistence.save(key, identity!, context);
      }, { signal: loop });
      if (!matches()) return;
      executor.takePreconnection(source, loop, controller.signal);
      return result;
    } finally {
      loop.removeEventListener('abort', expire);
      authorized.signal?.removeEventListener('abort', expire);
      await cancel();
    }
  });
  return handle;
}
