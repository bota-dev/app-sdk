import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import { readdirSync, readFileSync } from 'node:fs';
import { join, resolve } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';

const root = resolve(fileURLToPath(new URL('../..', import.meta.url)));
const packageRoot = join(root, 'frameworks/react-native');
const index = readFileSync(join(packageRoot, 'THIRD_PARTY_NOTICES.md'), 'utf8');
const rows = [...index.matchAll(/^\| \[([^\]]+)\]\([^)]+\) \| (\S+) \|[^|]+\| (.+) \|$/gm)]
  .map(([, name, version, texts]) => ({ name, version, texts }));
const lockedPackages = directory =>
  JSON.parse(readFileSync(join(directory, 'package-lock.json'), 'utf8')).packages;

// Crates compiled into the generated JavaScript core, without our own ones,
// which cargo prints with their local path.
function lockedCrates() {
  const result = spawnSync('cargo', ['tree', '--locked', '-p', 'bota-device-sdk-js',
    '--target', 'wasm32-unknown-unknown', '-e', 'normal', '--prefix', 'none', '--format', '{p}'],
  { cwd: root, encoding: 'utf8' });
  if (result.error) throw result.error;
  assert.equal(result.status, 0, result.stderr);
  return result.stdout.trim().split(/\r?\n/)
    .filter(line => !line.includes(root))
    .map(line => line.split(' ').slice(0, 2).join(' ').replace(' v', ' '));
}

test('notices list the locked third-party versions', () => {
  const compilers = ['binaryen', 'terser']
    .map(name => `${name} ${lockedPackages(root)[`node_modules/${name}`].version}`);
  const dependencies = Object.entries(lockedPackages(packageRoot))
    .filter(([path, entry]) => path && !entry.dev && !entry.peer && !entry.devOptional)
    .map(([path, entry]) => `${path.split('node_modules/').at(-1)} ${entry.version}`);
  const shipped = new Set([...lockedCrates(), ...compilers, ...dependencies]);
  assert.deepEqual(rows.map(({ name, version }) => `${name} ${version}`).toSorted(), [...shipped].toSorted());
});

test('notices link every packaged license text', () => {
  const linked = [...index.matchAll(/\]\(THIRD_PARTY_NOTICES\/([^)]+)\)/g)].map(([, file]) => file);
  assert.deepEqual(linked.toSorted(), readdirSync(join(packageRoot, 'THIRD_PARTY_NOTICES')).toSorted());
  for (const { name, version, texts } of rows) {
    for (const [, file] of texts.matchAll(/\(THIRD_PARTY_NOTICES\/([^)]+)\)/g)) {
      assert.ok(file.startsWith(`${name}-${version}-`), `${file} is not for ${name} ${version}`);
    }
  }
});

test('the runtime fixture keeps an exact copy of the notices', () => {
  const fixtureRoot = join(root, 'frameworks/react-native-runtime');
  const names = readdirSync(join(packageRoot, 'THIRD_PARTY_NOTICES'));
  assert.deepEqual(readdirSync(join(fixtureRoot, 'THIRD_PARTY_NOTICES')).toSorted(), names.toSorted());
  for (const file of ['THIRD_PARTY_NOTICES.md', ...names.map(name => `THIRD_PARTY_NOTICES/${name}`)]) {
    assert.deepEqual(readFileSync(join(fixtureRoot, file)), readFileSync(join(packageRoot, file)), file);
  }
});
