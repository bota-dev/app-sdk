import assert from 'node:assert/strict';
import test from 'node:test';
import { loadSource } from './loadSource.mjs';

const { createGeneratedJsCore } = loadSource('core.ts');
const core = createGeneratedJsCore();
const example = [1, 7, 3, 4, 1, 2, 2, 0, 42, 0, 0, 0];
const decode = bytes => core.codec('localWifiTransfer', { op: 'RadioStatus', bytes });

test('RADIO_STATUS example, single byte firmware changes and corrupt frames', () => {
  assert.equal(core.codec('protocolMetadata', {}).CHAR_LOCAL_WIFI_RADIO_STATUS,
    'B07A000B-0006-1000-8000-00805F9B34FB');
  assert.deepEqual(decode(example), { supported: 7, available: 3, transfer: 4, constraint: 1, sta: 2, route: 2, sequence: 42 });
  for (const [offset, value] of [[0, 2], [1, 64], [2, 8], [3, 7], [4, 6], [5, 3], [6, 3], [7, 4], [8, 0]]) {
    const frame = [...example];
    frame[offset] = value;
    assert.throws(() => decode(frame), 'invalid byte ' + offset);
  }
  assert.throws(() => decode(example.slice(1)));
  assert.throws(() => decode([...example, 0]));
});

test('transfer extension UUIDs are exported from the shared protocol manifest', () => {
  const metadata = core.codec('protocolMetadata', {});
  for (const [name, code] of [['BATCH', '0008'], ['PREFIX', '0009'], ['RETURN', '000A']]) {
    assert.equal(metadata['CHAR_LOCAL_WIFI_' + name], 'B07A000B-' + code + '-1000-8000-00805F9B34FB');
  }
});
