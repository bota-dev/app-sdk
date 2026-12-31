import assert from 'node:assert/strict';
import { createDecipheriv } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = path => readFileSync(new URL('../' + path, import.meta.url), 'utf8');
const profile = JSON.parse(read('protocol/manifest/local-mode-v1-interop.json'));
const frame = JSON.parse(read('protocol/manifest/local-mode-v1.json'));
const core = 'core/device-sdk-core/src/protocol/local_mode/';
const hex = s => Buffer.from(s, 'hex');

test('Local discovery has distinct UUIDs above Online AUTH 0001 through 0008', () => {
  assert.equal(profile.protocolVersion, frame.protocolVersion);
  assert.equal(frame.commandAssignments, 'host-supplied');
  const { service, discovery, control } = profile.gatt;
  const uuid = suffix => 'B07A0005-' + suffix + '-1000-8000-00805F9B34FB';
  assert.equal(service, uuid('0000'));
  assert.deepEqual(discovery, { uuid: uuid('0009'), access: ['read'] });
  assert.deepEqual(control, { uuid: uuid('000A'), access: ['writeWithResponse', 'indicate'] });
  const online = read('protocol/manifest/device-protocol.yaml').toUpperCase();
  for (const characteristic of [discovery, control]) {
    assert.ok(!online.includes(characteristic.uuid));
  }
  const smoke = read('platforms/apple/Tests/BotaAppSDKTests/LocalBLELinkTests.swift');
  for (const id of [service, discovery.uuid, control.uuid]) assert.ok(smoke.includes(id));
  const swift = read('platforms/apple/Sources/BotaAppSDK/Bluetooth/LocalBLELink.swift');
  for (const id of [discovery.uuid, control.uuid]) assert.ok(swift.includes(id));
  const ids = read('platforms/apple/Sources/BotaAppSDK/Bluetooth/ProtocolIdentifiers.swift');
  assert.ok(ids.includes('SERVICE_BOTA_AUTH = "' + service + '"'));
});

test('Local command numbers match the existing Rust peer and Apple worker in host order', () => {
  const rust = read(core + 'workflow/tests.rs').match(/const COMMANDS: Commands = Commands \{([^}]+)\}/)[1];
  const commands = Object.fromEntries([...rust.matchAll(/(\w+): (0x[\da-f]+|\d+),/gi)]
    .map(([, field, number]) => [field, Number(number)]));
  assert.deepEqual(profile.commands, commands);
  const swift = read('tests/conformance/native/local/Board.swift');
  const ids = JSON.parse(swift.match(/commands: (\[[0-9, ]+\])/)[1]);
  assert.deepEqual(Object.values(profile.commands), ids);
  const host = read('platforms/apple/Sources/BotaAppSDK/Core/LocalHost.swift');
  assert.deepEqual(JSON.parse(host.match(/rc1Commands: \[UInt8\] = (\[[0-9, ]+\])/)[1]), ids);
  const all = [...ids, ...Object.values(profile.reservations), ...profile.unavailable];
  assert.equal(new Set(all).size, all.length);
  assert.ok(all.every(n => n >= 2 && n <= 255));
  assert.equal(profile.statuses.ok, frame.successStatus);
  assert.equal(profile.statuses.wait, frame.bindPollPendingStatus);
  assert.equal(new Set(Object.values(profile.statuses)).size, Object.keys(profile.statuses).length);
});

test('Discovery, certificate limits and the largest response at ATT MTU 23', () => {
  const { examples: e, certificate: c } = profile;
  assert.equal(profile.flags.bindAuth | profile.flags.catalog, 3);
  assert.deepEqual(Object.values(profile.flags), [1, 2, 4, 8, 16]);
  assert.deepEqual([...hex(e.clean)], [1, 0, 0, 0, 3, 0]);
  assert.deepEqual([...hex(e.local)], [1, 2, 2, 0, 3, 0]);
  assert.deepEqual([...hex(e.inconsistent)], [1, 0, 3, 4, 3, 0]);
  assert.deepEqual([...hex(e.pollWait)], [profile.commands.bind_poll, profile.statuses.wait]);
  const src = read(core + 'identity.rs');
  for (const [pattern, n] of [[/chain\.len\(\) > (\d+)/, c.maxCount],
    [/c\.len\(\) > (\d+)/, c.maxDerBytes], [/sum::<usize>\(\) \+ 1 > (\d+)/, c.maxChainBytes]]) {
    assert.equal(Number(src.match(pattern)[1]), n);
  }
  assert.equal(c.maxReplyBytes, c.maxChainBytes + 2);
  assert.equal(Math.ceil(c.maxReplyBytes / (23 - 3 - 4)), 513);
});

test('AUTH_FINISH success authenticates 18 bytes, failure carries only the echoed command and status', () => {
  const e = profile.examples;
  const finish = profile.commands.auth_finish;
  const wire = hex(e.finishSuccess);
  const header = wire.subarray(0, frame.headerBytes);
  assert.equal(wire.length, 48);
  assert.deepEqual([...header.subarray(0, 2)], [frame.protocolVersion, finish]);
  assert.equal(header.readBigUInt64LE(2), 0n);
  assert.equal(header.readUInt32LE(10), 18);
  const decrypt = bytes => {
    const decipher = createDecipheriv('chacha20-poly1305', hex(e.testD2C), Buffer.alloc(12),
      { authTagLength: frame.tagBytes });
    decipher.setAAD(Buffer.concat([hex(e.testTranscriptHash), header]), { plaintextLength: 18 });
    decipher.setAuthTag(bytes.subarray(-frame.tagBytes));
    return Buffer.concat([decipher.update(bytes.subarray(frame.headerBytes, -frame.tagBytes)), decipher.final()]);
  };
  assert.deepEqual(decrypt(wire), Buffer.concat([Buffer.from([0, 2]), hex(e.testBindingId)]));
  const corrupt = Buffer.from(wire);
  corrupt[corrupt.length - 1] ^= 1;
  assert.throws(() => decrypt(corrupt));
  assert.deepEqual([...hex(e.finishFailure)], [finish, profile.statuses.auth]);
});
