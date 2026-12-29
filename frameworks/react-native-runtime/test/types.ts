import { createBotaReactNativeRuntime, createNativeLocalWifiPort, createWiFiSetupSession,
  type WiFiSetupOptions, type BotaDeviceAdapter,
  type NativeLocalWifiTransport } from '@bota.dev/react-native-app-sdk-runtime';
import type { Spec as LocalWifiSpec } from '../lib/typescript/specs/NativeBotaLocalWifiTransport.js';

// Compile against the standalone entry, which has no native package index.
async function verifyWiFiSetup(options: WiFiSetupOptions) {
  const session = createWiFiSetupSession(options);
  const [network] = (await session.scan()).networks;
  const joined: boolean = (await session.connectSaved(network.ssid)).success;
  const saved = (await session.listSaved()).list;
  const ssid: string | undefined = (await session.status()).ssid;
  // @ts-expect-error A scan result never exposes credentials or an untyped record.
  void network.password;
  return { joined, saved, ssid };
}

const adapter: BotaDeviceAdapter = {
  configure: async () => {},
  destroy: async () => {},
  getState: async () => 'ready',
};
const runtime = createBotaReactNativeRuntime({ apiVersion: 1, device: adapter });
void runtime.supports('readStatus');
void runtime.sdk.getState();

const legacyWifi: NativeLocalWifiTransport = {
  preflight: async () => {}, createLease: async () => 'lease',
  join: async () => {}, open: async () => '{}', read: async () => null,
  closeReader: async () => {}, closeLease: async () => {},
};
const wifi: LocalWifiSpec = {
  ...legacyWifi, join: async () => null,
  post: async () => '{}', commitHandover: async () => {},
};
const installedTransport: NativeLocalWifiTransport = wifi;
void createNativeLocalWifiPort(installedTransport, { assertOwner: async () => {} });

// The generated module can report a protected join. Hosts built against the
// earlier void-returning native transport can still install the same port.
const protectedWifi: LocalWifiSpec = { ...wifi, join: async () => 'foreground_service' };
void createNativeLocalWifiPort(protectedWifi, { assertOwner: async () => {} });
void createNativeLocalWifiPort(legacyWifi, { assertOwner: async () => {} });
