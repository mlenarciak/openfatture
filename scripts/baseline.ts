/**
 * npm run baseline [-- --no-fetch]
 *
 * Every PR starts from the current origin/main with a clean working tree (plan §8.0, ROAD-04).
 * Fails when HEAD does not descend from origin/main or when the working tree has uncommitted or untracked changes.
 */
import { execFileSync } from 'node:child_process';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface BaselineResult { ok: boolean; problems: string[]; head: string; base: string; ahead: number; behind: number }

export function checkBaseline(cwd: string, { fetch = true, remote = 'origin', branch = 'main' } = {}): BaselineResult {
  const git = (...args: string[]) => execFileSync('git', args, { cwd, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  const problems: string[] = [];
  if (fetch) git('fetch', '--quiet', remote, branch);
  const base = git('rev-parse', '--verify', `${remote}/${branch}^{commit}`);
  const head = git('rev-parse', '--verify', 'HEAD^{commit}');
  const [behind, ahead] = git('rev-list', '--left-right', '--count', `${base}...${head}`).split(/\s+/).map(Number);
  if (behind > 0) problems.push(`HEAD is ${behind} commit(s) behind ${remote}/${branch}: rebase onto ${remote}/${branch} (or branch again from it)`);
  const dirty = git('status', '--porcelain', '--untracked-files=all');
  if (dirty) problems.push(`the working tree has changes unrelated to a fresh baseline (commit them as WIP or remove them):\n${dirty.split('\n').map(line => `    ${line}`).join('\n')}`);
  return { ok: problems.length === 0, problems, head, base, ahead, behind };
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  try {
    const result = checkBaseline(process.cwd(), { fetch: !process.argv.includes('--no-fetch') });
    console.log(`HEAD ${result.head.slice(0, 12)} · origin/main ${result.base.slice(0, 12)} · ahead ${result.ahead} · behind ${result.behind}`);
    for (const problem of result.problems) console.error(`baseline: ${problem}`);
    if (result.ok) console.log('baseline: OK');
    process.exitCode = result.ok ? 0 : 1;
  } catch (error) {
    console.error(`baseline: ${(error as { stderr?: string }).stderr?.trim() || (error as Error).message}`);
    process.exitCode = 1;
  }
}
