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
  for (const lockfile of ['package-lock.json', 'apps/fatturapa-worker/pdf/package-lock.json']) {
    assert.deepEqual(unlistedInstallScripts(JSON.parse(readFileSync(path.join(root, lockfile), 'utf8')), allowlist), []);
  }
  const lock = { packages: { 'node_modules/esbuild': { hasInstallScript: true, version: '1' }, 'node_modules/@scope/native': { hasInstallScript: true, version: '2' }, 'node_modules/plain': { version: '3' } } };
  assert.deepEqual(unlistedInstallScripts(lock, allowlist), ['@scope/native@2 (node_modules/@scope/native)']);
});

test('the OpenAPI job runs the contract gates and verifies the oasdiff binary it downloads (PR-10)', () => {
  const check = workflows.find(([name]) => name === 'check.yml')![1];
  const job = check.slice(check.indexOf('\n  openapi:'));
  for (const step of ['npm run openapi:check', 'npm run openapi:web:check', 'npm run openapi:lint', 'oasdiff" breaking', '--fail-on ERR']) assert.ok(job.includes(step), `openapi job runs ${step}`);
  assert.match(job, /OASDIFF_SHA256: [0-9a-f]{64}\n/);
  assert.ok(job.indexOf('sha256sum --check --strict') < job.indexOf('tar -xzf'), 'the download is verified before it is unpacked');
  assert.ok(!/review:|oasdiff-action/.test(job), 'the spec is never uploaded to a third-party review service');
});
