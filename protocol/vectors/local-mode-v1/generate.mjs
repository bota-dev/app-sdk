// Offline interop only. All inputs are public test material. This generator
// deliberately uses Node's crypto instead of the SDK's protocol implementation.
import assert from 'node:assert/strict';
import { createCipheriv, createECDH, createHash, createHmac, hkdfSync, verify, X509Certificate } from 'node:crypto';
import { readFileSync } from 'node:fs';
import { pathToFileURL } from 'node:url';

const read = name => JSON.parse(readFileSync(new URL(name, import.meta.url)));
const profile = read('../../manifest/local-mode-v1-interop.json');
const { commands: op, statuses: status } = profile;
const hex = bytes => bytes.toString('hex');
const raw = value => Buffer.from(value, 'hex');
const cat = (...parts) => Buffer.concat(parts.map(part => Buffer.from(part)));
const sha = (...parts) => createHash('sha256').update(cat(...parts)).digest();
const seed = (label, n = 32) => sha('RC1 test only ', label).subarray(0, n);
const mac = (key, ...parts) => createHmac('sha256', key).update(cat(...parts)).digest();
const derive = (key, salt, info) => Buffer.from(hkdfSync('sha256', key, salt, info, 32));
const le = (n, width) => {
  const bytes = Buffer.alloc(8);
  bytes.writeBigUInt64LE(BigInt(n));
  return bytes.subarray(0, width);
};

function seal(key, nonce, aad, plaintext) {
  const cipher = createCipheriv('chacha20-poly1305', key, nonce, { authTagLength: 16 });
  cipher.setAAD(aad, { plaintextLength: plaintext.length });
  return cat(cipher.update(plaintext), cipher.final(), cipher.getAuthTag());
}

// MTU 23. Each ATT value has a four-byte fragment header.
function frame(direction, wire) {
  const fragments = [];
  for (let off = 0; off < wire.length; off += 16) {
    fragments.push(hex(cat(le(off, 2), le(wire.length, 2), wire.subarray(off, off + 16))));
  }
  return { direction, wire: hex(wire), fragments };
}

function ephemeral(label) {
  const pair = createECDH('prime256v1');
  pair.setPrivateKey(seed(label));
  return pair;
}

export function generate() {
  const serial = 'TEST000001';
  const sku = 'PIN-C-US';
  const sn = cat([serial.length], serial);
  const { rootDer, leafDer, proof } = read('signed-fixture.json');
  const root = new X509Certificate(raw(rootDer));
  const leaf = new X509Certificate(raw(leafDer));
  assert.ok(root.ca && root.verify(root.publicKey) && leaf.verify(root.publicKey));
  assert.deepEqual(leaf.keyUsage, ['2.25.23724691111113583587961337807395349098']);
  assert.equal(leaf.subject, ['O=Bota', 'OU=' + sku, 'CN=' + serial, 'serialNumber=' + serial].join('\n'));

  const client = ephemeral('client');
  const device = ephemeral('device');
  const reveal = cat(seed('Nc', 16), client.getPublicKey().subarray(1));
  const challenge = cat(seed('Nd', 16), device.getPublicKey().subarray(1));
  const leafHash = sha(leaf.raw);
  const transcript = cat('bota/local/bind/v1', sn, leafHash, reveal, challenge);
  const t = sha(transcript);
  assert.ok(verify('sha256', transcript, { key: leaf.publicKey, dsaEncoding: 'ieee-p1363' }, raw(proof)));
  const shared = client.computeSecret(device.getPublicKey());
  assert.deepEqual(shared, device.computeSecret(client.getPublicKey()));
  const offerKey = derive(shared, t, 'bota/local/offer/v1');
  const bindingId = seed('id', 16);
  const kBind = seed('owner');
  const send = (...parts) => frame('c2d', cat(...parts));
  const reply = (...parts) => frame('d2c', cat(...parts));
  function offer(label, id, key) {
    const nonce = seed(label, 12);
    return reply([op.bind_poll, 0], nonce, seal(offerKey, nonce, t, cat(id, key)));
  }
  const confirm = mac(kBind, 'bind-confirm', t, bindingId);
  const bind = {
    clientScalar: hex(client.getPrivateKey()), deviceScalar: hex(device.getPrivateKey()),
    clientNonce: hex(reveal.subarray(0, 16)), deviceNonce: hex(challenge.subarray(0, 16)),
    leafHash: hex(leafHash), t: hex(t), longPresses: [128, 64, 32, 16].map(mask => Boolean(t[0] & mask)),
    sharedX: hex(shared), offerKey: hex(offerKey), bindingId: hex(bindingId), kBind: hex(kBind),
    flow: ['cert', 'certReply', 'begin', 'challenge', 'reveal', 'proof', 'poll', 'wait', 'poll', 'offer', 'confirm', 'confirmed'],
  };
  const frames = {
    cert: send([op.factory_cert]),
    certReply: reply([op.factory_cert, 0, 1], le(leaf.raw.length, 2), leaf.raw),
    begin: send([op.bind_begin, 1], sha(reveal)),
    challenge: reply([op.bind_begin, 0], challenge),
    reveal: send([op.bind_reveal], reveal),
    proof: reply([op.bind_reveal, 0], raw(proof)),
    poll: send([op.bind_poll]),
    wait: reply([op.bind_poll, status.wait]),
    offer: offer('offer', bindingId, kBind),
    confirm: send([op.bind_confirm], bindingId, confirm),
    confirmed: reply([op.bind_confirm, 0]),
    cancel: send([op.bind_cancel]),
    cancelled: reply([op.bind_cancel, 0]),
  };

  function authenticate(prefix, list) {
    const flow = list ? ['cert', 'certReply'] : [];
    const nc = seed(prefix + ' client nonce', 16);
    const nd = seed(prefix + ' device nonce', 16);
    const r = sha('bota/local/auth/v1', sn, bindingId, nc, nd);
    const c2d = derive(kBind, r, 'bota/local/v1/c2d');
    const d2c = derive(kBind, r, 'bota/local/v1/d2c');
    function add(name, value) {
      flow.push(prefix + name);
      frames[prefix + name] = value;
    }
    function protectedFrame(name, direction, kind, seq, body) {
      const counter = le(seq, 8);
      const header = cat([1, kind], counter, le(body.length, 4));
      const key = direction === 'c2d' ? c2d : d2c;
      const ciphertext = seal(key, cat(le(0, 4), counter), cat(r, header), body);
      add(name, { ...frame(direction, cat(header, ciphertext)), plaintext: hex(body) });
    }
    add('Begin', send([op.auth_begin], bindingId, nc));
    add('DeviceProof', reply([op.auth_begin, 0], nd, mac(kBind, 'device', r)));
    add('Finish', send([op.auth_finish], mac(kBind, 'client', r)));
    protectedFrame('Success', 'd2c', op.auth_finish, 0, cat([0, 2], bindingId));
    protectedFrame('GetState', 'c2d', op.get_state, 0, Buffer.alloc(0));
    protectedFrame('State', 'd2c', op.get_state, 1, cat([0], raw(profile.examples.local)));
    if (list) {
      // The inner bytes are the existing marked v2 LIST, ENTRY and END packets.
      const common = kind => cat([kind, 2, 0, 0], seed('catalog sid', 8));
      const entry = cat(common(0x48), Buffer.alloc(16, 9), le(1, 4), [3, 1, 0, 0],
        le(10, 8), le(2, 4), le(100, 8), le(500, 8), Buffer.alloc(32, 7));
      const end = cat(common(0x49), le(1, 4), le(2, 4), sha(entry.subarray(12)));
      protectedFrame('List', 'c2d', op.list, 1, cat(common(0x25), le(1, 4)));
      protectedFrame('ListAck', 'd2c', op.list, 2, Buffer.of(0));
      protectedFrame('Entry', 'd2c', op.catalog_event, 3, entry);
      protectedFrame('End', 'd2c', op.catalog_event, 4, end);
    }
    return { clientNonce: hex(nc), deviceNonce: hex(nd), r: hex(r), c2d: hex(c2d), d2c: hex(d2c), flow };
  }

  const firstAuth = authenticate('first', false);
  const reconnect = authenticate('next', true);
  const corrupt = name => {
    const copy = raw(frames[name].wire);
    copy[copy.length - 1] ^= 1;
    return reply(copy);
  };
  const failures = {
    copiedCertWrongProof: { replace: 'proof', frame: corrupt('proof') },
    wrongPresses: { replace: 'offer', frame: reply([op.bind_poll, status.mismatch]) },
    zeroBindingId: {
      replace: 'offer', frame: offer('zero id', Buffer.alloc(16), kBind), after: ['cancel', 'cancelled'],
    },
    zeroKey: {
      replace: 'offer', frame: offer('zero key', bindingId, Buffer.alloc(32)), after: ['cancel', 'cancelled'],
    },
    badDeviceProof: { replace: 'nextDeviceProof', frame: corrupt('nextDeviceProof') },
    authRejected: { replace: 'nextSuccess', frame: reply([op.auth_finish, status.auth]) },
    bareFailure: { replace: 'nextSuccess', frame: reply([status.auth], Buffer.alloc(17)) },
    bareSuccess: { replace: 'nextSuccess', frame: reply([0, 2], bindingId) },
    paddedFailure: { replace: 'nextSuccess', frame: reply([op.auth_finish, status.auth], Buffer.alloc(17)) },
    plainSuccess: { replace: 'nextSuccess', frame: reply([op.auth_finish, 0, 2], bindingId) },
    badFinishTag: { replace: 'nextSuccess', frame: corrupt('nextSuccess') },
    missingFirstFragment: {
      replace: 'nextSuccess', frame: { direction: 'd2c', fragments: [frames.nextSuccess.fragments[1]] },
    },
    oldSessionState: { replace: 'nextState', frame: frames.firstState },
    replayedEntry: { replace: 'nextEnd', frame: frames.nextEntry },
  };
  return {
    revision: profile.revision, testOnly: true, serial, sku, trustedTime: 1800000000,
    clean: profile.examples.clean, occupied: profile.examples.local, catalogSid: hex(seed('catalog sid', 8)),
    bind, firstAuth, reconnect, frames, failures,
  };
}

if (process.argv[1] && import.meta.url === pathToFileURL(process.argv[1]).href) {
  console.log(JSON.stringify(generate(), null, 2));
}
