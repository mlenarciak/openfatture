import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { test } from 'node:test';
import { checkBaseline } from '../baseline.js';

const git = (cwd: string, ...args: string[]) => execFileSync('git', ['-c', 'user.name=Baseline Test', '-c', 'user.email=baseline@example.invalid', '-c', 'commit.gpgsign=false', ...args], { cwd, encoding: 'utf8', stdio: 'pipe' }).trim();

function clone(origin: string, name: string) {
  const dir = path.join(path.dirname(origin), name);
  execFileSync('git', ['clone', '--quiet', origin, dir], { stdio: 'pipe' });
  return dir;
}

test('npm run baseline fails on a branch behind origin/main and on a dirty working tree', () => {
  const root = mkdtempSync(path.join(os.tmpdir(), 'openfatture-baseline-'));
  const origin = path.join(root, 'origin.git');
  execFileSync('git', ['init', '--quiet', '--bare', '--initial-branch=main', origin]);
  const seed = clone(origin, 'seed');
  git(seed, 'checkout', '--quiet', '-b', 'main');
  writeFileSync(path.join(seed, 'README.md'), 'v1\n');
  git(seed, 'add', '.'); git(seed, 'commit', '--quiet', '-m', 'v1'); git(seed, 'push', '--quiet', 'origin', 'main');

  const work = clone(origin, 'work');
  git(work, 'checkout', '--quiet', '-b', 'feat/pr-99-example');
  assert.equal(checkBaseline(work).ok, true, 'a fresh branch from origin/main passes');

  writeFileSync(path.join(seed, 'README.md'), 'v2\n');
  git(seed, 'commit', '--quiet', '-am', 'v2'); git(seed, 'push', '--quiet', 'origin', 'main');
  const behind = checkBaseline(work);
  assert.equal(behind.ok, false);
  assert.equal(behind.behind, 1);
  assert.match(behind.problems[0], /1 commit\(s\) behind origin\/main/);

  git(work, 'rebase', '--quiet', 'origin/main');
  assert.equal(checkBaseline(work, { fetch: false }).ok, true);
  writeFileSync(path.join(work, 'unrelated.txt'), 'stray\n');
  const dirty = checkBaseline(work, { fetch: false });
  assert.equal(dirty.ok, false);
  assert.match(dirty.problems[0], /unrelated\.txt/);
});
