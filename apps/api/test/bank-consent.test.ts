import { execFile } from 'node:child_process';
import { copyFile, mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { promisify } from 'node:util';
import { afterAll, beforeAll, expect, it } from 'vitest';
import { books } from './support/books.js';

type Fixture = { livemode: boolean; company: string; steps: Array<Record<string, unknown> & { rows?: string[] }> };
const asset = (name: string) => fileURLToPath(new URL('../../docs/public/examples/' + name, import.meta.url));
const file = 'bank-consent.json';
const script = 'bank-consent.mts';
const parser = fileURLToPath(new URL('../../../packages/domain/src/statement-file.ts', import.meta.url));
const sample = async () => JSON.parse(await readFile(asset(file), 'utf8')) as Fixture;
let dir: string;
beforeAll(async () => {
  dir = await mkdtemp(join(tmpdir(), 'openfatture-expiry-'));
  await copyFile(asset(script), join(dir, script));
  await copyFile(parser, join(dir, 'statement-file.mts'));
});
afterAll(async () => { if (dir) await rm(dir, { force: true, recursive: true }); });
async function run(fixture: Fixture, showPages = false) {
  await writeFile(join(dir, file), JSON.stringify(fixture));
  const args = showPages ? ['--input-type=module', '-e', `
    import { readFile } from 'node:fs/promises';
    import { rehearse } from './bank-consent.mts';
    console.log(JSON.stringify(await rehearse(JSON.parse(await readFile('bank-consent.json', 'utf8')))));
  `] : [script];
  const result = await promisify(execFile)(process.execPath, ['--no-warnings', '--experimental-strip-types', ...args], { cwd: dir, env: {} });
  expect(result.stderr).toBe('');
  return result.stdout;
}

it('drops a late reply, stops reads after expiry and leaves the gap open until a covered overlap arrives', async () => {
  const fixture = await sample();
  const report = JSON.parse(await run(fixture));
  expect(report).toEqual({ revision: 2, discarded: 1, blocked: 1, overlaps: 1, accepted: 3, gap: false });
  // The expired reply is never passed to the CSV parser.
  fixture.steps[2]!.rows = ['never-parse-this'];
  expect(JSON.parse(await run(fixture))).toEqual(report);
  fixture.steps.pop();
  expect(JSON.parse(await run(fixture))).toEqual({ revision: 2, discarded: 1, blocked: 1, overlaps: 0, accepted: 2, gap: true });
  fixture.steps.pop();
  expect(JSON.parse(await run(fixture))).toEqual({ revision: 1, discarded: 1, blocked: 1, overlaps: 0, accepted: 2, gap: true });
});

it('feeds the accepted pages into the local statement API twice, preserves original evidence and leaves payments untouched', async () => {
  const output = await run(await sample(), true);
  expect(output).not.toContain('DEMO-');
  const { pages } = JSON.parse(output) as { pages: Record<string, unknown>[][] };
  expect(pages.map(page => page.length)).toEqual([2, 2]);
  const t = await books();
  const path = '/v1/statement_movements';
  const imported = [];
  for (const movement of [...pages.flat(), ...pages.flat()]) {
    const row = await t.post(path, movement);
    imported.push({ status: row.statusCode, data: row.json() });
  }
  expect(imported.map(row => row.status)).toEqual([201, 201, 200, 201, 200, 200, 200, 200]);
  expect(pages[0]![1]!.evidence_sha256).not.toBe(pages[1]![0]!.evidence_sha256);
  expect(imported[1]).toMatchObject({ data: { evidence_sha256: pages[0]![1]!.evidence_sha256 } });
  expect(imported[2]!.data).toEqual(imported[1]!.data);
  const rows = (await t.get(path)).json().data;
  expect(rows).toHaveLength(3);
  for (const row of rows) expect(row).toMatchObject({ state: 'unmatched', matched: '0.00', version: 0 });
  expect((await t.get('/v1/open_items')).json().data).toEqual([]);
});

it('rejects live, mixed, stale, incomplete and conflicting synthetic input without echoing any source values', async () => {
  const mutations: ((fixture: Fixture) => void)[] = [
    x => { x.livemode = true; }, x => { x.company = 'private'; },
    x => { x.steps[5]!.revision = 1; }, x => { x.steps[4]!.account = 'another'; },
    x => { x.steps[3]!.checkpoint = 3; }, x => { x.steps[5]!.at = x.steps[1]!.at; },
    x => { x.steps[3]!.rows = ['private']; }, x => { delete x.steps[5]!.covers_gap; },
    x => { x.steps[5]!.rows!.shift(); }, x => { x.steps[5]!.rows![0] = 'DEMO-0002;2026-12-02;credit;20,01;EUR'; },
  ];
  for (const change of mutations) {
    const fixture = await sample();
    change(fixture);
    await expect(run(fixture)).rejects.toMatchObject({
      code: 1, stdout: '', stderr: 'Statement exercise stopped. Check the original synthetic fixture, consent revision and movement references.\n',
    });
  }
});
