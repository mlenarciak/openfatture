import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { FATTURAPA_TEXT_FIELDS, isSanitized, sanitizeText, type SanitizeCharset } from '../src/index.js';

const LATIN1_TEXT = /^[\x20-\x7E\xA1-\xAC\xAE-\xFF]*$/;
const BASIC_TEXT = /^[\x20-\x7E]*$/;
const { denominazione, numero, numero_rea, id_codice, titolo, causale } = FATTURAPA_TEXT_FIELDS;

describe('sanitizeText: the characters real invoices carry', () => {
  // The PR-08 acceptance: each of these is sanitised, with its own report entry.
  it.each([
    ['typographic apostrophe', '\u2019', "'", 'typography'],
    ['euro sign', '\u20AC', 'EUR', 'currency'],
    ['en dash', '\u2013', '-', 'typography'],
    ['NBSP', '\u00A0', ' ', 'space'],
    ['emoji', '\u{1F600}', '', 'emoji'],
  ] as const)('%s', (_name, char, replacement, reason) => {
    const result = sanitizeText(`a${char}b`, denominazione, { pointer: '/name' });
    expect(result.value).toBe(`a${replacement}b`);
    expect(result.changes).toEqual([{ pointer: '/name', index: 1, original: char, replacement, code_points: [`U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`], reason }]);
    expect(result.issues).toEqual([]);
  });

  it('reports every change in a realistic name, with offsets into the input', () => {
    const input = 'Caff\u00E8 dell\u2019Arte \u2013 prezzo 10\u00A0\u20AC \u{1F600}';
    const result = sanitizeText(input, denominazione);
    expect(result.value).toBe("Caff\u00E8 dell'Arte - prezzo 10 EUR");
    expect(result.changes.map(change => [change.original, change.replacement, change.reason])).toEqual([
      ['\u2019', "'", 'typography'], ['\u2013', '-', 'typography'], ['\u00A0', ' ', 'space'], ['\u20AC', 'EUR', 'currency'], [' ', '', 'whitespace'], ['\u{1F600}', '', 'emoji'],
    ]);
    for (const change of result.changes) expect(input.slice(change.index, change.index + change.original.length)).toBe(change.original);
  });

  it('keeps Latin-1 in Latin fields and strips the marks in BasicLatin fields', () => {
    expect(sanitizeText('Societ\u00E0 \u00C0\u00E8\u00EC\u00F2\u00F9 \u00DF\u00E6\u00F8 \u00ABx\u00BB', 'latin1')).toMatchObject({ value: 'Societ\u00E0 \u00C0\u00E8\u00EC\u00F2\u00F9 \u00DF\u00E6\u00F8 \u00ABx\u00BB', changed: false, changes: [] });
    expect(sanitizeText('Societ\u00E0 \u00C0\u00E8\u00EC\u00F2\u00F9 \u00DF\u00E6\u00F8 \u00ABx\u00BB', 'basic_latin').value).toBe('Societa Aeiou ssaeo "x"');
    expect(sanitizeText('\u0141\u00F3d\u017A \u0152uvre', 'latin1').value).toBe('L\u00F3dz OEuvre');
    expect(sanitizeText('\u00A9 \u00AE \u2122', 'basic_latin').value).toBe('(C) (R) TM');
  });

  it('composes a decomposed accent (NFC) and reports it, with offsets into the input as typed', () => {
    expect(sanitizeText('Citta\u0300', 'latin1')).toEqual({ value: 'Citt\u00E0', changed: true, changes: [{ pointer: '', index: 4, original: 'a\u0300', replacement: '\u00E0', code_points: ['U+0061', 'U+0300'], reason: 'normalized' }], issues: [] });
    expect(sanitizeText('Citta\u0300', 'basic_latin')).toMatchObject({ value: 'Citta', changes: [{ index: 4, original: 'a\u0300', replacement: 'a', reason: 'diacritic' }] });
    // Canonical singletons: the Angstrom and Kelvin signs become \u00C5 and K.
    expect(sanitizeText('\u212B \u212A', 'latin1')).toMatchObject({ value: '\u00C5 K', changed: true, changes: [{ index: 0, reason: 'normalized' }, { index: 2, reason: 'normalized' }] });
  });

  it('removes each emoji sequence as one entry', () => {
    const family = '\u{1F468}\u200D\u{1F469}\u200D\u{1F467}';
    const flag = '\u{1F1EE}\u{1F1F9}';
    const thumb = '\u{1F44D}\u{1F3FD}';
    const heart = '\u2764\uFE0F';
    const result = sanitizeText(`a${family}${flag}${thumb}${heart}b`, 'latin1');
    expect(result.value).toBe('ab');
    expect(result.changes.map(change => [change.original, change.reason])).toEqual([[family, 'emoji'], [flag, 'emoji'], [thumb, 'emoji'], [heart, 'emoji']]);
    expect(sanitizeText('1\uFE0F\u20E3', 'latin1')).toMatchObject({ value: '1', changes: [{ reason: 'emoji' }] });
  });

  it('turns line breaks and tabs into spaces, strips controls and invisible characters, trims and collapses', () => {
    const result = sanitizeText('  riga uno\r\nriga\t\tdue\u0007\u200B  ', causale);
    expect(result.value).toBe('riga uno riga due');
    expect(result.changes.map(change => [change.original, change.reason])).toEqual([
      ['  ', 'whitespace'], ['\r\n', 'space'], ['\t', 'space'], ['\t', 'whitespace'], ['\u0007', 'control'], ['\u200B', 'invisible'], ['  ', 'whitespace'],
    ]);
  });

  it('removes letters with no Latin equivalent only after confirmation, and says when the field is now empty', () => {
    const result = sanitizeText('\u0418\u0432\u0430\u043D', denominazione);
    expect(result.value).toBe('');
    expect(result.changes.every(change => change.reason === 'unmappable')).toBe(true);
    expect(result.issues).toEqual([
      { pointer: '', code: 'text_unmappable', element: 'Denominazione', code_points: ['U+0418', 'U+0432', 'U+0430', 'U+043D'] },
      { pointer: '', code: 'text_empty', element: 'Denominazione' },
    ]);
    expect(sanitizeText('\u0418\u0432\u0430\u043D', denominazione, { allow_unmappable: true }).issues).toEqual([{ pointer: '', code: 'text_empty', element: 'Denominazione' }]);
  });

  it.each([
    ['Cyrillic', '\u041E\u041E\u041E \u0420\u043E\u043C\u0430\u0448\u043A\u0430 Trading', 'Trading'],
    ['Greek', '\u0391\u03B8\u03AE\u03BD\u03B1 Travel', 'Travel'],
    ['CJK', '\u5317\u4EAC Trading', 'Trading'],
  ])('flags %s text that would lose its letters', (_name, input, projected) => {
    const result = sanitizeText(input, denominazione);
    expect(result.value).toBe(projected);
    expect(result.issues.map(issue => issue.code)).toEqual(['text_unmappable']);
    expect(sanitizeText(input, denominazione, { allow_unmappable: true }).issues).toEqual([]);
  });
});

describe('sanitizeText: lengths and identifiers', () => {
  it('never truncates text without confirmation', () => {
    const long = `${'A'.repeat(79)}\u20AC`;
    const result = sanitizeText(long, denominazione);
    expect(result.value).toBe(`${'A'.repeat(79)}EUR`);
    expect(result.issues).toEqual([{ pointer: '', code: 'text_too_long', element: 'Denominazione', max_length: 80, length: 82, expanded: true }]);
    expect(sanitizeText('A'.repeat(81), denominazione).issues).toEqual([{ pointer: '', code: 'text_too_long', element: 'Denominazione', max_length: 80, length: 81 }]);
  });

  it('truncates text only when asked, with a report entry, and never leaves a trailing space', () => {
    const result = sanitizeText(`${'A'.repeat(79)} BCD`, denominazione, { truncate: true });
    expect(result.value).toBe('A'.repeat(79));
    expect(result.issues).toEqual([]);
    expect(result.changes).toEqual([{ pointer: '', index: 79, original: ' BCD', replacement: '', code_points: ['U+0020', 'U+0042', 'U+0043', 'U+0044'], reason: 'truncated' }]);
  });

  it('cuts at a grapheme boundary and reports the cut as an offset into the input', () => {
    const input = '\u20AC\u20AC\u20ACAAAAAAAAAA';
    const result = sanitizeText(input, { element: 'Test', charset: 'latin1', max_length: 12 }, { truncate: true });
    expect(result.value).toBe('EUREUREURAAA');
    const cut = result.changes.at(-1)!;
    expect(cut).toMatchObject({ index: 6, original: 'AAAAAAA', reason: 'truncated' });
    expect(input.slice(cut.index)).toBe(cut.original);
    // A replacement is never split: EUR does not become EU.
    expect(sanitizeText('AAAAAAAAAA\u20AC', { element: 'Test', charset: 'latin1', max_length: 12 }, { truncate: true }).value).toBe('AAAAAAAAAA');
    // Changes past the cut are folded into the truncated entry.
    expect(sanitizeText(`${'A'.repeat(10)} \u2019x\u2019`, { element: 'Test', charset: 'latin1', max_length: 10 }, { truncate: true }).changes).toEqual([
      { pointer: '', index: 10, original: ' \u2019x\u2019', replacement: '', code_points: ['U+0020', 'U+2019', 'U+0078', 'U+2019'], reason: 'truncated' },
    ]);
  });

  describe.each([
    ['Numero', numero, 'FV-1/2026'],
    ['NumeroREA', numero_rea, 'RM-1234567'],
    ['IdCodice', id_codice, 'DE123456789'],
  ] as const)('never alters or truncates identifiers: %s', (element, spec, valid) => {
    it.each([false, true])('truncate: %s', truncate => {
      const tooLong = `${valid}${'0'.repeat(spec.max_length)}`;
      expect(sanitizeText(tooLong, spec, { truncate })).toEqual({ value: tooLong, changed: false, changes: [], issues: [{ pointer: '', code: 'identifier_too_long', element, max_length: spec.max_length, length: tooLong.length }] });
      const typographic = `${valid}\u2013\u00E9`;
      expect(sanitizeText(typographic, spec, { truncate })).toEqual({ value: typographic, changed: false, changes: [], issues: [{ pointer: '', code: 'identifier_invalid_characters', element }] });
      expect(sanitizeText(valid, spec, { truncate })).toEqual({ value: valid, changed: false, changes: [], issues: [] });
      for (const blank of ['', ' ', '  ']) expect(sanitizeText(blank, spec, { truncate }).issues, JSON.stringify(blank)).toEqual([{ pointer: '', code: 'text_empty', element }]);
    });
  });

  it('stays fast on long hostile input', () => {
    const started = performance.now();
    const result = sanitizeText(`a${' '.repeat(50_000)}\u{1F600}`.repeat(4), FATTURAPA_TEXT_FIELDS.descrizione);
    expect(result.value).toBe('a a a a');
    expect(result.changes).toHaveLength(8);
    expect(performance.now() - started).toBeLessThan(2000);
  });

  it('reports a value shorter than the element allows', () => {
    expect(sanitizeText('D', titolo).issues).toEqual([{ pointer: '', code: 'text_too_short', element: 'Titolo', min_length: 2, length: 1 }]);
    expect(sanitizeText('Dott.', titolo).issues).toEqual([]);
  });
});

describe('sanitizeText properties', () => {
  const tricky = fc.constantFrom('\u2019', '\u201C', '\u20AC', '\u2013', '\u00A0', '\u{1F600}', ' ', '  ', 'a', 'Z', '7', '\u00E9', 'e\u0301', '\t', '\r\n', '\u200D', '\u{1F468}\u200D\u{1F469}', '\u0141', '\u0301', '\u0000', '\uD800', '\u00AD', '\u0418', '\uFB01', '\u00DF');
  const inputs = fc.oneof(fc.string({ unit: 'binary', maxLength: 60 }), fc.string({ unit: 'grapheme', maxLength: 30 }), fc.string({ unit: tricky, maxLength: 40 }));
  const charsets = fc.constantFrom<SanitizeCharset>('latin1', 'basic_latin');

  it('is idempotent and always lands in the charset', () => {
    fc.assert(fc.property(inputs, charsets, fc.boolean(), (input, charset, truncate) => {
      const spec = { element: 'Test', charset, max_length: 25 };
      const once = sanitizeText(input, spec, { truncate });
      const twice = sanitizeText(once.value, spec, { truncate });
      expect(twice.value).toBe(once.value);
      expect(twice.changes).toEqual([]);
      expect(isSanitized(once.value, spec)).toBe(true);
      expect(once.value).toMatch(charset === 'latin1' ? LATIN1_TEXT : BASIC_TEXT);
      expect(once.value).toBe(once.value.trim());
      expect(once.value).not.toContain('  ');
      if (truncate) expect(once.value.length).toBeLessThanOrEqual(25);
    }), { numRuns: 500 });
  });

  it('points every change at the input as typed, truncation included, and reports a change exactly when the value changes', () => {
    fc.assert(fc.property(inputs, charsets, fc.boolean(), (input, charset, truncate) => {
      const result = sanitizeText(input, { element: 'Test', charset, max_length: 25 }, { truncate });
      for (const change of result.changes) {
        expect(change.index).toBeLessThanOrEqual(input.length);
        expect(input.slice(change.index, change.index + change.original.length)).toBe(change.original);
        expect(change.code_points.length).toBe(Array.from(change.original).length);
      }
      expect(result.changed).toBe(result.value !== input);
      expect(result.changed).toBe(result.changes.length > 0);
    }), { numRuns: 500 });
  });
});
