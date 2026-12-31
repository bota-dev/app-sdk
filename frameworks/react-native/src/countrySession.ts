import type { ConnectedDevice } from './models/Device';
import type { CountryConfigurationDelivery, CountryConfigurationResult } from './countryConfiguration';

type Report = { status: 'applied'; country_alpha2: string; country_revision: string }
  | { status: 'failed'; attempted_revision: string; result: number };
export type CountrySyncRequest = {
  protocol_version: 1;
  binding_generation: number;
  force?: true;
  state?: Report;
};
type Write = (delivery: CountryConfigurationDelivery) => Promise<CountryConfigurationResult>;
type Send = (request: CountrySyncRequest) => Promise<unknown>;

export function fail(code: string): never {
  throw Object.assign(new Error(code), { code });
}
export function record(value: unknown): Record<string, unknown> {
  if (!value || typeof value !== 'object' || Array.isArray(value)) fail('invalid_response');
  return value as Record<string, unknown>;
}
export function acceptedCountry(value: unknown, required: boolean): unknown {
  const response = record(value);
  if (response.country_sync_result === 'stale_binding') fail('stale_binding');
  if (response.country_config != null && response.country_sync_result !== 'accepted') fail('invalid_response');
  if (required && (response.country_sync_result !== 'accepted' || response.country_config == null)) {
    fail('country_configuration_unavailable');
  }
  return response.country_config;
}

/**
 * For hosts with an existing authenticated heartbeat and device task queue.
 * Keep one instance per signed-in binding and connection. The queue owns BLE admission.
 * The standard setup session below manages these callbacks itself.
 */
export function createCountrySession(device: ConnectedDevice, bindingGeneration: number) {
  const firmware = device.firmwareVersion;
  let state: Report | undefined;
  const request = (force = false): CountrySyncRequest => ({
    protocol_version: 1, binding_generation: bindingGeneration,
    ...(!state || force ? { force: true } : {}), ...(state && { state: { ...state } }),
  });
  async function apply(config: unknown, write: Write): Promise<CountryConfigurationResult> {
    const c = record(config);
    const doc = record(c.document);
    if (!Number.isSafeInteger(bindingGeneration) || bindingGeneration < 1 ||
        c.protocol_version !== 1 || c.binding_generation !== bindingGeneration ||
        !firmware || c.expected_firmware_version !== firmware || device.firmwareVersion !== firmware ||
        typeof c.country_alpha2 !== 'string' || !/^[A-Z]{2}$/.test(c.country_alpha2) ||
        typeof c.country_revision !== 'string' || !/^[1-9][0-9]{0,19}$/.test(c.country_revision) ||
        doc.format !== 'bota-country-config-v1' || doc.encoding !== 'base64url' ||
        typeof doc.data !== 'string' || !doc.data) fail('country_configuration_mismatch');
    const { country_alpha2: alpha2, country_revision: revision } = c;
    let receipt: CountryConfigurationResult;
    // A lost result must not cause an earlier observation to be attributed to this attempt.
    state = undefined;
    try {
      receipt = await write({ protocolVersion: 1, bindingGeneration, countryAlpha2: alpha2,
        countryRevision: revision, expectedFirmwareVersion: firmware,
        document: { format: doc.format, encoding: doc.encoding, data: doc.data } });
    } catch (error) {
      const { code, protocolStatus } = (error ?? {}) as { code?: string; protocolStatus?: number };
      if (code === 'protocol_rejected' && protocolStatus && Number.isInteger(protocolStatus) &&
          protocolStatus > 0 && protocolStatus <= 65535) {
        state = { status: 'failed', attempted_revision: revision, result: protocolStatus };
      }
      throw error;
    }
    if (receipt.result !== 0 || receipt.bindingGeneration !== bindingGeneration ||
        receipt.countryAlpha2 !== alpha2 || receipt.countryRevision !== revision) fail('country_result_mismatch');
    state = { status: 'applied', country_alpha2: alpha2, country_revision: revision };
    return receipt;
  }
  return {
    request, apply,
    async prepare(send: Send, write: Write, initial?: unknown) {
      const config = initial ?? acceptedCountry(await send(request(true)), true);
      return apply(config, write);
    },
    async handleHeartbeat(response: unknown, write: Write) {
      const config = acceptedCountry(response, false);
      if (config != null) return apply(config, write);
    },
  };
}
export type CountrySession = ReturnType<typeof createCountrySession>;
