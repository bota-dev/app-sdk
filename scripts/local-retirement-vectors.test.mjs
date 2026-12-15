// The receipt signatures are frozen P-256 test inputs. Rebuild all unsigned
// bytes, check every signature against the test leaf and compare with the
// checked-in vectors. No private signing key or live issuer is needed.
import assert from 'node:assert/strict';
import {
  createCipheriv, createHash, createHmac, hkdfSync, verify, X509Certificate,
} from 'node:crypto';
import { readFileSync } from 'node:fs';
import { test } from 'node:test';

const read = path => JSON.parse(readFileSync(new URL('../protocol/' + path, import.meta.url)));
const profile = read('manifest/local-mode-v1-interop.json');
const base = read('vectors/local-mode-v1/vectors.json');
const signed = read('vectors/local-mode-v1/signed-fixture.json');
const raw = hex => Buffer.from(hex, 'hex');
const hex = bytes => bytes.toString('hex');
const cat = (...parts) => Buffer.concat(parts.map(part => Buffer.from(part)));
const sha = (...parts) => createHash('sha256').update(cat(...parts)).digest();
const fresh = label => sha('RC1 retirement test only ', label).subarray(0, 16);
const leaf = new X509Certificate(raw(signed.leafDer));
const serial = cat([base.serial.length], base.serial);
const owner = raw(base.bind.bindingId);
const key = raw(base.bind.kBind);
const { retirement_submit: submit, retirement_query: query } = profile.reservations;
const flags = profile.flags;
const identity = { key: leaf.publicKey, dsaEncoding: 'ieee-p1363' };

function commitment(binding, operation, action) {
  return sha('bota/local/retirement/v1', serial, sha(leaf.raw), binding, operation, [action]);
}

function result(c, command, action, outcome, challenge) {
  return cat('bota/local/retirement-result/v1', c, [command, action, outcome], challenge);
}

function session(name, action, sign) {
  const client = fresh(name + ' client');
  const device = fresh(name + ' device');
  const r = sha('bota/local/auth/v1', serial, owner, client, device);
  const proof = label => createHmac('sha256', key).update(cat(label, r)).digest();
  const state = cat([1, 2, 2, 0, flags.bindAuth | flags.catalog | (action ? flags.verifiedRetirement : flags.markers), 0]);
  function frame(direction, kind, seq, data) {
    const traffic = hkdfSync('sha256', key, r, 'bota/local/v1/' + direction, 32);
    const header = Buffer.alloc(14);
    header.set([1, kind]);
    header.writeBigUInt64LE(BigInt(seq), 2);
    header.writeUInt32LE(data.length, 10);
    const nonce = cat([0, 0, 0, 0], header.subarray(2, 10));
    const cipher = createCipheriv('chacha20-poly1305', traffic, nonce, { authTagLength: 16 });
    cipher.setAAD(cat(r, header), { plaintextLength: data.length });
    return hex(cat(header, cipher.update(data), cipher.final(), cipher.getAuthTag()));
  }
  const auth = {
    discovery: hex(state), clientNonce: hex(client), deviceNonce: hex(device), r: hex(r),
    begin: hex(cat([0x11], owner, client)),
    deviceProof: hex(cat([0x11, 0], device, proof('device'))),
    finish: hex(cat([0x12], proof('client'))),
    success: frame('d2c', 0x12, 0, cat([0, 2], owner)),
    getState: frame('c2d', 0x13, 0, Buffer.alloc(0)),
    state: frame('d2c', 0x13, 1, cat([0], state)),
    refresh: frame('c2d', 0x13, 1, Buffer.alloc(0)),
    refreshed: frame('d2c', 0x13, 2, cat([0], state)),
  };
  if (!action) return { auth };

  const operation = fresh(name + ' operation');
  const submitNonce = fresh(name + ' submit');
  const queryNonce = fresh(name + ' query');
  const c = commitment(owner, operation, action);
  const body = cat([action], owner, operation, submitNonce);
  function receipt(field, command, digest, challenge) {
    const input = result(digest, command, action, action, challenge);
    const signature = sign(field, input);
    return hex(cat([command, 0, action], signature));
  }
  const queryReceipt = receipt('queryReceipt', query, c, queryNonce);
  const changed = raw(queryReceipt);
  changed[3] ^= 1;
  const oldBinding = fresh(name + ' prior binding');
  const oldOperation = fresh(name + ' prior operation');
  return {
    auth, action, outcome: action === 1 ? 'protected' : 'erased',
    operation: hex(operation), submitNonce: hex(submitNonce), queryNonce: hex(queryNonce), commitment: hex(c),
    submitPlaintext: hex(body), submit: frame('c2d', submit, 2, body),
    submitReceipt: receipt('submitReceipt', submit, c, submitNonce),
    query: hex(cat([query], c, queryNonce)), queryReceipt,
    oldBinding: hex(oldBinding), oldOperation: hex(oldOperation),
    failures: {
      wrongOwner: receipt('wrongOwner', query, commitment(oldBinding, operation, action), queryNonce),
      wrongOperation: receipt('wrongOperation', query, commitment(owner, oldOperation, action), queryNonce),
      staleChallenge: receipt('staleChallenge', query, c, submitNonce),
      tampered: hex(changed),
      wrongOutcome: hex(cat([query, 0, action ^ 3], raw(queryReceipt).subarray(3))),
      noSignature: hex(cat([query, 0])),
      missing: hex(cat([query, profile.statuses.not_found])),
    },
  };
}

const fixture = read('vectors/local-mode-v1/retirement.json');
function reproduce(name, action) {
  return session(name, action, (field, input) => {
    const value = fixture[name];
    const signature = raw(value[field] ?? value.failures[field]).subarray(3);
    assert.equal(signature.length, 64);
    assert.ok(verify('sha256', input, identity, signature), name + ' ' + field);
    return signature;
  });
}

if (process.argv.includes('--emit')) {
  console.log(JSON.stringify({
    revision: profile.revision, testOnly: true, retiredKeySha256: hex(sha(key)), markerOnly: reproduce('markerOnly', 0),
    revoke: reproduce('revoke', 1), reset: reproduce('reset', 2),
  }, null, 2));
} else {
  test('RC1 retirement requires the dedicated capability and a refreshed authenticated state', () => {
    assert.equal(fixture.revision, profile.revision);
    assert.equal(fixture.retiredKeySha256, hex(sha(key)));
    assert.deepEqual([submit, query, flags.verifiedRetirement], [0x54, 0x55, 0x10]);
    assert.ok(leaf.verify(new X509Certificate(raw(signed.rootDer)).publicKey));
    assert.equal(hex(sha(leaf.raw)), base.bind.leafHash);
    assert.deepEqual(reproduce('markerOnly', 0), fixture.markerOnly);
    assert.equal(fixture.markerOnly.auth.discovery, '010202000700');
  });

  for (const [name, action] of [['revoke', 1], ['reset', 2]]) {
    test(name + ' requires an exact operation, binding, outcome and fresh challenge', () => {
      const expected = reproduce(name, action);
      assert.deepEqual(expected, fixture[name]);
      assert.equal(expected.auth.discovery, '010202001300');
      assert.notEqual(expected.submitNonce, expected.queryNonce);
      const message = result(raw(expected.commitment), query, action, action, raw(expected.queryNonce));
      for (const [fault, value] of Object.entries(expected.failures)) {
        const bytes = raw(value);
        const valid = bytes.length === 67 && bytes[2] === action &&
          verify('sha256', message, identity, bytes.subarray(3));
        assert.equal(valid, false, fault);
      }
      assert.equal(verify('sha256', message, identity, raw(expected.submitReceipt).subarray(3)), false);
    });
  }
}
