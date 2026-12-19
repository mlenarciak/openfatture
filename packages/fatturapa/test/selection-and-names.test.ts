import { rulePackFor } from '@openfatture/domain';
import { describe, expect, it } from 'vitest';
import {
  allocateFileName, cryptoRandomInt, expectedReceptionDate, fileNameGuardKey, fileNamePrefix, MemoryFileNameRegistry, needsRevalidation, parseFileName, selectInvoiceSchemas, selectSchema,
  FileNameExhaustedError, type RandomInt,
} from '../src/index.js';

describe('schema selection by expected reception date (ARCH-10)', () => {
  const rules = rulePackFor('2027-01-09');

  it('selects XSD 1.2.4 for a document finalized on 2027-01-09 and sent with a 2-day allowance', () => {
    const selection = selectSchema({ send_date: '2027-01-09', adapter: 'aruba', rules });
    expect(selection).toMatchObject({ allowance_days: 2, expected_reception_date: '2027-01-11', xsd_version: '1.2.4', rule_set: { id: 'sdi-1.8.5' } });
    // Aruba still declares 1.2.3: the file must pass both.
    expect(selection.validate_with).toEqual(['fatturapa-1.2.4', 'fatturapa-1.2.3']);
  });

  it('keeps 1.2.3 for the same day through an adapter with no allowance, and switches on 2027-01-11', () => {
    expect(selectSchema({ send_date: '2027-01-09', adapter: 'manual', rules })).toMatchObject({ expected_reception_date: '2027-01-09', xsd_version: '1.2.3', rule_set: { id: 'sdi-1.8.4' }, validate_with: ['fatturapa-1.2.3'] });
    expect(selectSchema({ send_date: '2027-01-10', adapter: 'pec', rules })).toMatchObject({ expected_reception_date: '2027-01-11', xsd_version: '1.2.4' });
    expect(selectSchema({ send_date: '2027-01-11', adapter: 'sandbox', rules }).validate_with).toEqual(['fatturapa-1.2.4']);
    expect(selectSchema({ send_date: '2026-12-30', adapter: 'aruba', rules: rulePackFor('2026-12-30') }).validate_with).toEqual(['fatturapa-1.2.3']);
  });

  it.each([
    ['2027-01-10', 'sdi-direct', ['fatturapa-1.2.3'], ['fsm-1.0.2']],
    ['2027-01-11', 'sdi-direct', ['fatturapa-1.2.4'], ['fsm-1.0.3']],
    ['2027-01-10', 'pec', ['fatturapa-1.2.4', 'fatturapa-1.2.3'], ['fsm-1.0.3', 'fsm-1.0.2']],
    ['2027-01-09', 'aruba', ['fatturapa-1.2.4', 'fatturapa-1.2.3'], ['fsm-1.0.3', 'fsm-1.0.2']],
    ['2027-01-12', 'aruba', ['fatturapa-1.2.4', 'fatturapa-1.2.3'], ['fsm-1.0.3']],
  ] as const)('checks the full %s reception window via %s for each format', (send_date, adapter, ordinary, simplified) => {
    const input = { send_date, adapter, rules };
    expect(selectInvoiceSchemas(input, 'FPR12').schemas).toEqual(ordinary);
    expect(selectInvoiceSchemas(input, 'FSM10').schemas).toEqual(simplified);
  });

  it('rejects a disagreement between the ordinary XSD calendar and the rule pack', () => {
    const mismatched = { ...rules, sdi: { ...rules.sdi, value: rules.sdi.value.map(s => ({ ...s, xsd_version: '1.2.3' as const })) } };
    expect(() => selectInvoiceSchemas({ send_date: '2027-01-11', adapter: 'sdi-direct', rules: mismatched }, 'FPR12')).toThrow('Inconsistent FPR12');
  });

  it('asks for a re-validation at send when the expected reception moves past the switch', () => {
    const atFinalize = selectSchema({ send_date: '2027-01-08', adapter: 'manual', rules });
    const atSend = selectSchema({ send_date: '2027-01-12', adapter: 'manual', rules });
    expect(needsRevalidation(atFinalize, atSend)).toBe(true);
    expect(needsRevalidation(atSend, atSend)).toBe(false);
    expect(expectedReceptionDate('2026-12-31', 'aruba', rulePackFor('2026-12-31'))).toBe('2027-01-02');
    expect(() => expectedReceptionDate('2027-02-30' as never, 'aruba', rules)).toThrow(RangeError);
  });
});

describe('file names (FISC-11)', () => {
  it('parses the SdI naming rules (00001)', () => {
    expect(parseFileName('IT01234567890_00001.xml')).toEqual({ valid: true, country: 'IT', id: '01234567890', progressivo: '00001', extension: 'xml' });
    expect(parseFileName('ITAAABBB99T99X999W_0A1b2.xml.p7m')).toMatchObject({ valid: true, extension: 'xml.p7m' });
    expect(parseFileName('IT01234567890_00001.zip')).toMatchObject({ valid: true });
    expect(parseFileName('IT0123456789_00001.xml')).toEqual({ valid: false, reason: 'identifier_length' });
    expect(parseFileName('IT01234567890_000001.xml')).toEqual({ valid: false, reason: 'progressivo' });
    expect(parseFileName('IT01234567890_0000-.xml')).toEqual({ valid: false, reason: 'progressivo' });
    expect(parseFileName('IT01234567890_00001.pdf')).toEqual({ valid: false, reason: 'extension' });
    expect(parseFileName('it01234567890_00001.xml')).toEqual({ valid: false, reason: 'country' });
    expect(parseFileName('DE12_1.xml')).toMatchObject({ valid: true });
    expect(parseFileName('nonsense')).toEqual({ valid: false, reason: 'format' });
  });

  it('allocates random names, guarded by a case-folded key, never from the invoice number', async () => {
    const registry = new MemoryFileNameRegistry();
    const transmitter = { country: 'IT', id: '01234567890' };
    const names = new Set<string>();
    for (let i = 0; i < 200; i++) {
      const allocated = await allocateFileName({ transmitter, registry });
      expect(parseFileName(allocated.file_name)).toMatchObject({ valid: true, id: '01234567890' });
      expect(allocated.guard_key).toBe(fileNameGuardKey('IT01234567890', allocated.progressivo));
      names.add(allocated.file_name);
    }
    expect(names.size).toBe(200);
    expect(registry.keys.size).toBe(200);
    expect(fileNameGuardKey('IT01234567890', 'aBcDe')).toBe(fileNameGuardKey('IT01234567890', 'AbCdE'));
  });

  it('keeps the user\'s first character, retries a taken name and gives up after the attempts', async () => {
    const registry = new MemoryFileNameRegistry();
    const sequence: RandomInt = () => 0;
    const first = await allocateFileName({ transmitter: { country: 'IT', id: '01234567890' }, registry, first_character: 'Z', random: sequence });
    expect(first.file_name).toBe('IT01234567890_Z0000.xml');
    await expect(allocateFileName({ transmitter: { country: 'IT', id: '01234567890' }, registry, first_character: 'z', random: sequence, max_attempts: 3 })).rejects.toBeInstanceOf(FileNameExhaustedError);
    await expect(allocateFileName({ transmitter: { country: 'IT', id: '01234567890' }, registry, first_character: '_' })).rejects.toThrow(RangeError);
    expect(() => fileNamePrefix({ country: 'IT', id: '123' })).toThrow(RangeError);
  });

  it('draws uniform integers for any bound up to 2^32, and refuses a bound it cannot serve', () => {
    for (const max of [1, 62, 256, 300, 100_000, 2 ** 32]) {
      for (let i = 0; i < 50; i++) {
        const value = cryptoRandomInt(max);
        expect(Number.isInteger(value) && value >= 0 && value < max, String(max)).toBe(true);
      }
    }
    for (const max of [0, -1, 1.5, 2 ** 32 + 1]) expect(() => cryptoRandomInt(max), String(max)).toThrow(RangeError);
  });
});
