import fc from 'fast-check';
import { describe, expect, it } from 'vitest';
import { FATTURAPA_TEXT_FIELDS, isSanitized, sanitizeText, type SanitizeCharset } from '../src/index.js';

const LATIN1_TEXT = /^[\x20-\x7E\xA1-\xAC\xAE-\xFF]*$/;
const BASIC_TEXT = /^[\x20-\x7E]*$/;
const { denominazione, numero, titolo, causale } = FATTURAPA_TEXT_FIELDS;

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

  it('treats a decomposed accent like the precomposed letter (NFC)', () => {
    expect(sanitizeText('Citta\u0300', 'latin1')).toMatchObject({ value: 'Citt\u00E0', changes: [] });
    expect(sanitizeText('Citta\u0300', 'basic_latin')).toMatchObject({ value: 'Citta', changes: [{ original: '\u00E0', replacement: 'a', reason: 'diacritic' }] });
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

  it('removes letters with no Latin equivalent, and says the field is now empty', () => {
    const result = sanitizeText('\u0418\u0432\u0430\u043D', denominazione);
    expect(result.value).toBe('');
    expect(result.changes.every(change => change.reason === 'unmappable')).toBe(true);
    expect(result.issues).toEqual([{ pointer: '', code: 'text_empty', element: 'Denominazione' }]);
  });
});

describe('sanitizeText: lengths and identifiers', () => {
  it('never truncates text without confirmation', () => {
    const long = `${'A'.repeat(79)}\u20AC`;
    const result = sanitizeText(long, denominazione);
    expect(result.value).toBe(`${'A'.repeat(79)}EUR`);
    expect(result.issues).toEqual([{ pointer: '', code: 'text_too_long', element: 'Denominazione', max_length: 80, length: 82 }]);
  });

  it('truncates text only when asked, with a report entry, and never leaves a trailing space', () => {
    const result = sanitizeText(`${'A'.repeat(79)} BCD`, denominazione, { truncate: true });
    expect(result.value).toBe('A'.repeat(79));
    expect(result.issues).toEqual([]);
    expect(result.changes).toEqual([{ pointer: '', index: 79, original: ' BCD', replacement: '', code_points: [], reason: 'truncated' }]);
  });

  it('never alters or truncates identifiers', () => {
    const tooLong = 'FV-2026/0000000000001';
    for (const truncate of [false, true]) {
      expect(sanitizeText(tooLong, numero, { truncate })).toEqual({ value: tooLong, changed: false, changes: [], issues: [{ pointer: '', code: 'identifier_too_long', element: 'Numero', max_length: 20, length: 21 }] });
    }
    expect(sanitizeText('FV\u20131', numero)).toMatchObject({ value: 'FV\u20131', changes: [], issues: [{ code: 'identifier_invalid_characters' }] });
    expect(sanitizeText('FV-1/2026', numero)).toEqual({ value: 'FV-1/2026', changed: false, changes: [], issues: [] });
    expect(sanitizeText(' ', FATTURAPA_TEXT_FIELDS.id_codice).issues).toEqual([]);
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

  it('points every change at the original text, and reports a change whenever the visible text changes', () => {
    fc.assert(fc.property(inputs, charsets, (input, charset) => {
      const source = input.normalize('NFC');
      const result = sanitizeText(input, charset);
      for (const change of result.changes) expect(source.slice(change.index, change.index + change.original.length)).toBe(change.original);
      if (result.value !== source) expect(result.changes.length).toBeGreaterThan(0);
    }), { numRuns: 500 });
  });
});
