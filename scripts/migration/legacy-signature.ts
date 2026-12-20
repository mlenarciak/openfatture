import { spawn, spawnSync } from 'node:child_process';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';

/**
 * Invoke the pinned Java handler locally. Only class files enter the private temporary directory.
 * The XML travels over stdin. Deliberately omit the parent's keys, Java options and classpath.
 */
export async function verifyArchivedReceipt(bytes: Uint8Array, observedAt: string): Promise<boolean> {
  const temp = mkdtempSync(join(tmpdir(), 'openfatture-legacy-'));
  const opts = {
    cwd: temp, env: { PATH: process.env.PATH, HOME: temp, LANG: 'C.UTF-8' },
    maxBuffer: 64 * 1024, timeout: 30_000, windowsHide: true,
  };
  try {
    const source = fileURLToPath(new URL('../../apps/sdi-signature/src/SdiSignature.java', import.meta.url));
    const bridge = fileURLToPath(new URL('./legacy-signature/LegacySignature.java', import.meta.url));
    const compiled = spawnSync('javac', ['-source', '17', '-target', '17', '-proc:none', '-encoding', 'UTF-8', '-classpath', temp, '-d', temp, source, bridge],
      { ...opts, stdio: 'ignore' });
    if (compiled.status !== 0 || compiled.error) throw new Error('Java verifier unavailable');
    return await new Promise<boolean>((resolve, reject) => {
      const child = spawn('java', ['-Xmx128m', '-XX:-UsePerfData', '-cp', temp, 'LegacySignature', observedAt, String(bytes.length)],
        { ...opts, stdio: ['pipe', 'pipe', 'ignore'] });
      let output = '';
      child.stdout.on('data', chunk => { if (output.length < 16) output += chunk.toString('utf8'); });
      child.on('error', reject);
      child.stdin.on('error', reject);
      child.on('close', (code, signal) => {
        if (signal || code !== 0 || !['VERIFIED', 'INVALID'].includes(output)) reject(new Error('Java verifier unavailable'));
        else resolve(output === 'VERIFIED');
      });
      child.stdin.end(bytes);
    });
  } finally { rmSync(temp, { recursive: true, force: true }); }
}
