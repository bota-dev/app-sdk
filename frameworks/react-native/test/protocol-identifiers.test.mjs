import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

const packageRoot = fileURLToPath(new URL('..', import.meta.url));
const base = '-0000-1000-8000-00805f9b34fb';
const generated = readFileSync(join(packageRoot, '../../core/device-sdk-core/src/generated/protocol.rs'), 'utf8');
// Every GATT UUID generated from protocol/manifest/device-protocol.yaml, in each spelling a host could use.
const uuids = [...generated.matchAll(/^pub const (?:SERVICE|CHAR)_\w+: &str = "([0-9A-F-]+)";$/gm)]
  .map(([, uuid]) => uuid.toLowerCase());
const spellings = new Set(uuids.flatMap(uuid => uuid.length === 4
  ? [uuid, `0000${uuid}`, `0000${uuid}${base}`]
  : uuid.endsWith(base) ? [uuid, uuid.slice(0, 8)] : [uuid]));
const sources = directory => readdirSync(directory, { withFileTypes: true }).flatMap(entry =>
  entry.isDirectory()
    ? ['__tests__', 'generated'].includes(entry.name) ? [] : sources(join(directory, entry.name))
    : /\.tsx?$/.test(entry.name) ? [join(directory, entry.name)] : []);

test('React Native source takes GATT UUIDs from generated protocol metadata, not literals', () => {
  assert.ok(uuids.includes('180a') && uuids.includes('b07a0004-0002-1000-8000-00805f9b34fb'));
  const copies = [];
  for (const path of sources(join(packageRoot, 'src'))) {
    const file = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
    const visit = node => {
      if ((ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node)) &&
          [...spellings].some(uuid => node.text.toLowerCase() === uuid || uuid.length === 36 && node.text.toLowerCase().includes(uuid))) {
        const { line } = file.getLineAndCharacterOfPosition(node.getStart(file));
        copies.push(`${relative(packageRoot, path).replaceAll('\\', '/')}:${line + 1} ${node.getText(file)}`);
      }
      ts.forEachChild(node, visit);
    };
    visit(file);
  }
  assert.deepEqual(copies, [], "Read the UUID from core.codec('protocolMetadata', {}) instead of copying it.");
});
