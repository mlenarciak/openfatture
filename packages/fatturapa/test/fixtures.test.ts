import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { buildFixtures, FIXTURES_DIR, staleFixtures } from '../scripts/gen-fixtures.js';
import { SDI_RULES, validateInvoiceXml, validateXsd, type L1Context, type SchemaId } from '../src/index.js';
import type { FixtureExpectation } from './fixtures/cases.js';

const manifest = JSON.parse(readFileSync(path.join(FIXTURES_DIR, 'manifest.json'), 'utf8')) as { fixtures: FixtureExpectation[] };
const read = (file: string) => readFileSync(path.join(FIXTURES_DIR, file));

function contextFor(fixture: FixtureExpectation): L1Context {
  const context = fixture.context ?? {};
  return {
    ...(context.reception_date ? { reception_date: context.reception_date as L1Context['reception_date'] } : {}),
    ...(context.file_name !== undefined || context.file_size !== undefined ? { file: { ...(context.file_name !== undefined ? { name: context.file_name } : {}), ...(context.file_size !== undefined ? { size: context.file_size } : {}) } } : {}),
    ...(context.file_name_used ? { file_name_used: () => true } : {}),
    ...(context.invoice_registered ? { invoice_registered: () => true } : {}),
  };
}

describe('the committed fixtures', () => {
  it('match a fresh generation (npm run fixtures:gen -w @openfatture/fatturapa)', () => {
    expect(staleFixtures(buildFixtures())).toEqual([]);
  });

  it('cover every L1 and L2 rule of the catalogue with at least one bad file, and every L0 rule', () => {
    const raised = new Set(manifest.fixtures.filter(fixture => fixture.kind === 'l1').flatMap(fixture => fixture.codes));
    expect(SDI_RULES.map(rule => rule.code).filter(code => !raised.has(code))).toEqual([]);
    expect(SDI_RULES.length).toBeGreaterThanOrEqual(45);
  });
});

describe('the WASM validator reproduces the declared verdicts (the oracle: lxml checks the same manifest)', () => {
  for (const fixture of manifest.fixtures) {
    it(`${fixture.file}: ${fixture.description}`, async () => {
      const bytes = read(fixture.file);
      for (const [schema, valid] of Object.entries(fixture.schemas) as Array<[SchemaId, boolean]>) {
        expect((await validateXsd(bytes, schema)).valid, schema).toBe(valid);
      }
      const report = await validateInvoiceXml(bytes, { schemas: Object.keys(fixture.schemas) as SchemaId[], ...contextFor(fixture) });
      expect([...new Set(report.issues.map(issue => issue.code))].sort()).toEqual([...fixture.codes].sort());
      expect(report.valid).toBe(fixture.codes.length === 0);
      for (const issue of report.issues) {
        expect(issue.message.it.length).toBeGreaterThan(0);
        expect(issue.message.en.length).toBeGreaterThan(0);
        if (!['00001', '00002', '00003'].includes(issue.code)) expect(issue.fatturapa_path, issue.code).toMatch(/^\/FatturaElettronica/);
      }
    });
  }
});
