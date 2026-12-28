import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

const read = path => readFileSync(new URL(`../native-io/${path}`, import.meta.url), 'utf8');

test('iOS BLE session reports existing permission without creating a Bluetooth manager', () => {
  const source = read('apple/BotaBleSession.mm');
  assert.match(source, /RCT_EXPORT_MODULE\(BotaBleSession\)/);
  const method = source.match(/RCT_EXPORT_METHOD\(hasBluetoothPermission:([^{}]+)\)\s*\{([^{}]*)\}/);
  assert.ok(method, 'hasBluetoothPermission must be available on the RN bridge');
  assert.match(method[1], /^\(RCTPromiseResolveBlock\)resolve\s+rejecter:\(RCTPromiseRejectBlock\)reject$/);
  assert.equal(method[2].trim(), 'resolve(@(CBManager.authorization == CBManagerAuthorizationAllowedAlways));');
  assert.match(read('BotaLocalWifiTransport.podspec'), /spec\.frameworks\s*=.*"CoreBluetooth"/);
});
