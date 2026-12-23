import { afterAll, afterEach, beforeAll, describe, expect, it, vi } from 'vitest';
import type { Document } from '@openfatture/domain';
import { createFormatters } from '../src/i18n/format';
import { loadCatalogue, translate } from '../src/i18n';
import { documentsCsv, csvCell } from '../src/features/documents/csv';
import { REVOKE_DELAY_MS, saveBlob } from '../src/lib/download';
import { FLAG_DEFAULTS, readFlag } from '../src/flags';
import { useItalian } from './italian';

const it_ = createFormatters('it');
const en = createFormatters('en');
const nbsp = (text: string) => text.replace(/[  ]/g, ' ');

afterEach(() => { vi.useRealTimers(); vi.restoreAllMocks(); vi.unstubAllGlobals(); });

// The formatting tests run west of UTC, where `new Date('2026-11-01')` (UTC midnight) is still 31 October: in UTC (as on
// the CI runners) a formatter that read a civil date as an instant in local time would pass by accident.
const hostZone = process.env.TZ;
beforeAll(() => { process.env.TZ = 'America/New_York'; });
afterAll(() => { if (hostZone === undefined) delete process.env.TZ; else process.env.TZ = hostZone; });

describe('Intl formatting', () => {
  it('formats euro cents in each locale, grouping Italian amounts from four digits', () => {
    expect(nbsp(it_.money(146_400))).toBe('1.464,00 €');
    expect(nbsp(it_.money(645_000))).toBe('6.450,00 €');
    expect(nbsp(it_.money(99_999))).toBe('999,99 €');
    expect(it_.number(1464)).toBe('1.464');
    expect(nbsp(it_.money(2_485_000))).toBe('24.850,00 €');
    expect(en.money(2_485_000)).toBe('€24,850.00');
    expect(nbsp(it_.money(-1500))).toBe('-15,00 €');
    expect(nbsp(it_.compactMoney(2500))).toBe('2,5K €');
    expect(en.compactMoney(2500)).toMatch(/^€2\.5k$/i);
    expect(en.number(12500.5)).toBe('12,500.5');
  });

  it('shows a civil date as that calendar day in every browser time zone', () => {
    // The guard: this test runs where UTC midnight of 1 November is 31 October, so a civil date must not move.
    expect(new Date('2026-11-01').getDate()).toBe(31);
    expect(new Date('2026-11-05').getDate()).toBe(4);
    expect(it_.date('2026-11-01')).toBe('01 nov');
    expect(en.date('2026-11-01', 'numeric')).toBe('01/11/2026');
    expect(it_.day('2026-11-01')).toBe('1');
    expect(en.date('2026-11-01')).toBe('01 Nov');
    expect(it_.date('2026-11-01', 'long')).toBe('1 novembre 2026');
    expect(en.date('2026-06', 'month')).toBe('Jun');
    expect(it_.date('2026-12-31', 'numeric')).toBe('31/12/2026');
    expect(it_.day('2026-11-05')).toBe('5');
    // Months read out in full (the revenue chart's accessible name) and the chart's period.
    expect(it_.date('2026-06', 'monthYear')).toBe('giugno 2026');
    expect(en.date('2026-06', 'monthYear')).toBe('June 2026');
    expect(it_.date('2026-11', 'monthYearShort')).toBe('nov 2026');
    expect(en.date('2026-11', 'monthYearShort')).toBe('Nov 2026');
  });

  it('shows an instant in Europe/Rome civil time unless told otherwise', () => {
    // 23:30 UTC on 30 November is already 1 December in Italy.
    expect(it_.date('2026-11-30T23:30:00.000Z')).toBe('01 dic');
    expect(it_.date('2026-11-30T23:30:00.000Z', 'numeric', 'UTC')).toBe('30/11/2026');
    expect(it_.date(new Date('2026-07-31T22:30:00.000Z'), 'long')).toBe('1 agosto 2026');
    expect(it_.date('not a date')).toBe('not a date');
  });
});

describe('feature flags', () => {
  it('reads registered booleans, nested by dotted name, and falls back to the default', () => {
    expect(readFlag({ publicDemo: true }, 'publicDemo')).toBe(true);
    expect(readFlag({}, 'publicDemo')).toBe(FLAG_DEFAULTS.publicDemo);
    expect(readFlag(undefined, 'multiTenant')).toBe(true);
    expect(readFlag({ multiTenant: false }, 'multiTenant')).toBe(false);
  });

  it('ignores a value that is not a JSON boolean, with one warning per flag', () => {
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    expect(readFlag({ publicDemo: 'true' }, 'publicDemo')).toBe(false);
    expect(readFlag({ publicDemo: 1 }, 'publicDemo')).toBe(false);
    expect(readFlag({ multiTenant: 'false' }, 'multiTenant')).toBe(true);
    expect(warn).toHaveBeenCalledTimes(2);
  });

  it('reads nested objects for dotted names and never traverses arrays', () => {
    // onboarding.pathS is registered (PR-30) with its default, true; the cast stands in for a name not registered.
    const read = (features: unknown, name: string) => readFlag(features, name as keyof typeof FLAG_DEFAULTS);
    expect(readFlag({ onboarding: { pathS: false } }, 'onboarding.pathS')).toBe(false);
    expect(readFlag({ 'onboarding.pathS': false }, 'onboarding.pathS'), 'a flat dotted key is not the nested flag').toBe(true);
    expect(read({ liveAdapters: [true] }, 'liveAdapters.0')).toBeUndefined();
    expect(readFlag({ multiTenant: { nested: true } }, 'multiTenant')).toBe(true);
  });
});

describe('documents CSV export', () => {
  const doc = (over: Partial<Document>): Document => ({ id: 'd1', number: '001/2026', clientId: 'c1', clientName: 'Studio Esempio', kind: 'invoice', date: '2026-11-01', dueDate: '2026-12-01', lines: [], notes: '', netCents: 10000, vatCents: 2200, totalCents: 12200, paidCents: 0, status: 'ready', createdAt: '2026-11-01T10:00:00.000Z', updatedAt: '2026-11-01T10:00:00.000Z', version: 1, ...over });

  it('writes headers and states in the current language and neutralises spreadsheet formulas', async () => {
    await useItalian();
    await loadCatalogue('en');
    const csv = documentsCsv([doc({ clientName: '=HYPERLINK("http://example.invalid")' })], { t: (key, params) => translate('en', key, params) });
    expect(csv.startsWith('﻿')).toBe(true);
    const [header, row] = csv.slice(1).split('\r\n');
    expect(header).toBe('"Number";"Customer";"Date";"Due date";"Status";"Total EUR"');
    expect(row).toBe('"001/2026";"\'=HYPERLINK(""http://example.invalid"")";"2026-11-01";"2026-12-01";"Ready";"122.00"');
    expect(csvCell('-1')).toBe('"\'-1"');
    expect(documentsCsv([doc({})], { t: (key, params) => translate('it', key, params) })).toContain('"Pronta"');
  });

  it('keeps the object URL alive until the download has started (the revokeObjectURL fix)', () => {
    vi.useFakeTimers();
    const anchor = { href: '', download: '', click: vi.fn() };
    vi.stubGlobal('document', { createElement: () => anchor });
    const create = vi.spyOn(URL, 'createObjectURL').mockReturnValue('blob:synthetic');
    const revoke = vi.spyOn(URL, 'revokeObjectURL').mockImplementation(() => {});
    saveBlob(new Blob(['x']), 'documenti-2026-11-30.csv');
    expect(create).toHaveBeenCalledOnce();
    expect(anchor).toMatchObject({ href: 'blob:synthetic', download: 'documenti-2026-11-30.csv' });
    expect(anchor.click).toHaveBeenCalledOnce();
    expect(revoke).not.toHaveBeenCalled();
    vi.advanceTimersByTime(REVOKE_DELAY_MS - 1);
    expect(revoke).not.toHaveBeenCalled();
    vi.advanceTimersByTime(1);
    expect(revoke).toHaveBeenCalledWith('blob:synthetic');
  });
});
