import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import {
  codiceFiscaleCheckCharacter, createSyntheticIdentifiers, ibanCheckDigits, isCap, isSyntheticPartitaIva, italianCin, OMOCODIA_LETTERS, partitaIvaCheckDigit,
  PROVINCE_CODES, SYNTHETIC_CF_SURNAME, SYNTHETIC_PIVA_OFFICE, validateCodiceFiscale, validateIban, validatePartitaIva, validateProvince,
} from '../src/index.js';

// Synthetic vectors only: the `XXX` surname code cannot come from a real surname.
const SYNTHETIC_CF = 'XXXBCD85T10H501M';
const SYNTHETIC_CF_FEMALE = 'XXXBCD85T50H501Q';
const SYNTHETIC_CF_OMOCODIC = 'XXXBCD85T10H50ME';
const LETTERS = 'ABCDEFGHIJKLMNOPQRSTUVWXYZ';
const DIGITS = '0123456789';
const seeds = fc.integer({ min: 1, max: 2 ** 31 - 1 });

/** Every single-character substitution of `code` at `position` drawn from `alphabet`. */
const mutations = (code: string, position: number, alphabet: string) => alphabet.split('').filter(char => char !== code[position]).map(char => code.slice(0, position) + char + code.slice(position + 1));

describe('Partita IVA', () => {
  it('accepts known-valid synthetic numbers and rejects every single-digit mutation', () => {
    const synthetic = createSyntheticIdentifiers(7);
    for (const value of ['12345678903', synthetic.partitaIva(), synthetic.partitaIva(), synthetic.partitaIva()]) {
      expect(validatePartitaIva(value)).toEqual({ valid: true, normalized: value });
      for (let position = 0; position < 11; position++) {
        for (const mutated of mutations(value, position, DIGITS)) expect(validatePartitaIva(mutated)).toMatchObject({ valid: false, reason: 'checksum' });
      }
    }
  });

  it('rejects malformed input', () => {
    for (const bad of ['1234567890', '123456789012', 'IT12345678903', '1234567890A', 12345678903, null]) expect(validatePartitaIva(bad).valid).toBe(false);
    expect(validatePartitaIva(' 123 4567 8903 ')).toEqual({ valid: true, normalized: '12345678903' });
    expect(partitaIvaCheckDigit('1234567890')).toBe(3);
  });

  it('rejects the checksum-valid all-zero placeholder (matricola 0000000)', () => {
    expect(partitaIvaCheckDigit('0000000000')).toBe(0);
    expect(validatePartitaIva('00000000000')).toEqual({ valid: false, normalized: '00000000000', reason: 'placeholder' });
    expect(validateCodiceFiscale('00000000000')).toEqual({ valid: false, normalized: '00000000000', reason: 'placeholder' });
    const first10 = `0000000${SYNTHETIC_PIVA_OFFICE}`;
    expect(validatePartitaIva(first10 + partitaIvaCheckDigit(first10))).toMatchObject({ valid: false, reason: 'placeholder' });
    const lowest = `0000001${SYNTHETIC_PIVA_OFFICE}`;
    expect(validatePartitaIva(lowest + partitaIvaCheckDigit(lowest))).toMatchObject({ valid: true });
  });
});

describe('codice fiscale', () => {
  it('validates the 16-character personal code and decodes it', () => {
    expect(validateCodiceFiscale(SYNTHETIC_CF)).toEqual({ valid: true, normalized: SYNTHETIC_CF, kind: 'person', omocodia: 0, base: SYNTHETIC_CF, sex: 'M', birth: { year_two_digits: '85', month: 12, day: 10 }, belfiore: 'H501' });
    expect(validateCodiceFiscale(SYNTHETIC_CF_FEMALE)).toMatchObject({ valid: true, sex: 'F', birth: { day: 10 } });
    expect(validateCodiceFiscale(SYNTHETIC_CF.toLowerCase())).toMatchObject({ valid: true, normalized: SYNTHETIC_CF });
  });

  it('handles omocodia and returns the base code', () => {
    expect(validateCodiceFiscale(SYNTHETIC_CF_OMOCODIC)).toMatchObject({ valid: true, omocodia: 1, base: SYNTHETIC_CF, belfiore: 'H501' });
    const generator = createSyntheticIdentifiers(3);
    for (let level = 0; level <= 7; level++) {
      const code = generator.codiceFiscale({ omocodia: level });
      const check = validateCodiceFiscale(code);
      expect(check).toMatchObject({ valid: true, omocodia: level });
      if (check.valid && check.kind === 'person') expect(validateCodiceFiscale(check.base)).toMatchObject({ valid: true, omocodia: 0 });
    }
  });

  it('rejects every single-character mutation of a synthetic code', () => {
    const generator = createSyntheticIdentifiers(11);
    const codes = [SYNTHETIC_CF, SYNTHETIC_CF_FEMALE, SYNTHETIC_CF_OMOCODIC, generator.codiceFiscale(), generator.codiceFiscale({ omocodia: 3 })];
    const digitPositions = new Set([6, 7, 9, 10, 12, 13, 14]);
    for (const code of codes) {
      for (let position = 0; position < 16; position++) {
        const alphabet = digitPositions.has(position) ? DIGITS + OMOCODIA_LETTERS : LETTERS;
        for (const mutated of mutations(code, position, alphabet)) expect(validateCodiceFiscale(mutated).valid, `${code} → ${mutated}`).toBe(false);
      }
    }
  });

  it('rejects impossible birth dates, bad structure and wrong lengths', () => {
    const withCheck = (first15: string) => first15 + codiceFiscaleCheckCharacter(first15);
    expect(validateCodiceFiscale(withCheck('XXXBCD85T32H501'))).toMatchObject({ valid: false, reason: 'date' });
    expect(validateCodiceFiscale(withCheck('XXXBCD85B30H501'))).toMatchObject({ valid: false, reason: 'date' });
    expect(validateCodiceFiscale(withCheck('XXXBCD85B29H501'))).toMatchObject({ valid: true });
    expect(validateCodiceFiscale(withCheck('XXXBCD85F10H501'))).toMatchObject({ valid: false, reason: 'format' }); // F is not a month letter
    expect(validateCodiceFiscale('XXXBCD85T10H501')).toMatchObject({ valid: false, reason: 'length' });
    expect(validateCodiceFiscale('')).toMatchObject({ valid: false, reason: 'format' });
  });

  it('validates the 11-digit code of entities with the Partita IVA algorithm', () => {
    expect(validateCodiceFiscale('12345678903')).toEqual({ valid: true, normalized: '12345678903', kind: 'entity' });
    expect(validateCodiceFiscale('12345678904')).toMatchObject({ valid: false, reason: 'checksum' });
  });
});

describe('IBAN', () => {
  it('accepts the registry examples in paper and electronic format', () => {
    expect(validateIban('GB82 WEST 1234 5698 7654 32')).toEqual({ valid: true, normalized: 'GB82WEST12345698765432', country: 'GB' });
    expect(validateIban('de89370400440532013000')).toMatchObject({ valid: true, country: 'DE' });
    expect(validateIban('IT60 X054 2811 1010 0000 0123 456')).toMatchObject({ valid: true, country: 'IT' });
  });

  it('rejects wrong check digits, wrong lengths and a wrong Italian CIN', () => {
    expect(validateIban('IT61X0542811101000000123456')).toMatchObject({ valid: false, reason: 'checksum' });
    expect(validateIban('IT60X054281110100000012345')).toMatchObject({ valid: false, reason: 'length' });
    const bban = 'Y0542811101000000123456'; // CIN Y instead of X, check digits recomputed so mod-97 passes
    expect(validateIban(`IT${ibanCheckDigits('IT', bban)}${bban}`)).toMatchObject({ valid: false, reason: 'checksum' });
    expect(italianCin('0542811101000000123456')).toBe('X');
    expect(validateIban('IT60-X054')).toMatchObject({ valid: false, reason: 'format' });
  });
});

describe('CAP and province', () => {
  it('follows the XSD patterns and keeps the list advisory', () => {
    expect(isCap('20121')).toBe(true);
    expect(isCap('2012')).toBe(false);
    expect(isCap(20121)).toBe(false);
    expect(PROVINCE_CODES).toHaveLength(107);
    expect(new Set(PROVINCE_CODES).size).toBe(107);
    expect(validateProvince('MI')).toEqual({ valid: true, known: true });
    expect(validateProvince('OG')).toEqual({ valid: true, known: true });
    expect(validateProvince('ZZ')).toEqual({ valid: true, known: false });
    expect(validateProvince('mi')).toEqual({ valid: false, known: false });
  });
});

describe('synthetic identifiers', () => {
  it('are deterministic per seed', () => {
    const a = createSyntheticIdentifiers(42);
    const b = createSyntheticIdentifiers(42);
    expect([a.partitaIva(), a.codiceFiscale(), a.iban()]).toEqual([b.partitaIva(), b.codiceFiscale(), b.iban()]);
    expect(createSyntheticIdentifiers(43).partitaIva()).not.toBe(createSyntheticIdentifiers(42).partitaIva());
  });

  it('property: every generated identifier passes validation and carries the synthetic marker', () => {
    fc.assert(fc.property(seeds, fc.integer({ min: 0, max: 7 }), (seed, omocodia) => {
      const generator = createSyntheticIdentifiers(seed);
      const partitaIva = generator.partitaIva();
      expect(validatePartitaIva(partitaIva).valid).toBe(true);
      expect(partitaIva.slice(7, 10)).toBe(SYNTHETIC_PIVA_OFFICE);
      expect(isSyntheticPartitaIva(partitaIva)).toBe(true);
      const entity = generator.entityCodiceFiscale();
      expect(validateCodiceFiscale(entity)).toMatchObject({ valid: true, kind: 'entity' });
      expect(isSyntheticPartitaIva(entity)).toBe(true);
      const cf = generator.codiceFiscale({ omocodia });
      expect(cf.startsWith(SYNTHETIC_CF_SURNAME)).toBe(true);
      expect(validateCodiceFiscale(cf)).toMatchObject({ valid: true, omocodia });
      expect(validateIban(generator.iban())).toMatchObject({ valid: true, country: 'IT' });
    }));
  });

  it('the synthetic office code is outside the codes AdE assigns, and only synthetic numbers carry it', () => {
    const office = Number(SYNTHETIC_PIVA_OFFICE);
    expect(office > 100 && ![120, 121, 888, 999].includes(office)).toBe(true);
    expect(isSyntheticPartitaIva('12345678903')).toBe(false); // valid, office 890
    expect(isSyntheticPartitaIva('00000000000')).toBe(false);
    expect(isSyntheticPartitaIva('not a number')).toBe(false);
  });

  it('honours the requested sex and birth date', () => {
    const cf = createSyntheticIdentifiers(5).codiceFiscale({ sex: 'F', birth_date: '1990-02-28' });
    expect(validateCodiceFiscale(cf)).toMatchObject({ valid: true, sex: 'F', birth: { year_two_digits: '90', month: 2, day: 28 } });
    expect(() => createSyntheticIdentifiers(5).codiceFiscale({ birth_date: '1990-02-30' as never })).toThrow(RangeError);
  });
});
