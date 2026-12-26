import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { once } from 'node:events';
import { fileURLToPath } from 'node:url';

export function run(test) {
  assert.ok(['contract', 'direct', 'first-sale'].includes(test));
  const runtime = process.argv[2] ?? '8.1';
  assert.ok(['8.1', '8.5', 'local'].includes(runtime) || /^php@sha256:[a-f0-9]{64}$/.test(runtime));
  const phpImage = runtime.startsWith('php@') ? runtime : 'php:' + runtime + '-cli';
  const directory = fileURLToPath(new URL('../', import.meta.url));
  const starter = fileURLToPath(new URL('../../../apps/docs/public/examples/first-sale.php.txt', import.meta.url));
  const docker = ['run', '--rm', '--pull=never', '--network=none', '--read-only', '--cap-drop=ALL',
    '--security-opt=no-new-privileges', '--pids-limit=64', '--memory=192m', '--user=65534:65534',
    ...(test === 'first-sale' ? ['--mount', 'type=bind,source=' + starter + ',target=/first-sale.php.txt,readonly'] : []),
    '--mount', 'type=bind,source=' + directory + ',target=/bridge,readonly', '-w', '/bridge', '-i', phpImage, 'php'];
  const processArgs = ['-d', 'error_reporting=-1', '-d', 'display_errors=stderr', '-d', 'zend.exception_ignore_args=1', 'tests/' + test + '.php'];
  const child = runtime === 'local' ? spawn('php', processArgs, { cwd: directory, stdio: ['pipe', 'pipe', 'inherit'], env: { PATH: process.env.PATH } })
    : spawn('docker', [...docker, ...processArgs], { stdio: ['pipe', 'pipe', 'inherit'] });
  const exit = once(child, 'close');
  function answer(data) {
    child.stdin.write(JSON.stringify(data) + '\n');
  }
  return { child, answer, exit };
}
