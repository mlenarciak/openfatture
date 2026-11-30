import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { test } from 'node:test';
import { fileURLToPath } from 'node:url';
import { unlistedInstallScripts } from '../check-install-scripts.js';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../..');
const workflows = readdirSync(path.join(root, '.github/workflows')).filter(name => /\.ya?ml$/.test(name)).map(name => [name, readFileSync(path.join(root, '.github/workflows', name), 'utf8')] as const);
const allowlist = JSON.parse(readFileSync(path.join(root, 'scripts/install-scripts-allowlist.json'), 'utf8'));

test('every GitHub Action is pinned to a full commit SHA (SEC-12)', () => {
  for (const [name, text] of workflows) {
    for (const [, action] of text.matchAll(/^\s*(?:-\s*)?uses:\s*(\S+)/gm)) {
      if (action.startsWith('./') || action.startsWith('docker://')) continue;
      assert.match(action, /^[\w.-]+\/[\w./-]+@[0-9a-f]{40}$/, `${name}: ${action} must be pinned to a commit SHA`);
    }
  }
});

test('CI installs without lifecycle scripts and every locked install script is allowlisted', () => {
  for (const [name, text] of workflows) {
    for (const [command] of text.matchAll(/npm (?:ci|install)\b.*$/gm)) assert.match(command, /--ignore-scripts/, `${name}: ${command}`);
  }
  assert.deepEqual(unlistedInstallScripts(JSON.parse(readFileSync(path.join(root, 'package-lock.json'), 'utf8')), allowlist), []);
  const lock = { packages: { 'node_modules/esbuild': { hasInstallScript: true, version: '1' }, 'node_modules/@scope/native': { hasInstallScript: true, version: '2' }, 'node_modules/plain': { version: '3' } } };
  assert.deepEqual(unlistedInstallScripts(lock, allowlist), ['@scope/native@2 (node_modules/@scope/native)']);
});
