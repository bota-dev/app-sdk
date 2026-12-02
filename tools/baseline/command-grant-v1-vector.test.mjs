// Offline fixture check using Node crypto independently of the backend HPKE library.
// The recipient scalar is public test material. This code is not an SDK/App verifier.
import assert from 'node:assert/strict';
import {
  createDecipheriv, createECDH, createHash, createHmac, createPublicKey, verify,
} from 'node:crypto';
import {readFileSync} from 'node:fs';
import test from 'node:test';

const fixture = JSON.parse(readFileSync(new URL('../../protocol/vectors/command-grant-v1.json', import.meta.url), 'utf8'));
const envelope = Buffer.from(fixture.grant.grant_blob, 'base64');
const empty = Buffer.alloc(0);
const join = (...parts) => Buffer.concat(parts.map(part => Buffer.from(part)));
const hmac = (key, input) => createHmac('sha256', key).update(input).digest();
const kemSuite = join('KEM', [0x00, 0x10]);
const hpkeSuite = join('HPKE', [0x00, 0x10, 0x00, 0x01, 0x00, 0x03]);

function labeledExtract(suite, salt, label, input) {
  return hmac(salt, join('HPKE-v1', suite, label, input));
}

// All outputs for this fixed RFC 9180 suite fit one HKDF-SHA256 block.
function labeledExpand(suite, prk, label, info, length) {
  assert.ok(length > 0 && length <= 32);
  const labeledInfo = join([0, length], 'HPKE-v1', suite, label, info);
  return hmac(prk, join(labeledInfo, [1])).subarray(0, length);
}

function testRecipient(scalar) {
  const key = createECDH('prime256v1');
  key.setPrivateKey(Buffer.from(scalar.toString(16).padStart(64, '0'), 'hex'));
  return key;
}

function openEnvelope(bytes, recipient) {
  const enc = bytes.subarray(0, 65);
  const eaePrk = labeledExtract(kemSuite, empty, 'eae_prk', recipient.computeSecret(enc));
  const shared = labeledExpand(kemSuite, eaePrk, 'shared_secret', join(enc, recipient.getPublicKey()), 32);
  const context = join([0], labeledExtract(hpkeSuite, empty, 'psk_id_hash', empty),
    labeledExtract(hpkeSuite, empty, 'info_hash', empty));
  const secret = labeledExtract(hpkeSuite, shared, 'secret', empty);
  const key = labeledExpand(hpkeSuite, secret, 'key', context, 32);
  const nonce = labeledExpand(hpkeSuite, secret, 'base_nonce', context, 12);
  const cipher = createDecipheriv('chacha20-poly1305', key, nonce, {authTagLength: 16});
  cipher.setAuthTag(bytes.subarray(-16));
  return join(cipher.update(bytes.subarray(65, -16)), cipher.final());
}

const publicXY = Buffer.from(fixture.cloudPublicKeyHex, 'hex');
assert.equal(publicXY.length, 64);
const signingKey = {key: createPublicKey({format: 'jwk', key: {
  kty: 'EC', crv: 'P-256',
  x: publicXY.subarray(0, 32).toString('base64url'), y: publicXY.subarray(32).toString('base64url'),
}}), dsaEncoding: 'ieee-p1363'};
const recipient = testRecipient(fixture.recipientPrivateScalar);

test('both delivery paths authorize exactly the fixture command with the original JWS bytes', () => {
  assert.equal(fixture.recipientPrivateScalar, 1);
  assert.equal(recipient.getPublicKey().subarray(1).toString('hex'), fixture.devicePublicKeyHex);
  assert.equal(fixture.grant.profile, 'command-grant-v1');
  assert.equal(envelope.length, 169 + fixture.heartbeat.grant_token.length);
  assert.ok(envelope.length <= 4096);
  assert.equal(envelope[0], 0x04);
  const plain = openEnvelope(envelope, recipient);
  const signed = plain.subarray(0, -64);
  assert.equal(verify('sha256', signed, signingKey, plain.subarray(-64)), true);
  assert.deepEqual(signed.subarray(0, 8), Buffer.from('BOTACMD1'));
  assert.equal(signed.subarray(8, 24).toString('hex'), fixture.nonceHex);
  assert.deepEqual(signed.subarray(24), Buffer.from(fixture.heartbeat.grant_token, 'ascii'));

  const parts = fixture.heartbeat.grant_token.split('.');
  assert.equal(parts.length, 3);
  for (const part of parts) assert.match(part, /^[A-Za-z0-9_-]+$/);
  const [header, payload, signature] = parts;
  assert.equal(Buffer.from(signature, 'base64url').length, 64);
  assert.equal(verify('sha256', Buffer.from(header + '.' + payload), signingKey, Buffer.from(signature, 'base64url')), true);
  assert.deepEqual(JSON.parse(Buffer.from(header, 'base64url')), {
    alg: 'ES256', typ: 'bota-direct-command-v1', kid: 'grant-' + fixture.expected.env + '-1',
  });
  const claims = JSON.parse(Buffer.from(payload, 'base64url'));
  assert.deepEqual(claims, {...fixture.expected, credential_commitment: fixture.credentialCommitmentHex,
    device_key_sha256: createHash('sha256').update(recipient.getPublicKey().subarray(1)).digest('hex')});
  assert.ok(claims.iat <= fixture.verificationTime && fixture.verificationTime < claims.exp);
  assert.ok(claims.exp - claims.iat <= 3600);
  assert.equal(fixture.grant.command_id, claims.command_id);
  assert.equal(fixture.heartbeat.id, claims.command_id);
  assert.equal(fixture.heartbeat.type, claims.type);
  assert.deepEqual(fixture.heartbeat.params, claims.params);
  for (const path of [fixture.heartbeat, fixture.grant]) assert.equal(Date.parse(path.expires_at), claims.exp * 1000);
});

test('a different target or damaged envelope cannot recover the authorized command', () => {
  assert.throws(() => openEnvelope(envelope, testRecipient(2)));
  const corrupted = Buffer.from(envelope);
  corrupted[65] ^= 1;
  assert.throws(() => openEnvelope(corrupted, recipient));
});

test('the outer signature binds the nonce and the inner signature binds the action', () => {
  const plain = openEnvelope(envelope, recipient);
  const alteredBody = Buffer.from(plain.subarray(0, -64));
  alteredBody[8] ^= 1;
  assert.equal(verify('sha256', alteredBody, signingKey, plain.subarray(-64)), false);
  const [header, payload, signature] = fixture.heartbeat.grant_token.split('.');
  const changed = {...JSON.parse(Buffer.from(payload, 'base64url')), type: 'changed_action'};
  const changedInput = Buffer.from(header + '.' + Buffer.from(JSON.stringify(changed)).toString('base64url'));
  assert.equal(verify('sha256', changedInput, signingKey, Buffer.from(signature, 'base64url')), false);
});
