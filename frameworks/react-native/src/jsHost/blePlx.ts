import { Buffer } from 'buffer';
import type { JsBlePort, JsHostCandidate, JsHostContext, JsHostSubscription } from './contracts';
import { createGeneratedJsCore } from './core';
import { decodeBotaAdvertisement, formatAdvertisedDeviceName } from '../deviceModel';

const CANCEL_STATE_QUERY_MS = 1_000;
const SCAN_MODE_LOW_LATENCY = 2; // react-native-ble-plx ScanMode.LowLatency

interface Subscription { remove(): void | Promise<void> }
interface Characteristic { value?: string | null }
interface Peripheral {
  id: string;
  name: string | null;
  localName?: string | null;
  manufacturerData?: string | null;
  rssi: number | null;
  mtu: number;
  discoverAllServicesAndCharacteristics(transactionId?: string): Promise<Peripheral>;
}
/** Structural subset of react-native-ble-plx. The host owns permissions and manager lifetime. */
export interface BlePlxManager {
  state?(): Promise<string>;
  onStateChange?(listener: (state: string) => void, emitCurrentState?: boolean): Subscription;
  startDeviceScan(uuids: string[] | null, options: { allowDuplicates: boolean; scanMode?: typeof SCAN_MODE_LOW_LATENCY },
    listener: (error: Error | null, device: Peripheral | null) => void): void | Promise<void>;
  stopDeviceScan(): void | Promise<void>;
  connectedDevices?(serviceUUIDs: string[]): Promise<Peripheral[]>;
  characteristicsForDevice?(id: string, service: string): Promise<readonly {
    uuid: string; isWritableWithResponse: boolean; isIndicatable: boolean; isNotifiable?: boolean;
  }[]>;
  servicesForDevice?(deviceIdentifier: string): Promise<readonly { uuid: string }[]>;
  connectToDevice(id: string, options?: { requestMTU?: number; autoConnect?: boolean }): Promise<Peripheral>;
  isDeviceConnected?(id: string): Promise<boolean>;
  cancelDeviceConnection(id: string): Promise<Peripheral>;
  requestMTUForDevice(id: string, mtu: number, transactionId?: string): Promise<Peripheral>;
  readCharacteristicForDevice(id: string, service: string, characteristic: string,
    transactionId?: string): Promise<Characteristic>;
  writeCharacteristicWithResponseForDevice(id: string, service: string, characteristic: string,
    base64: string, transactionId?: string): Promise<Characteristic>;
  writeCharacteristicWithoutResponseForDevice(id: string, service: string, characteristic: string,
    base64: string, transactionId?: string): Promise<Characteristic>;
  monitorCharacteristicForDevice(id: string, service: string, characteristic: string,
    listener: (error: Error | null, value: Characteristic | null) => void,
    transactionId?: string, subscriptionType?: 'indication'): Subscription;
  onDeviceDisconnected(id: string, listener: (error: Error | null, device: Peripheral | null) => void): Subscription;
  cancelTransaction(transactionId: string): void | Promise<void>;
}

/** JS OS integration through an installed BLE library; contains no Bota packet formats. */
export function createBlePlxPort(manager: BlePlxManager): JsBlePort {
  return createPlatformBlePlxPort(manager);
}

export function createPlatformBlePlxPort(manager: BlePlxManager, platform?: string): JsBlePort {
  const policy = (() => {
    const core = createGeneratedJsCore();
    try {
      return core.codec('protocolMetadata', {}) as { DEFAULT_MTU: number; MAX_MTU: number;
        mtuObservationAttempts: number; mtuObservationDelayMs: number; SERVICE_BOTA_CONTROL: string };
    } finally { core.dispose(); }
  })();
  let scan: JsHostSubscription | undefined;
  const connected = new Map<string, { device: Peripheral; connectMtu?: number; discovered?: boolean }>();
  const connectionGenerations = new Map<string, bigint>();
  const linkLossObservers = new Set<(peripheralId: string, generation: bigint, reason?: string) => void>();
  // PLX routes disconnects by peripheral ID, including delayed duplicate
  // notifications delivered to the listener of a replacement connection.
  const verifyNativeLoss = new Set<string>();
  let connectionGeneration = 0n;
  const uncertainConnections = new Set<string>();
  let poweredOff = false;
  let radioEpoch = 0n;
  let radioObservers = 0;
  type PendingConnect = { retired: boolean; retire(): void; cancellation?: Promise<void>; cancellationFailed: boolean };
  const pendingConnects = new Map<string, PendingConnect>();
  const retireLink = (peripheralId: string, generation: bigint, reason?: string) => {
    if (connectionGenerations.get(peripheralId) !== generation) return;
    verifyNativeLoss.add(peripheralId);
    connected.delete(peripheralId);
    connectionGenerations.delete(peripheralId);
    uncertainConnections.delete(peripheralId);
    for (const notify of linkLossObservers) notify(peripheralId, generation, reason);
  };
  const confirmGattLoss = (peripheralId: string | undefined, generation: bigint | undefined, error: unknown) => {
    const code = (error as { errorCode?: number } | null)?.errorCode;
    if (!peripheralId || generation === undefined || connectionGenerations.get(peripheralId) !== generation ||
        (code !== 102 && code !== 201 && code !== 205)) return;
    // Android may reject GATT traffic before delivering its
    // disconnection event. Only an OS-confirmed loss retires the captured link.
    return (async () => {
      let lost = false;
      try {
        lost = await manager.isDeviceConnected?.(peripheralId) === false ||
          (code === 102 && await manager.state?.() === 'PoweredOff');
      } catch {
        try { lost = await manager.state?.() === 'PoweredOff'; } catch { return; }
      }
      if (lost && connectionGenerations.get(peripheralId) === generation) {
        retireLink(peripheralId, generation, 'Bluetooth link disconnected');
      }
    })();
  };
  const advertisementMetadata = new Map<string, ReturnType<typeof decodeBotaAdvertisement>>();
  const id = (value: string | undefined): string => {
    if (!value) throw new Error('GATT call requires a captured peripheral ID');
    return value;
  };
  const check = (context: JsHostContext) => {
    if (context.signal.aborted) throw Object.assign(new Error('BLE operation cancelled'), { code: 'cancelled' });
  };
  const cleanupFailure = (cause: unknown) => Object.assign(new Error('BLE cleanup incomplete'), {
    code: 'cleanup_incomplete', cause,
  });
  const gattError = (error: unknown, address: { serviceUuid: string; characteristicUuid: string; peripheralId?: string }, write = false) => {
    if (!error || typeof error !== 'object' || !('errorCode' in error)) return error;
    // BLE PLX reports these local discovery failures before submitting an ATT write.
    const code = error.errorCode === 404 ? 'characteristic_not_found'
      : error.errorCode === 302 ? 'service_not_found' : undefined;
    return code ? Object.assign(new Error('Requested BLE endpoint is absent'), {
      code, errorCode: error.errorCode,
      ...Object.fromEntries(['androidErrorCode', 'iosErrorCode', 'attErrorCode'].flatMap(key => {
        const value = (error as Record<string, unknown>)[key];
        return typeof value === 'number' && Number.isSafeInteger(value) ? [[key, value]] : [];
      })),
      serviceUuid: address.serviceUuid, characteristicUuid: address.characteristicUuid, peripheralId: address.peripheralId,
      ...(write ? { notSubmitted: true } : {}),
    }) : error;
  };
  let transaction = 0;
  const oneShot = async <T>(context: JsHostContext, body: (transactionId: string) => Promise<T>): Promise<T> => {
    check(context);
    const transactionId = `bota:${context.generation}:${context.requestId}:${++transaction}`;
    let cancellation: Promise<void> | undefined;
    let cancellationFailed = false;
    let cancellationError: unknown;
    const abort = () => {
      cancellation ??= Promise.resolve().then(() => manager.cancelTransaction(transactionId)).then(
        () => {}, error => { cancellationFailed = true; cancellationError = error; });
    };
    context.signal.addEventListener('abort', abort, { once: true });
    try {
      const result = await body(transactionId);
      check(context);
      return result;
    } finally {
      context.signal.removeEventListener('abort', abort);
      // A failed cancel cannot escape the listener or release this submitted IO.
      await cancellation;
      if (cancellationFailed) throw cleanupFailure(cancellationError);
    }
  };
  return {
    ...(platform === 'ios' && manager.connectedDevices ? {
      async isSystemConnected(peripheralId: string) {
        const devices = await manager.connectedDevices!([policy.SERVICE_BOTA_CONTROL]);
        return devices.some(device => device.id === peripheralId);
      },
    } : {}),
    advertisementMetadata(peripheralId) {
      const metadata = advertisementMetadata.get(peripheralId);
      return metadata?.deviceType ? { deviceType: metadata.deviceType,
        ...(metadata.serialSuffix ? { serialSuffix: metadata.serialSuffix } : {}) } : undefined;
    },
    ...(manager.state ? { async readBluetoothState(context: JsHostContext) {
      check(context); const value = await manager.state!(); check(context); return value;
    } } : {}),
    ...(manager.onStateChange ? { async observeBluetoothState(onState: (state: string) => void,
      context: JsHostContext, onError?: (error: unknown) => void): Promise<JsHostSubscription> {
      check(context);
      let active = true, removed = false;
      let removal: Promise<void> | undefined;
      const subscription = manager.onStateChange!(value => {
        if (!active || context.signal.aborted) return;
        if (value === 'PoweredOff') {
          poweredOff = true;
          radioEpoch++;
          for (const [peripheralId, attempt] of pendingConnects) {
            verifyNativeLoss.add(peripheralId);
            attempt.retire();
          }
        } else if (value === 'PoweredOn') {
          poweredOff = false;
        }
        onState(value);
        // Power loss invalidates every GATT link even when Android omits the
        // peripheral-specific notification. Each observer checks its generation.
        if (value === 'PoweredOff') {
          for (const [peripheralId, generation] of connectionGenerations) {
            retireLink(peripheralId, generation, 'Bluetooth is powered off');
          }
        }
      }, false);
      radioObservers++;
      const remove = () => {
        if (removed) return Promise.resolve();
        if (active && --radioObservers === 0) poweredOff = false;
        active = false; context.signal.removeEventListener('abort', abort);
        removal ??= Promise.resolve().then(() => subscription.remove()).then(
          () => { removed = true; }, error => { removal = undefined; throw cleanupFailure(error); });
        return removal;
      };
      const abort = () => { void remove().catch(error => { try { onError?.(error); } catch {} }); };
      context.signal.addEventListener('abort', abort, { once: true });
      if (context.signal.aborted) await remove();
      return { remove };
    } } : {}),
    async scan(allowDuplicates, onCandidate, context, onError) {
      check(context);
      if (scan) throw new Error('A BLE scan already owns this port');
      advertisementMetadata.clear();
      let active = true;
      let removed = false;
      let startup: Promise<void> | undefined;
      let retrieval: Promise<void> | undefined;
      let removal: Promise<void> | undefined;
      const observations = new Map<string, JsHostCandidate>();
      const subscription: JsHostSubscription = { remove() {
        if (removed) return Promise.resolve();
        active = false;
        context.signal.removeEventListener('abort', abort);
        removal ??= (async () => {
          await startup?.catch(() => {});
          try { await manager.stopDeviceScan(); } catch (error) { throw cleanupFailure(error); }
          await retrieval;
          removed = true;
          if (scan === subscription) scan = undefined;
        })().catch(error => { removal = undefined; throw error; });
        return removal;
      } };
      const abort = () => { void subscription.remove().catch(error => { try { onError?.(error); } catch {} }); };
      scan = subscription;
      context.signal.addEventListener('abort', abort, { once: true });
      try {
        // Android may deliver ADV_DATA and SCAN_RSP in separate callbacks. OS
        // duplicates must stay enabled so the local name can enrich the first
        // observation; this port restores the caller's duplicate policy below.
        const options = context.lowLatencyScan && platform !== 'ios'
          ? { allowDuplicates: true, scanMode: SCAN_MODE_LOW_LATENCY } as const
          : { allowDuplicates: true };
        startup = Promise.resolve().then(() => manager.startDeviceScan(null, options, (error, device) => {
          if (!active || context.signal.aborted) return;
          if (error) { onError?.(error); return; }
          if (!device) return;
          const previous = observations.get(device.id);
          const observedMetadata = decodeBotaAdvertisement(device.manufacturerData);
          if (observedMetadata?.deviceType) advertisementMetadata.set(device.id, observedMetadata);
          const metadata = observedMetadata?.deviceType
            ? observedMetadata : advertisementMetadata.get(device.id) ?? observedMetadata;
          const observedName = metadata?.deviceType
            ? formatAdvertisedDeviceName(metadata.deviceType, metadata.serialSuffix)
            : device.localName ?? device.name;
          const candidate: JsHostCandidate = {
            peripheral_id: device.id,
            name: observedName || previous?.name || null,
            advertised_address: metadata?.macAddress ?? previous?.advertised_address ?? null,
            rssi: device.rssi ?? previous?.rssi ?? -127,
          };
          observations.set(device.id, candidate);
          const enriched = !previous || candidate.name !== previous.name ||
            candidate.advertised_address !== previous.advertised_address;
          if (allowDuplicates || enriched) onCandidate(candidate);
        }));
        await startup;
        check(context);
        if (manager.connectedDevices && !context.systemLookupAttempted) {
          // iOS may retain a system link after the previous app owner retires.
          // Retrieve candidates only; normal connect and Rust serial verification
          // must still acquire and identify this port's own connection.
          retrieval = Promise.resolve().then(() => {
            if (!active || context.signal.aborted) return [];
            return manager.connectedDevices!([policy.SERVICE_BOTA_CONTROL]);
          }).then(devices => {
            if (!active || context.signal.aborted) return;
            for (const device of devices) {
              if (!active || context.signal.aborted) return;
              if (observations.has(device.id)) continue;
              const candidate: JsHostCandidate = { peripheral_id: device.id,
                ...(context.operation === 'Reconnect' ? { systemConnected: true } : {}),
                name: device.name || device.localName || null, advertised_address: null, rssi: -127 };
              observations.set(device.id, candidate);
              onCandidate(candidate);
            }
          }, error => { if (active && !context.signal.aborted) onError?.(error); });
        }
        return subscription;
      } catch (error) { await subscription.remove(); throw error; }
    },
    async connect(peripheralId, context, mode) {
      check(context);
      const radioLoss = () => Object.assign(new Error('Bluetooth powered off during connection'), {
        code: 'connection_failed', retryable: true,
      });
      const epoch = radioEpoch;
      const busy = () => Object.assign(new Error('Peripheral connection already pending'), {
        code: 'operation_in_progress', retryable: true,
      });
      if (poweredOff) throw radioLoss();
      // PLX cancels by peripheral ID. Acquire ownership only after the previous
      // owner's exact native cancellation has acknowledged. If it fails, the
      // old connect still owns any later result and the caller can retry.
      let previous: PendingConnect | undefined;
      while ((previous = pendingConnects.get(peripheralId))) {
        const cancellation = previous.cancellation;
        if (!previous.retired || !cancellation) throw busy();
        await cancellation;
        check(context);
        if (poweredOff || epoch !== radioEpoch) throw radioLoss();
        if (pendingConnects.get(peripheralId) !== previous || cancellation !== previous.cancellation) continue;
        if (previous.cancellationFailed) throw busy();
        break;
      }
      if (uncertainConnections.has(peripheralId)) throw cleanupFailure('Connection cleanup pending');
      let cancellationError: unknown;
      let connectionSettled = false;
      let cancellationBeforeConnection = false;
      const cancelNative = () => {
        attempt.cancellation = (async () => {
          try {
            await manager.cancelDeviceConnection(peripheralId);
            if (attempt.retired) attempt.cancellationFailed = false;
            cancellationBeforeConnection = !connectionSettled;
          } catch (error) {
            attempt.cancellationFailed = true;
            cancellationError ??= error;
          }
        })();
        return attempt.cancellation;
      };
      const reportCancellation = (phase: 'started' | 'completed' | 'failed', error?: unknown) => {
        try { context.onConnectCancel?.(phase, error); }
        catch { /* A diagnostic observer never owns native cancellation. */ }
      };
      const abort = () => {
        if (!attempt.cancellation && pendingConnects.get(peripheralId) === attempt) {
          void cancelNative();
          reportCancellation('started');
        }
      };
      const attempt: PendingConnect = { retired: false, cancellationFailed: false,
        retire() { attempt.retired = true; abort(); } };
      pendingConnects.set(peripheralId, attempt);
      context.signal.addEventListener('abort', abort, { once: true });
      try {
        let device: Peripheral | undefined;
        let connectionError: unknown;
        // A second MTU exchange on a retained Android link can overlap the
        // first serial read. getMtu still checks the live link after admission.
        const deferMtu = platform === 'android' && context.operation === 'Reconnect' &&
          context.retainedGatt === true && mode !== 'known';
        try { device = await manager.connectToDevice(peripheralId, {
          ...(deferMtu ? {} : { requestMTU: policy.MAX_MTU }),
          ...(mode === 'known' ? { autoConnect: true } : {}) }); }
        catch (error) { connectionError = error; }
        connectionSettled = true;
        if (context.signal.aborted || attempt.retired) {
          abort();
          await attempt.cancellation;
          if (device && pendingConnects.get(peripheralId) === attempt && (cancellationBeforeConnection || attempt.cancellationFailed)) {
            await cancelNative();
          }
          // On iOS PLX disposes a pending connection and rejects BOTH calls
          // with OperationCancelled (2). Join both before asking the OS for
          // proof. Never infer disconnection from an error code alone.
          let confirmedCancellation = false;
          if (platform === 'ios' && !attempt.retired && context.signal.aborted && !device &&
              pendingConnects.get(peripheralId) === attempt && attempt.cancellationFailed &&
              (connectionError as { errorCode?: number } | null)?.errorCode === 2 &&
              (cancellationError as { errorCode?: number } | null)?.errorCode === 2) {
            // Only the read-only proof may time out. Native cancellation and
            // Connect must both settle before we can release the peripheral.
            let timer: ReturnType<typeof setTimeout> | undefined;
            try {
              confirmedCancellation = await Promise.race([
                manager.isDeviceConnected?.(peripheralId),
                new Promise<undefined>(resolve => { timer = setTimeout(() => resolve(undefined), CANCEL_STATE_QUERY_MS); }),
              ]) === false;
            } catch { /* An unavailable or failed query leaves cleanup uncertain. */ }
            finally { if (timer !== undefined) clearTimeout(timer); }
            if (confirmedCancellation && !attempt.retired && pendingConnects.get(peripheralId) === attempt) {
              attempt.cancellationFailed = false;
            }
          }
          reportCancellation(attempt.cancellationFailed ? 'failed' : 'completed', cancellationError);
          if (pendingConnects.get(peripheralId) === attempt) {
            if (attempt.cancellationFailed && (!attempt.retired || device)) {
              uncertainConnections.add(peripheralId);
              throw cleanupFailure(cancellationError);
            }
            connected.delete(peripheralId);
            connectionGenerations.delete(peripheralId);
          }
          if (confirmedCancellation && !attempt.cancellationFailed) {
            throw Object.assign(new Error('BLE operation cancelled'), { code: 'cancelled', errorCode: 2 });
          }
          check(context);
          throw radioLoss();
        }
        if (!device) throw connectionError;
        // The current Android client may already know the link capacity.
        // Android can negotiate 517 even when we requested 512.
        const connectMtu = platform === 'android' && device.id === peripheralId &&
          Number.isInteger(device.mtu) && device.mtu > policy.DEFAULT_MTU && device.mtu <= 517
          ? device.mtu : undefined;
        connected.set(peripheralId, { device, connectMtu });
        connectionGenerations.set(peripheralId, ++connectionGeneration);
      } finally {
        context.signal.removeEventListener('abort', abort);
        if (pendingConnects.get(peripheralId) === attempt) pendingConnects.delete(peripheralId);
      }
    },
    async discoverServices(peripheralId, context) {
      check(context);
      const link = connected.get(peripheralId);
      const generation = connectionGenerations.get(peripheralId);
      if (!link || generation === undefined) throw new Error('Peripheral has no local connection');
      const discovered = await oneShot(context, transactionId =>
        link.device.discoverAllServicesAndCharacteristics(transactionId));
      check(context);
      if (connectionGenerations.get(peripheralId) !== generation || connected.get(peripheralId) !== link) throw Object.assign(
        new Error('Peripheral changed during service discovery'), { code: 'connection_failed' });
      connected.set(peripheralId, { device: discovered, discovered: true,
        connectMtu: discovered.id === peripheralId && discovered.mtu === link.connectMtu ? link.connectMtu : undefined });
    },
    ...(manager.servicesForDevice ? { async hasService(peripheralId: string, serviceUuid: string, context: JsHostContext) {
      check(context);
      const link = connected.get(peripheralId);
      const generation = connectionGenerations.get(peripheralId);
      if (!link || generation === undefined) throw new Error('Peripheral has no local connection');
      const services = await manager.servicesForDevice!(peripheralId);
      check(context);
      if (connected.get(peripheralId) !== link || connectionGenerations.get(peripheralId) !== generation) {
        throw new Error('Peripheral connection changed during service inspection');
      }
      const canonicalUuid = (uuid: string) => {
        const value = uuid.toLowerCase();
        return /^[0-9a-f]{4}$/.test(value) ? `0000${value}-0000-1000-8000-00805f9b34fb`
          : /^[0-9a-f]{8}$/.test(value) ? `${value}-0000-1000-8000-00805f9b34fb` : value;
      };
      return services.some(service => canonicalUuid(service.uuid) === canonicalUuid(serviceUuid));
    } } : {}),
    ...(manager.characteristicsForDevice && manager.servicesForDevice ? {
      async hasDiagnosticPair(id: string, service: string, request: string, response: string, context: JsHostContext, mode?: 'notification') {
        check(context);
        const generation = connectionGenerations.get(id);
        if (generation === undefined || !connected.has(id)) throw new Error('Peripheral disconnected');
        const services = await manager.servicesForDevice!(id);
        check(context);
        const chars = services.some(item => item.uuid.toLowerCase() === service.toLowerCase())
          ? await manager.characteristicsForDevice!(id, service) : [];
        check(context);
        if (connectionGenerations.get(id) !== generation || !connected.has(id)) throw new Error('Peripheral disconnected');
        return chars.some(c => c.uuid.toLowerCase() === request.toLowerCase() && c.isWritableWithResponse) &&
          chars.some(c => c.uuid.toLowerCase() === response.toLowerCase() &&
            (mode === 'notification' ? c.isNotifiable : c.isIndicatable));
      },
    } : {}),
    async disconnect(peripheralId) {
      if (!connected.has(peripheralId) && !uncertainConnections.has(peripheralId)) return;
      const generation = connectionGenerations.get(peripheralId);
      try { await manager.cancelDeviceConnection(peripheralId); }
      catch (error) {
        // PLX may already have removed a link lost during identity reads.
        const code = (error as { errorCode?: number } | null)?.errorCode;
        if ((code !== 201 && code !== 205) || !manager.isDeviceConnected || await manager.isDeviceConnected(peripheralId)) throw error;
      }
      // PLX can acknowledge cancellation before the native connection state changes.
      if (manager.isDeviceConnected) {
        for (let retry = 0; await manager.isDeviceConnected(peripheralId); retry++) {
          if (connectionGenerations.get(peripheralId) !== generation) return;
          if (retry === 10) {
            throw Object.assign(new Error('Bluetooth connection is still active'), { code: 'connection_failed' });
          }
          await new Promise<void>(resolve => setTimeout(resolve, 100));
        }
      }
      if (connectionGenerations.get(peripheralId) !== generation) return;
      verifyNativeLoss.add(peripheralId);
      connected.delete(peripheralId);
      connectionGenerations.delete(peripheralId);
      uncertainConnections.delete(peripheralId);
    },
    async getMtu(peripheralId, context) {
      check(context);
      const link = connected.get(peripheralId);
      if (!link) throw new Error('Peripheral has no local connection');
      // Only the first observation on this physical connection can consume
      // the negotiation, and discovery must agree. Never consult scan results.
      const negotiated = link.connectMtu;
      link.connectMtu = undefined;
      if (link.discovered && negotiated !== undefined) return negotiated;
      const generation = connectionGenerations.get(peripheralId);
      for (let attempt = 0; attempt < policy.mtuObservationAttempts; attempt++) {
        // Android's devices() returns scan-cache entries, whose MTU can be null.
        // The connected operation returns the negotiated capacity on both OSes.
        const fresh = await oneShot(context, transactionId =>
          manager.requestMTUForDevice(peripheralId, policy.MAX_MTU, transactionId));
        check(context);
        if (connectionGenerations.get(peripheralId) !== generation) throw Object.assign(
          new Error('Peripheral connection changed during MTU observation'), { code: 'identity_mismatch' });
        if (!fresh || fresh.id !== peripheralId) throw Object.assign(
          new Error('MTU observation returned a foreign peripheral'), { code: 'identity_mismatch' });
        if (!Number.isInteger(fresh.mtu) || fresh.mtu < policy.DEFAULT_MTU) throw Object.assign(
          new Error('MTU observation returned an invalid value'), { code: 'invalid_mtu' });
        connected.set(peripheralId, { device: fresh });
        if (fresh.mtu > policy.DEFAULT_MTU || attempt + 1 === policy.mtuObservationAttempts) return fresh.mtu;
        await new Promise<void>((resolve, reject) => {
          const done = () => { context.signal.removeEventListener('abort', abort); resolve(); };
          const timer = setTimeout(done, policy.mtuObservationDelayMs);
          const abort = () => {
            clearTimeout(timer); context.signal.removeEventListener('abort', abort);
            try { check(context); } catch (error) { reject(error); }
          };
          context.signal.addEventListener('abort', abort, { once: true });
          if (context.signal.aborted) abort();
        });
      }
      throw Object.assign(new Error('MTU observation policy rejected the request'), { code: 'invalid_mtu' });
    },
    async observeDisconnect(peripheralId, onDisconnect, context) {
      check(context);
      const generation = connectionGenerations.get(peripheralId);
      if (generation === undefined) throw new Error('Peripheral has no local connection');
      let active = true;
      let removed = false;
      const notify = (id: string, retired: bigint, reason?: string) => {
        if (active && id === peripheralId && retired === generation) onDisconnect(reason);
      };
      const subscription = manager.onDeviceDisconnected(peripheralId, error => {
        if (!active || connectionGenerations.get(peripheralId) !== generation) return;
        const lost = () => { if (active) retireLink(peripheralId, generation, error?.message); };
        if (!verifyNativeLoss.has(peripheralId) || !manager.isDeviceConnected) {
          lost();
          return;
        }
        // Read the current OS link. retireLink checks ownership again after the
        // asynchronous answer. An unavailable radio cannot attest a live link.
        void Promise.resolve().then(() => manager.isDeviceConnected!(peripheralId)).then(
          live => { if (!live) lost(); }, lost);
      });
      linkLossObservers.add(notify);
      return { async remove() {
        if (removed) return;
        active = false;
        linkLossObservers.delete(notify);
        await subscription.remove();
        removed = true;
      } };
    },
    async read(address, context) {
      let result: Characteristic;
      const generation = address.peripheralId ? connectionGenerations.get(address.peripheralId) : undefined;
      try {
        result = await oneShot(context, transactionId => manager.readCharacteristicForDevice(
          id(address.peripheralId), address.serviceUuid, address.characteristicUuid, transactionId));
      } catch (error) {
        await confirmGattLoss(address.peripheralId, generation, error);
        throw gattError(error, address);
      }
      if (result.value == null) throw new Error('BLE read returned no value');
      return Uint8Array.from(Buffer.from(result.value, 'base64'));
    },
    async write(address, value, withResponse, context) {
      const method = withResponse ? manager.writeCharacteristicWithResponseForDevice : manager.writeCharacteristicWithoutResponseForDevice;
      const generation = address.peripheralId ? connectionGenerations.get(address.peripheralId) : undefined;
      try {
        await oneShot(context, transactionId => method.call(manager, id(address.peripheralId),
          address.serviceUuid, address.characteristicUuid, Buffer.from(value).toString('base64'), transactionId));
      } catch (error) {
        await confirmGattLoss(address.peripheralId, generation, error);
        throw gattError(error, address, true);
      }
    },
    async subscribe(address, onValue, context, onError) {
      check(context);
      let active = true;
      let removed = false;
      const generation = address.peripheralId ? connectionGenerations.get(address.peripheralId) : undefined;
      const transactionId = `bota:monitor:${context.generation}:${context.requestId}:${++transaction}`;
      try {
        manager.monitorCharacteristicForDevice(id(address.peripheralId),
          address.serviceUuid, address.characteristicUuid, (error, result) => {
            if (!active || context.signal.aborted) return;
            if (error) {
              const report = () => { if (active && !context.signal.aborted) onError?.(gattError(error, address)); };
              const checking = confirmGattLoss(address.peripheralId, generation, error);
              if (checking) void checking.then(report, report); else report();
              return;
            }
            if (result?.value == null) return;
            onValue(Uint8Array.from(Buffer.from(result.value, 'base64')));
          }, transactionId, address.subscriptionType);
      } catch (error) { throw gattError(error, address); }
      let removal: Promise<void> | undefined;
      const remove = () => {
        if (removed) return Promise.resolve();
        active = false;
        context.signal.removeEventListener('abort', abort);
        // The library's monitor remove() hides its native cancellation promise.
        // Public cancellation acknowledges OS teardown and settles that monitor.
        removal ??= Promise.resolve().then(() => manager.cancelTransaction(transactionId)).then(
          () => { removed = true; }, error => { removal = undefined; throw cleanupFailure(error); });
        return removal;
      };
      const abort = () => { void remove().catch(error => { try { onError?.(error); } catch {} }); };
      context.signal.addEventListener('abort', abort, { once: true });
      if (context.signal.aborted) await remove();
      return { remove };
    },
  };
}
