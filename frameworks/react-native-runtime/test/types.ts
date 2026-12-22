import { createBotaReactNativeRuntime, createNativeLocalWifiPort, type BotaDeviceAdapter,
  type NativeLocalWifiTransport } from '@bota.dev/react-native-app-sdk-runtime';
import type { Spec as LocalWifiSpec } from '../lib/typescript/specs/NativeBotaLocalWifiTransport.js';

const adapter: BotaDeviceAdapter = {
  configure: async () => {},
  destroy: async () => {},
  getState: async () => 'ready',
};
const runtime = createBotaReactNativeRuntime({ apiVersion: 1, device: adapter });
void runtime.supports('readStatus');
void runtime.sdk.getState();

const wifi: LocalWifiSpec = {
  preflight: async () => {}, createLease: async () => 'lease',
  join: async () => null, open: async () => '{}', read: async () => null,
  closeReader: async () => {}, reopenReader: async () => {}, closeLease: async () => {},
};
const installedTransport: NativeLocalWifiTransport = wifi;
void createNativeLocalWifiPort(installedTransport, { assertOwner: async () => {} });

// The generated module can report a protected join. Hosts built against the
// earlier void-returning native transport can still install the same port.
const protectedWifi: LocalWifiSpec = { ...wifi, join: async () => 'foreground_service' };
const { reopenReader: _reopenReader, ...legacyMethods } = wifi;
const legacyWifi: NativeLocalWifiTransport = { ...legacyMethods, join: async () => {} };
void createNativeLocalWifiPort(protectedWifi, { assertOwner: async () => {} });
void createNativeLocalWifiPort(legacyWifi, { assertOwner: async () => {} });
