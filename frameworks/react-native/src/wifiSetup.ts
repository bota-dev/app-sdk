import type { BotaReactNativeJsRuntime } from './runtime';
import type {
  ConnectedDevice, DeviceWiFiScanResult, SavedWiFiResult, SavedWiFiTarget, WiFiConfigResult, WiFiStatusInfo,
} from './models/Device';
import type { CountryConfigurationDelivery, CountryConfigurationResult } from './countryConfiguration';
import { createCountrySession, fail, record, type CountrySyncRequest } from './countrySession';

type Action = 'set' | 'disconnect' | 'list_saved' | 'forget';
export interface WiFiSetupOptions {
  devices: BotaReactNativeJsRuntime['client']['devices'];
  device: ConnectedDevice;
  deviceId: string;
  bindingGeneration: number;
  /** False as soon as the captured account, project or binding is retired. */
  isCurrent(): boolean;
  /** Authenticated app backend. Return parsed JSON including HTTP errors. Throw on transport failure. */
  post(path: string, body: object, signal: AbortSignal): Promise<unknown>;
  onApplied?(receipt: CountryConfigurationResult): void;
}

// Keep the declaration independent of the native package index. The standalone
// runtime ships these models directly and omits that entry point.
export type WiFiSetupSession = {
  onBound: (response: unknown) => Promise<CountryConfigurationResult>;
  onReconnect: () => Promise<CountryConfigurationResult>;
  handleHeartbeat: (response: unknown) => Promise<CountryConfigurationResult | undefined>;
  scan: () => Promise<DeviceWiFiScanResult>;
  connect: (ssid: string, password: string) => Promise<WiFiConfigResult>;
  connectSaved: (ssid: string) => Promise<WiFiConfigResult>;
  disconnect: () => Promise<WiFiConfigResult>;
  listSaved: () => Promise<SavedWiFiResult>;
  forget: (target: SavedWiFiTarget) => Promise<SavedWiFiResult>;
  status: () => Promise<WiFiStatusInfo>;
  close: () => void;
};

const active = new WeakSet<ConnectedDevice>();
const owners = new WeakMap<ConnectedDevice, () => void>();
const consumed = new WeakMap<WiFiSetupOptions['devices'], Map<string, number>>();

// Match the native engine's bounded, one-minute replay window, including after
// a lost receipt or a replacement setup session. Never retain grant material.
function consume(devices: WiFiSetupOptions['devices'], requestId: string) {
  if (!/^[1-9][0-9]{0,19}$/.test(requestId) ||
      (requestId.length === 20 && requestId > '18446744073709551615')) fail('invalid_grant');
  const ids = consumed.get(devices) ?? new Map<string, number>();
  const now = Date.now();
  for (const [id, expiry] of ids) if (now >= expiry) ids.delete(id);
  if (ids.has(requestId) || ids.size >= 128) fail('invalid_grant');
  ids.set(requestId, now + 60_000);
  consumed.set(devices, ids);
}

function field(value: unknown) {
  if (typeof value !== 'string' || !value) fail('invalid_response');
  return value;
}

/** One verified BLE connection. Retire it on logout, binding change or disconnect. */
export function createWiFiSetupSession(options: WiFiSetupOptions): WiFiSetupSession {
  const { devices, device, deviceId, bindingGeneration, isCurrent, post, onApplied } = options;
  const { id, firmwareVersion, serialNumber } = device;
  if (!/^dev_[A-Za-z0-9]+$/.test(deviceId) || !Number.isSafeInteger(bindingGeneration) ||
      bindingGeneration < 1 || !serialNumber || !id) fail('invalid_binding');
  const country = createCountrySession(device, bindingGeneration);
  let pending: CountrySyncRequest['state'];
  let closed = false;
  let http: AbortController | undefined;

  function close() {
    closed = true;
    pending = undefined;
    http?.abort();
    if (owners.get(device) === close) owners.delete(device);
  }
  function stale(): never {
    close();
    fail('stale_binding');
  }
  function check() {
    if (closed || !isCurrent() || !devices.getConnectedDevices().includes(device) || device.id !== id ||
        device.serialNumber !== serialNumber || device.firmwareVersion !== firmwareVersion) stale();
  }
  async function ready() {
    check();
    if (!device.capabilities?.wifiUpload) fail('unsupported_capability');
    if (!await devices.isProvisioned(device)) stale();
    check();
    const status = await devices.getStatus(device);
    check();
    if (status.flags.syncActive || ['ota', 'syncing', 'uploading'].includes(status.state)) fail('device_busy');
  }
  async function run<T>(work: () => Promise<T>, needsReady = true): Promise<T> {
    check();
    if (active.has(device)) fail('operation_in_progress');
    active.add(device);
    try {
      if (needsReady) await ready();
      check();
      const result = await work();
      check();
      return result;
    } finally { active.delete(device); }
  }
  async function request(route: string, body: object) {
    check();
    const controller = new AbortController();
    http = controller;
    const { signal } = controller;
    const timer = setTimeout(() => controller.abort(), 20_000);
    let value: unknown;
    try {
      value = await Promise.race([
        new Promise<never>((_, reject) => signal.addEventListener('abort', () => reject(), { once: true })),
        post('/api/devices/' + deviceId + '/' + route, body, signal),
      ]);
    } catch {
      check();
      fail('backend_unavailable');
    } finally {
      clearTimeout(timer);
      http = undefined;
    }
    check();
    return validate(value);
  }
  function validate(value: unknown) {
    const reply = record(value);
    if (reply.country_sync_result === 'stale_binding' ||
        ('device_id' in reply && reply.device_id !== deviceId) ||
        ('binding_generation' in reply && reply.binding_generation !== bindingGeneration)) stale();
    if (reply.error != null) {
      const code = record(reply.error).code;
      if (code === 'country_unavailable' || code === 'outcome_unknown') fail('country_configuration_unavailable');
      stale();
    }
    return reply;
  }

  async function sync(force: boolean) {
    if (!firmwareVersion) fail('country_configuration_unavailable');
    const reply = await request('country-sync', { binding_generation: bindingGeneration,
      firmware_version: firmwareVersion, force, ...(pending && { state: pending }) });
    if (reply.country_sync_result === 'unavailable') fail('country_configuration_unavailable');
    if (reply.country_sync_result !== 'accepted') fail('invalid_response');
    pending = undefined;
    return reply;
  }
  // A lost HTTP report cannot undo an acknowledged device write. Carry the observation
  // to the next sync, but stop on explicit revocation or a newer project revision.
  async function report() {
    if (!pending) return;
    const state = pending;
    let response;
    try { response = await sync(false); }
    catch (error) {
      const code = (error as { code?: string })?.code;
      if (code === 'backend_unavailable' || code === 'country_configuration_unavailable') return;
      throw error;
    }
    if (response.country_config != null) {
      const c = record(response.country_config);
      if (c.binding_generation !== bindingGeneration || c.expected_firmware_version !== firmwareVersion ||
          (state.status === 'applied' && (c.country_alpha2 !== state.country_alpha2 ||
          c.country_revision !== state.country_revision))) fail('country_configuration_mismatch');
    }
  }
  async function write(delivery: CountryConfigurationDelivery) {
    await ready();
    check();
    const receipt = await devices.applyCountryConfiguration(device, delivery);
    check();
    return receipt;
  }
  async function prepare(initial?: unknown) {
    let receipt;
    try { receipt = await country.prepare(() => sync(true), write, initial); }
    catch (error) {
      check();
      const state = country.request().state;
      if (state?.status === 'failed' && (error as { code?: string })?.code === 'protocol_rejected') {
        pending = state;
        await report();
      }
      throw error;
    }
    pending = country.request().state;
    await report();
    check();
    onApplied?.({ ...receipt });
    return receipt;
  }
  async function grant<A extends Action>(action: A) {
    check();
    const version = await devices.readWiFiProvisioningVersion(id);
    check();
    if (version !== 2 && version !== 3) fail('unsupported_capability');
    const nonce = await devices.readAuthNonce(device);
    check();
    if (!nonce || !/^[a-f0-9]{32}$/.test(nonce) || /^0+$/.test(nonce)) fail('invalid_nonce');
    const g = await request('wifi-config/grant', { action, auth_nonce: nonce,
      binding_generation: bindingGeneration, protocol_version: version });
    const format = g.format;
    if ((format !== 'bota-wifi-config-v2' && format !== 'bota-wifi-config-v3') ||
        format !== 'bota-wifi-config-v' + version || g.serial_number !== serialNumber ||
        g.binding_generation !== bindingGeneration || g.action !== action || g.auth_nonce !== nonce) fail('invalid_grant');
    const expiresAt = new Date(field(g.expires_at));
    await ready();
    if (!(expiresAt.getTime() > Date.now())) fail('grant_expired');
    const requestId = field(g.request_id);
    const keyBase64 = field(g.key_base64);
    const grantBlob = field(g.envelope_base64);
    check();
    consume(devices, requestId);
    return { action, authNonce: nonce, bindingGeneration, serialNumber, expiresAt,
      format: format as typeof format, keyBase64, grantBlob, requestId };
  }
  function join(ssid: string, password: string, saved: boolean) {
    return run(async () => {
      if (typeof ssid !== 'string' || !ssid || typeof password !== 'string') fail('invalid_input');
      await prepare();
      await ready();
      const authorization = await grant('set');
      check();
      return saved ? devices.connectSavedWiFi(id, ssid, authorization)
        : devices.configureSecureWiFi(id, { ssid, password }, authorization);
    });
  }
  check();
  owners.get(device)?.();
  owners.set(device, close);
  return {
    onBound: (response: unknown) => run(async () => {
      const r = validate(response);
      if (r.state !== 'paired' || r.device_id !== deviceId || r.binding_generation !== bindingGeneration) stale();
      return prepare(r.country_config);
    }),
    onReconnect: () => run(() => prepare()),
    handleHeartbeat: (response: unknown) => run(async () => {
      const r = validate(response);
      if (r.country_sync_result == null && r.country_config == null) return;
      if (r.country_sync_result !== 'accepted') fail('country_configuration_unavailable');
      if (r.country_config != null) return prepare(r.country_config);
      await report();
    }),
    scan: () => run(async () => {
      try { await prepare(); }
      catch (error) {
        const code = (error as { code?: string })?.code;
        if (!code || !['backend_unavailable', 'country_configuration_unavailable', 'country_configuration_unsupported',
          'timeout', 'protocol_rejected'].includes(code)) throw error;
      }
      await ready();
      check();
      return devices.scanWiFiNetworks(device);
    }),
    connect: (ssid: string, password: string) => join(ssid, password, false),
    connectSaved: (ssid: string) => join(ssid, '', true),
    disconnect: () => run(async () => {
      const authorization = await grant('disconnect');
      check();
      return devices.configureSecureWiFi(id, { ssid: '', password: '' }, authorization);
    }),
    listSaved: () => run(async () => {
      if (!(await devices.readSavedWiFiCapabilities(id)).list) fail('unsupported_capability');
      const authorization = await grant('list_saved');
      check();
      return devices.listSavedWiFi(id, authorization);
    }),
    forget: (target: SavedWiFiTarget) => run(async () => {
      const snapshot = { ...target };
      const capabilities = await devices.readSavedWiFiCapabilities(id);
      if (!capabilities.list || !capabilities.forget) fail('unsupported_capability');
      const authorization = await grant('forget');
      check();
      return devices.forgetWiFi(id, snapshot, authorization);
    }),
    status: () => run(() => devices.getWiFiStatus(id), false),
    close,
  };
}
