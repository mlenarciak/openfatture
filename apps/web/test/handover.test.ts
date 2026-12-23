import { beforeAll, expect, it } from 'vitest';
import { checksum } from '../src/lib/checksum';
import { inspectReport, matchesReport, verifyOpening, type Opening } from '../src/features/invoices/handover-model';
import { useItalian } from './italian';

beforeAll(useItalian);
const company = 'cmp_01JF9B6Z3V8Q4W2N7R5T0YXKCF';
const scope = { company, livemode: false, vat: '20150261996' };
const day = '2026-12-05';
const series = { year: 2026, code: 'FV', format: '{seq}', last_date: '2026-12-03', next_invoice_number: 3 } as const;
const file = (value: unknown) => new File([JSON.stringify(value)], 'handover.json');
async function input() {
  const summary = {
    object: 'register_handover.v1', company, livemode: false, evidence: 'local_xml', numbering: 'annual', source: 'aruba',
    issuer_sha256: await checksum(['IT', company, false, scope.vat]), manifest_sha256: '6'.repeat(64),
    counts: { register: 3, aruba: 3, delivered: 1, received: 1, missed_delivery: 1, blockers: 0, xml_verified: 3 },
    numbering_series: [series],
  };
  return { ...summary, report_sha256: await checksum(summary) };
}

it('accepts verified local evidence and rejects foreign, stale, damaged, oversized and expanded reports', async () => {
  const report = await input();
  await expect(inspectReport(file(report), scope, day)).resolves.toEqual(report);
  await expect(inspectReport(file(report), { ...scope, livemode: true }, day)).rejects.toMatchObject({ key: 'handover.foreign' });
  await expect(inspectReport(file(report), { ...scope, vat: '11111111111' }, day)).rejects.toMatchObject({ key: 'handover.foreign' });
  await expect(inspectReport(file(report), scope, '2027-01-01')).rejects.toMatchObject({ key: 'handover.invalid' });
  for (const data of [{ ...report, report_sha256: '0'.repeat(64) }, { ...report, id: 'foreign' }, [], 'x'.repeat(65537)]) {
    await expect(inspectReport(file(data), scope, day)).rejects.toMatchObject({ key: 'handover.invalid' });
  }
});

it('independently binds the full review terms and literal next number to the record and active workspace', async () => {
  const report = await inspectReport(file(await input()), scope, day);
  const terms = {
    ...series, company, livemode: false, object: 'numbering_opening', id: 'nop_01JF9B6Z3V8Q4W2N7R5T0YXKCF',
    series: 'ser_01JF9B6Z3V8Q4W2N7R5T0YXKCF', not_before: day, previous_next: 1, next_number: '3',
    authority: 'openfatture', reset: 'annual', source: 'aruba', manifest_sha256: report.manifest_sha256,
    report_sha256: report.report_sha256, issuer_sha256: report.issuer_sha256, xml_verified: 3, profile_version: 1,
    history_entries: 0, history_sha256: '0'.repeat(64), supersedes: null, created: day + 'T09:00:00Z',
    created_by: 'admin', separate_reviewer: true,
  } as const;
  const row: Opening = {
    ...terms, status: 'pending', review_sha256: await checksum(terms), approved_at: null, approved_by: null, superseded_by: null,
  };
  expect(matchesReport(await verifyOpening(row, scope, row.id), report)).toBe(true);
  expect(matchesReport(row, { ...report, manifest_sha256: '1'.repeat(64) })).toBe(false);
  await expect(verifyOpening(row, scope, 'different')).rejects.toMatchObject({ key: 'handover.changed' });
  await expect(verifyOpening(row, { ...scope, livemode: true })).rejects.toMatchObject({ key: 'handover.changed' });
  for (const change of [{ approved_at: day }, { separate_reviewer: false }, { next_number: '3/FV' }, { profile_version: 2 }]) {
    await expect(verifyOpening({ ...row, ...change }, scope)).rejects.toMatchObject({ key: 'handover.changed' });
  }
});
