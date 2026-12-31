import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { createECDH, createHash, generateKeyPairSync, sign, X509Certificate } from 'node:crypto';
import { mkdtempSync, rmSync, writeFileSync } from 'node:fs';
import { stripTypeScriptTypes } from 'node:module';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { fileURLToPath, pathToFileURL } from 'node:url';

// Use immutable issuer revisions, independently of the checkout's working tree.
// Run with Node 22.13+ and a local copy of bota-dev/manufacturing.
if (process.argv.length !== 3) throw new Error('Usage: node tools/test-factory-cert.mjs /path/to/manufacturing');
const repo = resolve(process.argv[2]);
const sdk = fileURLToPath(new URL('..', import.meta.url));
const temp = mkdtempSync(join(tmpdir(), 'sdk-factory-cert-'));

async function loadIssuer(commit) {
  for (const name of ['der', 'factory-identity']) {
    const source = execFileSync('git', ['-C', repo, 'show', commit + ':amplify/functions/shared/' + name + '.ts'], { encoding: 'utf8' });
    const js = stripTypeScriptTypes(source).replace("'./der.js'", "'./" + commit + "-der.mjs'");
    writeFileSync(join(temp, commit + '-' + name + '.mjs'), js);
  }
  return import(pathToFileURL(join(temp, commit + '-factory-identity.mjs')).href);
}

try {
  const current = await loadIssuer('d93e0394af106828b94f2db9a4db9cc823de9e9a');
  const legacy = await loadIssuer('656fb419ae9eaa64e24e94ac73af438c732dbbb4');
  const { publicKey, privateKey } = generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const signer = {
    async sign(message) { return sign('sha256', message, privateKey); },
    async publicKeySpki() { return publicKey.export({ type: 'spki', format: 'der' }); },
  };
  const environment = 'sdk-test';
  const notBefore = new Date('2026-12-11T00:00:00Z');
  const root = await current.buildAuthorityCertificate(signer, environment, notBefore, Buffer.from([1]));
  const ca = new X509Certificate(root);
  assert(ca.verify(publicKey));
  writeFileSync(join(temp, 'root.der'), root);

  // Mirror the simulated peripheral's seed("factory") for proof of possession.
  const device = createECDH('prime256v1');
  device.setPrivateKey(createHash('sha256').update('workflow test only factory').digest());
  const pkD = device.getPublicKey().subarray(1);
  const purpose = '2.25.23724691111113583587961337807395349098';
  for (const [name, issuer, sku, id, eku] of [
    ['client-auth', legacy, 'PIN-C-US', 2, '1.3.6.1.5.5.7.3.2'],
    ['pin', current, 'PIN-C-US', 3, purpose],
    ['note', current, 'NOTE', 4, purpose],
  ]) {
    const leaf = await issuer.buildDeviceCertificate({
      serialNumber: 'TEST000001', sku, pkD, notBefore, environment, certificateSerial: Buffer.from([id]),
    }, signer);
    const cert = new X509Certificate(leaf);
    assert(cert.verify(ca.publicKey));
    assert.deepEqual(cert.keyUsage, [eku]);
    writeFileSync(join(temp, name + '.der'), leaf);
  }

  const test = 'manufacturing_profile_2_binds_and_rejects_legacy_or_wrong_proof_before_prompt';
  const report = execFileSync('cargo', ['test', '--locked', '-p', 'bota-device-sdk-core',
    '--features', 'local-mode', '--lib', test, '--', '--ignored'], {
    cwd: sdk, env: { ...process.env, BOTA_TEST_FACTORY_DIR: temp },
    stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8',
  });
  process.stdout.write(report);
  assert.match(report, /test result: ok\. 1 passed/);
  if (process.env.BOTA_TEST_LOCAL_APPLE === '1') {
    const apple = execFileSync(join(sdk, 'target/local-apple/smoke'), [], {
      cwd: sdk, env: { ...process.env, BOTA_TEST_FACTORY_DIR: temp },
      stdio: ['ignore', 'pipe', 'inherit'], encoding: 'utf8',
    });
    process.stdout.write(apple);
    // A stale smoke binary that ignores the fixture directory must not pass.
    assert.match(apple, /PASS: PIN-C-US issuer,/);
    assert.match(apple, /PASS: NOTE issuer,/);
  }
} finally {
  rmSync(temp, { recursive: true, force: true });
}
