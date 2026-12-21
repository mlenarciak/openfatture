/**
 * npm run deps:install-scripts [-- --rebuild]
 *
 * Fails when either package-lock.json contains a package with an install script that is not in
 * scripts/install-scripts-allowlist.json. With --rebuild, runs `npm rebuild` for allowlisted packages that need it.
 */
import { execFileSync } from 'node:child_process';
import { readFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
type Allowlist = { packages: Record<string, { rebuild: boolean; reason: string }> };

export function unlistedInstallScripts(lock: { packages?: Record<string, { hasInstallScript?: boolean; version?: string }> }, allowlist: Allowlist): string[] {
  return Object.entries(lock.packages ?? {})
    .filter(([, entry]) => entry.hasInstallScript)
    .map(([location, entry]) => ({ name: location.slice(location.lastIndexOf('node_modules/') + 'node_modules/'.length), location, version: entry.version }))
    .filter(entry => !allowlist.packages[entry.name])
    .map(entry => `${entry.name}@${entry.version} (${entry.location})`);
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  const allowlist: Allowlist = JSON.parse(readFileSync(path.join(root, 'scripts/install-scripts-allowlist.json'), 'utf8'));
  // The offline PDF renderer ships only with the FatturaPA worker. Never run its dependency scripts.
  const pdfRoot = path.join(root, 'apps/fatturapa-worker/pdf');
  const unlisted = [root, pdfRoot].flatMap(dir => unlistedInstallScripts(
    JSON.parse(readFileSync(path.join(dir, 'package-lock.json'), 'utf8')), allowlist,
  ));
  for (const entry of unlisted) console.error(`install script not allowlisted: ${entry}`);
  if (unlisted.length) { console.error('Review the script, then add the package to scripts/install-scripts-allowlist.json with a reason.'); process.exitCode = 1; }
  const rebuild = Object.entries(allowlist.packages).filter(([, entry]) => entry.rebuild).map(([name]) => name);
  if (!unlisted.length && process.argv.includes('--rebuild')) {
    if (rebuild.length) execFileSync('npm', ['rebuild', ...rebuild], { cwd: root, stdio: 'inherit' });
    execFileSync('npm', ['ci', '--prefix', pdfRoot, '--ignore-scripts', '--no-fund', '--no-audit', '--prefer-offline'], { cwd: root, stdio: 'inherit' });
  }
  if (!unlisted.length) console.log(`install scripts: ${Object.keys(allowlist.packages).length} allowlisted, ${rebuild.length} need a rebuild, none unlisted`);
}
