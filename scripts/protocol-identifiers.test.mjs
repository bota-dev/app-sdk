import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { join, relative } from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import ts from 'typescript';

// The Android, Apple and Web SDKs take GATT UUIDs from the files that
// `cargo xtask protocol generate` writes from protocol/manifest/device-protocol.yaml.
// These tests fail when SDK source copies one of those UUIDs by hand.
const root = fileURLToPath(new URL('..', import.meta.url));
const base = '-0000-1000-8000-00805f9b34fb';
const generatedRust = readFileSync(join(root, 'core/device-sdk-core/src/generated/protocol.rs'), 'utf8');
const manifest = new Map([...generatedRust.matchAll(/^pub const ((?:SERVICE|CHAR)_\w+): &str = "([0-9A-F-]+)";$/gm)]
  .map(([, name, uuid]) => [name, uuid]));
// Every spelling a host could use: 180a, 0000180a, the full UUID, and a service's 32-bit prefix.
const spellings = new Set([...manifest.values()].map(uuid => uuid.toLowerCase()).flatMap(uuid => uuid.length === 4
  ? [uuid, `0000${uuid}`, `0000${uuid}${base}`]
  : uuid.endsWith(base) ? [uuid, uuid.slice(0, 8)] : [uuid]));
const isCopy = text => {
  const value = text.toLowerCase();
  return spellings.has(value) || [...spellings].some(uuid => uuid.length === 36 && value.includes(uuid));
};

// Named exception: it keeps one existing value unchanged until its own change lands.
// Android and Apple subscribe to B07A0003-0002 (the manifest's CHAR_DEVICE_TOKEN) for
// provisioning results, while the manifest's CHAR_PROVISIONING_RESULT is B07A0003-0005.
// Correcting the value changes device behaviour and needs a physical device check.
const provisioningResult = 'provisioning-result: pending device check';

const sourceFiles = (directory, include) => readdirSync(directory, { withFileTypes: true }).flatMap(entry => {
  const path = join(directory, entry.name);
  if (entry.isDirectory()) return entry.name === 'build' || entry.name.startsWith('.') ? [] : sourceFiles(path, include);
  const file = relative(root, path).replaceAll('\\', '/');
  return include(file) ? [file] : [];
});

const located = (file, source, index, text) => {
  const line = source.slice(0, index).split('\n').length;
  return { file, line, lineText: source.split('\n')[line - 1], text };
};

// Comments, strings and character literals of Kotlin and Swift, in source order.
const lexeme = /\/\/[^\n]*|\/\*[\s\S]*?\*\/|"""[\s\S]*?"""|(#+)"[\s\S]*?"\1|"(?:\\.|[^"\\\n])*"|'(?:\\.|[^'\\\n])*'/g;
// Kotlin ${...}/$name and Swift \(...) interpolations split a string into literal parts.
const interpolation = /\$\{[^}]*\}|\$[A-Za-z_]\w*|\\\([^)]*\)/;

// Manifest UUIDs in Kotlin or Swift string literals and hexadecimal integers (0x180a).
function nativeCopies(file) {
  const source = readFileSync(join(root, file), 'utf8');
  const copies = [];
  const code = (from, to) => {
    for (const match of source.slice(from, to).matchAll(/\b0x([0-9a-f]+)\b/gi)) {
      if (spellings.has(match[1].toLowerCase())) copies.push(located(file, source, from + match.index, match[0]));
    }
  };
  let end = 0;
  for (const match of source.matchAll(lexeme)) {
    code(end, match.index);
    end = match.index + match[0].length;
    const text = match[0];
    if (text.startsWith('//') || text.startsWith('/*') || text.startsWith("'")) continue;
    const body = text.replace(/^#*"(?:"")?/, '').replace(/(?:"")?"#*$/, '');
    if (body.split(interpolation).some(isCopy)) copies.push(located(file, source, match.index, text));
  }
  code(end, source.length);
  return copies;
}

// Manifest UUIDs in TypeScript string and template literals, as the React Native guard checks.
function typescriptCopies(file) {
  const source = readFileSync(join(root, file), 'utf8');
  const parsed = ts.createSourceFile(file, source, ts.ScriptTarget.Latest, true);
  const copies = [];
  const visit = node => {
    if ((ts.isStringLiteralLike(node) || ts.isTemplateLiteralToken(node)) && isCopy(node.text)) {
      copies.push(located(file, source, node.getStart(parsed), node.getText(parsed)));
    }
    ts.forEachChild(node, visit);
  };
  visit(parsed);
  return copies;
}

// Fails on every copy except each exception's single, still-present literal.
function assertNoCopies(copies, exceptions, message) {
  const excepted = exception => copy => copy.file === exception.file
    && copy.text === exception.literal && copy.lineText.includes(exception.declaration);
  for (const exception of exceptions) {
    assert.equal(copies.filter(excepted(exception)).length, 1,
      `${exception.name}: expected one ${exception.literal} in ${exception.file}; remove the exception when the value is corrected`);
  }
  const unexpected = copies.filter(copy => !exceptions.some(exception => excepted(exception)(copy)));
  assert.deepEqual(unexpected.map(copy => `${copy.file}:${copy.line} ${copy.text}`), [], message);
}

// The generated file holds every manifest UUID under its manifest name, and nothing else.
function assertGenerated(file, pattern) {
  const source = readFileSync(join(root, file), 'utf8');
  const generated = new Map([...source.matchAll(pattern)].map(([, name, uuid]) => [name, uuid]));
  assert.ok(manifest.has('SERVICE_DEVICE_INFO') && manifest.has('CHAR_RECORDING_LIST'));
  assert.deepEqual(generated, manifest, `${file} is stale; run \`cargo xtask protocol generate\``);
}

test('Android SDK source takes GATT UUIDs from the generated ProtocolIdentifiers', () => {
  const generated = 'platforms/android/sdk/src/main/kotlin/dev/bota/sdk/internal/bluetooth/ProtocolIdentifiers.kt';
  assertGenerated(generated, /^ {4}const val (\w+) = "([0-9A-F-]+)"$/gm);
  const files = sourceFiles(join(root, 'platforms/android'),
    file => /\/src\/main\/.+\.(?:kt|java)$/.test(file) && file !== generated);
  assert.ok(files.includes('platforms/android/sdk/src/main/kotlin/dev/bota/sdk/internal/bluetooth/BotaBluetoothUUIDs.kt'));
  assertNoCopies(files.flatMap(nativeCopies), [{
    name: provisioningResult,
    file: 'platforms/android/sdk/src/main/kotlin/dev/bota/sdk/FactoryResetManager.kt',
    declaration: 'val ProvisioningResult: UUID',
    literal: '"b07a0003-0002-1000-8000-00805f9b34fb"',
  }], 'Use ProtocolIdentifiers instead of copying the UUID.');
});

test('Apple SDK source takes GATT UUIDs from the generated ProtocolIdentifiers', () => {
  const generated = 'platforms/apple/Sources/BotaAppSDK/Bluetooth/ProtocolIdentifiers.swift';
  assertGenerated(generated, /^ {4}static let (\w+) = "([0-9A-F-]+)"$/gm);
  const files = sourceFiles(join(root, 'platforms'), file => /\/Sources\/.+\.swift$/.test(file) && file !== generated);
  assert.ok(files.includes('platforms/apple/Sources/BotaAppSDK/Bluetooth/BluetoothUUIDs.swift'));
  assertNoCopies(files.flatMap(nativeCopies), [{
    name: provisioningResult,
    file: 'platforms/apple/Sources/BotaAppSDK/Bluetooth/BluetoothUUIDs.swift',
    declaration: 'static let provisioningResult',
    literal: '"B07A0003-0002-1000-8000-00805F9B34FB"',
  }], 'Use ProtocolIdentifiers instead of copying the UUID.');
});

test('Web SDK source takes GATT UUIDs from the generated protocolIdentifiers.ts', () => {
  const generated = 'frameworks/web/src/protocolIdentifiers.ts';
  assertGenerated(generated, /^export const (\w+) = '([0-9A-F-]+)'$/gm);
  const files = sourceFiles(join(root, 'frameworks/web/src'),
    file => /\.ts$/.test(file) && !/\/(?:__tests__|generated)\//.test(file) && file !== generated);
  assert.ok(files.includes('frameworks/web/src/gatt.ts'));
  assertNoCopies(files.flatMap(typescriptCopies), [], "Import the UUID from './protocolIdentifiers.ts' instead of copying it.");
});
