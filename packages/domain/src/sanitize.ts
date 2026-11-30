/**
 * The FatturaPA text sanitiser (plan §3.5 "Sanitiser", §2.1.4 "Sanitiser preview").
 *
 * FatturaPA text elements accept only BasicLatin (`String*Type`: U+0000–U+007F) or BasicLatin plus
 * the Latin-1 Supplement (`String*LatinType`: up to U+00FF). Anything else is rejected by SdI as a
 * schema error (00200), and real input is full of it: typographic quotes, `€`, dashes, NBSP, emoji
 * [R:fatturapa-sdi-rules §5.2; R:forfettario §7.1].
 *
 * `sanitizeText` projects a string onto the field's charset and reports every change:
 * - one change per affected grapheme (`’` → `'`, `€` → `EUR`, `–` → `-`, NBSP → space, an emoji
 *   removed, a decomposed accent composed by NFC), plus one per whitespace run that is trimmed or
 *   collapsed. `changed` is true exactly when there is at least one change;
 * - letters with no Latin equivalent (Cyrillic, Greek, CJK…) are removed with reason `unmappable`
 *   and give a `text_unmappable` issue, unless `{ allow_unmappable: true }` (set after the user
 *   confirmed) accepts the loss;
 * - **it never truncates on its own**: a value that is still too long gives a `text_too_long`
 *   issue, and only `{ truncate: true }` (set after the user confirmed) shortens it, at a grapheme
 *   boundary;
 * - **identifiers are never altered**: an identifier field (Numero, NumeroREA, IdCodice) is
 *   only checked, never projected or truncated.
 *
 * The projection is idempotent: `sanitize(sanitize(x)) = sanitize(x)` (a fast-check property).
 * Change offsets are UTF-16 offsets into the input as given: `input.slice(index, index +
 * original.length) === original` for every change, the truncation included.
 */

export type SanitizeCharset = 'basic_latin' | 'latin1';

/** One FatturaPA text element: its charset and its length limits (XSD 1.2.3). */
export interface TextFieldSpec {
  /** The FatturaPA element name, for messages. */
  readonly element: string;
  readonly charset: SanitizeCharset;
  readonly max_length: number;
  readonly min_length?: number;
  /** Identifiers are checked but never changed, and never truncated. */
  readonly identifier?: boolean;
}

/** Source of the charset and length rules. */
export const SANITIZE_SOURCES = Object.freeze({
  charset: { rule: 'XSD String*Type (\\p{IsBasicLatin}) and String*LatinType (BasicLatin + Latin-1 Supplement); 00200 on violation', source_url: 'https://www.fatturapa.gov.it/export/documenti/fatturapa/v1.4/Schema_VFPR12_v1.2.3.xsd' },
});

/** The FatturaPA text elements OpenFatture fills, with their XSD types. */
export const FATTURAPA_TEXT_FIELDS = Object.freeze({
  denominazione: { element: 'Denominazione', charset: 'latin1', max_length: 80 },
  nome: { element: 'Nome', charset: 'latin1', max_length: 60 },
  cognome: { element: 'Cognome', charset: 'latin1', max_length: 60 },
  titolo: { element: 'Titolo', charset: 'basic_latin', max_length: 10, min_length: 2 },
  indirizzo: { element: 'Indirizzo', charset: 'latin1', max_length: 60 },
  numero_civico: { element: 'NumeroCivico', charset: 'basic_latin', max_length: 8 },
  comune: { element: 'Comune', charset: 'latin1', max_length: 60 },
  descrizione: { element: 'Descrizione', charset: 'latin1', max_length: 1000 },
  /** Repeatable: long notes are split over several Causale elements. */
  causale: { element: 'Causale', charset: 'latin1', max_length: 200 },
  riferimento_normativo: { element: 'RiferimentoNormativo', charset: 'latin1', max_length: 100 },
  numero: { element: 'Numero', charset: 'basic_latin', max_length: 20, identifier: true },
  numero_rea: { element: 'NumeroREA', charset: 'basic_latin', max_length: 20, identifier: true },
  id_codice: { element: 'IdCodice', charset: 'basic_latin', max_length: 28, identifier: true },
} as const satisfies Record<string, TextFieldSpec>);
export type FatturapaTextField = keyof typeof FATTURAPA_TEXT_FIELDS;

/** Why a grapheme changed. */
export type SanitizeReason =
  | 'typography' // quotes, dashes, ellipsis, bullets
  | 'currency' // \u20AC \u2192 EUR
  | 'space' // NBSP and other Unicode spaces, TAB/CR/LF \u2192 space
  | 'whitespace' // a run of spaces trimmed or collapsed
  | 'diacritic' // a letter outside the charset, written without its mark (\u015B \u2192 s)
  | 'compatibility' // a compatibility form (\uFB01 \u2192 fi, fullwidth letters)
  | 'normalized' // a canonical (NFC) composition: e + U+0301 \u2192 \u00E9, U+212B \u2192 \u00C5
  | 'invisible' // zero-width and other format characters, removed
  | 'control' // control characters, removed
  | 'emoji' // removed
  | 'unmappable' // no Latin equivalent, removed: the user should review the field
  | 'truncated'; // cut after the user confirmed

export interface SanitizeChange {
  /** JSON pointer of the field (empty for a bare string). */
  readonly pointer: string;
  /** UTF-16 offset in the input. */
  readonly index: number;
  readonly original: string;
  readonly replacement: string;
  /** The code points of `original`, as `U+2019`. */
  readonly code_points: readonly string[];
  readonly reason: SanitizeReason;
}

export type SanitizeIssueCode = 'text_empty' | 'text_too_long' | 'text_too_short' | 'text_unmappable' | 'identifier_invalid_characters' | 'identifier_too_long';
export interface SanitizeIssue {
  readonly pointer: string;
  readonly code: SanitizeIssueCode;
  readonly element?: string;
  readonly max_length?: number;
  readonly min_length?: number;
  /** The length after sanitising (`text_too_long`, `text_too_short`). */
  readonly length?: number;
  /** `text_too_long`: true when sanitising made the text longer (for example `€` → `EUR`). */
  readonly expanded?: boolean;
  /** `text_unmappable`: the code points that would be removed. */
  readonly code_points?: readonly string[];
}

export interface SanitizeResult {
  readonly value: string;
  readonly changed: boolean;
  readonly changes: readonly SanitizeChange[];
  /** Problems the sanitiser does not fix by itself (length, identifiers, an empty result). */
  readonly issues: readonly SanitizeIssue[];
}

export interface SanitizeOptions {
  readonly pointer?: string;
  /** Cut text that is still too long (never identifiers). Set only after the user confirmed. */
  readonly truncate?: boolean;
  /** Accept the removal of letters with no Latin equivalent. Set only after the user confirmed. */
  readonly allow_unmappable?: boolean;
}

/** Explicit replacements, applied to a single code point that is outside the charset. */
const REPLACEMENTS: Readonly<Record<string, readonly [string, SanitizeReason]>> = {
  '\u2018': ["'", 'typography'], '\u2019': ["'", 'typography'], '\u201A': ["'", 'typography'], '\u201B': ["'", 'typography'],
  '\u2032': ["'", 'typography'], '\u2039': ["'", 'typography'], '\u203A': ["'", 'typography'], '\u02BC': ["'", 'typography'],
  '\u201C': ['"', 'typography'], '\u201D': ['"', 'typography'], '\u201E': ['"', 'typography'], '\u201F': ['"', 'typography'],
  '\u2033': ['"', 'typography'], '\u00AB': ['"', 'typography'], '\u00BB': ['"', 'typography'],
  '\u2010': ['-', 'typography'], '\u2011': ['-', 'typography'], '\u2012': ['-', 'typography'], '\u2013': ['-', 'typography'],
  '\u2014': ['-', 'typography'], '\u2015': ['-', 'typography'], '\u2212': ['-', 'typography'], '\u2043': ['-', 'typography'],
  '\u2022': ['-', 'typography'], '\u2026': ['...', 'typography'], '\u2044': ['/', 'typography'],
  '\u20AC': ['EUR', 'currency'],
  '\u00A9': ['(C)', 'typography'], '\u00AE': ['(R)', 'typography'], '\u2122': ['TM', 'typography'],
  '\u0152': ['OE', 'diacritic'], '\u0153': ['oe', 'diacritic'], '\u0141': ['L', 'diacritic'], '\u0142': ['l', 'diacritic'],
  '\u0110': ['D', 'diacritic'], '\u0111': ['d', 'diacritic'], '\u0126': ['H', 'diacritic'], '\u0127': ['h', 'diacritic'],
  '\u0131': ['i', 'diacritic'], '\u00C6': ['AE', 'diacritic'], '\u00E6': ['ae', 'diacritic'], '\u00D8': ['O', 'diacritic'],
  '\u00F8': ['o', 'diacritic'], '\u00DF': ['ss', 'diacritic'], '\u00DE': ['TH', 'diacritic'], '\u00FE': ['th', 'diacritic'],
  '\u00D0': ['D', 'diacritic'], '\u00F0': ['d', 'diacritic'],
};
/** TAB, LF, VT, FF, CR, NEL, NBSP and the Unicode space separators: all become an ASCII space. */
const SPACE = /^[\t\n\v\f\r\u0085\u00A0\u1680\u2000-\u200A\u2028\u2029\u202F\u205F\u3000]+$/u; // CR LF is one grapheme
const CONTROL = /^[\u0000-\u001F\u007F-\u009F]+$/u;
const FORMAT_OR_MARK = /[\p{M}\p{Cf}]/gu;
const EMOJI = /[\p{Extended_Pictographic}\p{Regional_Indicator}]/u;
const EMOJI_PRESENTATION = /[\uFE0F\u20E3\p{Extended_Pictographic}]/u;

function isAllowedCodeUnit(code: number, charset: SanitizeCharset): boolean {
  if (code >= 0x20 && code <= 0x7e) return true;
  // NBSP and the soft hyphen are Latin-1 but invisible or misleading: they are always projected.
  return charset === 'latin1' && code >= 0xa1 && code <= 0xff && code !== 0xad;
}
const isAllowed = (text: string, charset: SanitizeCharset) => {
  for (let i = 0; i < text.length; i++) if (!isAllowedCodeUnit(text.charCodeAt(i), charset)) return false;
  return true;
};

let segmenter: Intl.Segmenter | undefined;
function graphemes(text: string): Array<{ index: number; segment: string }> {
  segmenter ??= new Intl.Segmenter('und', { granularity: 'grapheme' });
  return Array.from(segmenter.segment(text), ({ index, segment }) => ({ index, segment }));
}

/** Projects one grapheme that is outside the charset. */
function project(grapheme: string, charset: SanitizeCharset): readonly [string, SanitizeReason] {
  const explicit = REPLACEMENTS[grapheme];
  if (explicit && isAllowed(explicit[0], charset)) return explicit;
  if (SPACE.test(grapheme)) return [' ', 'space'];
  if (CONTROL.test(grapheme)) return ['', 'control'];
  const decomposed = grapheme.normalize('NFKD');
  const stripped = decomposed.replace(FORMAT_OR_MARK, '');
  if (stripped !== '' && isAllowed(stripped, charset)) {
    // An emoji presentation (VS16, keycap) of a text character keeps the character.
    const reason = EMOJI_PRESENTATION.test(grapheme) ? 'emoji' : stripped === decomposed ? 'compatibility' : /\p{M}/u.test(decomposed) ? 'diacritic' : 'invisible';
    return [stripped, reason];
  }
  if (EMOJI.test(grapheme)) return ['', 'emoji'];
  if (stripped === '') return ['', 'invisible'];
  return ['', 'unmappable'];
}

const codePoints = (text: string) => Array.from(text, char => `U+${char.codePointAt(0)!.toString(16).toUpperCase().padStart(4, '0')}`);

interface Segment { index: number; original: string; output: string; reason?: SanitizeReason }

function resolveSpec(spec: TextFieldSpec | SanitizeCharset): TextFieldSpec {
  return typeof spec === 'string' ? { element: 'text', charset: spec, max_length: Number.POSITIVE_INFINITY } : spec;
}

function checkIdentifier(input: string, spec: TextFieldSpec, pointer: string): SanitizeResult {
  const issues: SanitizeIssue[] = [];
  if (input.trim().length === 0) issues.push({ pointer, code: 'text_empty', element: spec.element });
  if (!isAllowed(input, spec.charset)) issues.push({ pointer, code: 'identifier_invalid_characters', element: spec.element });
  if (input.length > spec.max_length) issues.push({ pointer, code: 'identifier_too_long', element: spec.element, max_length: spec.max_length, length: input.length });
  return { value: input, changed: false, changes: [], issues };
}

/**
 * Projects `input` onto the charset of `spec` (a FatturaPA field or a bare charset) and reports
 * every change. See the module comment for the rules.
 */
export function sanitizeText(input: string, spec: TextFieldSpec | SanitizeCharset, options: SanitizeOptions = {}): SanitizeResult {
  const field = resolveSpec(spec);
  const pointer = options.pointer ?? '';
  if (field.identifier) return checkIdentifier(input, field, pointer);

  // Each grapheme of the input is put in NFC first; a composition that changes it is reported.
  const segments: Segment[] = graphemes(input).map(({ index, segment }) => {
    const composed = segment.normalize('NFC');
    if (isAllowed(composed, field.charset)) return composed === segment ? { index, original: segment, output: segment } : { index, original: segment, output: composed, reason: 'normalized' };
    const [output, reason] = project(composed, field.charset);
    return { index, original: segment, output, reason };
  });

  // Whitespace: trim, and collapse each run of spaces to one. Removed graphemes do not split a run.
  const visible = segments.filter(segment => segment.output !== '');
  for (let i = 0; i < visible.length;) {
    if (visible[i]!.output !== ' ') { i++; continue; }
    let end = i;
    while (end < visible.length && visible[end]!.output === ' ') end++;
    const interior = i > 0 && end < visible.length;
    for (let k = interior ? i + 1 : i; k < end; k++) { visible[k]!.output = ''; visible[k]!.reason = 'whitespace'; }
    i = end;
  }

  // Truncation (only when asked) cuts at a grapheme boundary and never leaves a trailing space.
  const total = segments.reduce((sum, segment) => sum + segment.output.length, 0);
  let kept = segments.length;
  const truncate = total > field.max_length && options.truncate === true;
  if (truncate) {
    let length = 0;
    kept = 0;
    while (kept < segments.length && length + segments[kept]!.output.length <= field.max_length) length += segments[kept++]!.output.length;
    for (let j = kept; ;) {
      while (j > 0 && segments[j - 1]!.output === '') j--;
      if (j > 0 && segments[j - 1]!.output === ' ') kept = j = j - 1;
      else break;
    }
  }

  const changes: Array<SanitizeChange & { code_points: string[] }> = [];
  const unmappable: string[] = [];
  for (const segment of segments.slice(0, kept)) {
    if (segment.output === segment.original) continue;
    if (segment.reason === 'unmappable') unmappable.push(...codePoints(segment.original));
    const previous = changes[changes.length - 1];
    // Merge adjacent dropped whitespace into one entry (in place, so a long run stays linear).
    if (segment.reason === 'whitespace' && previous?.reason === 'whitespace' && previous.index + previous.original.length === segment.index) {
      changes[changes.length - 1] = { ...previous, original: previous.original + segment.original };
      changes[changes.length - 1]!.code_points.push(...codePoints(segment.original));
      continue;
    }
    changes.push({ pointer, index: segment.index, original: segment.original, replacement: segment.output, code_points: codePoints(segment.original), reason: segment.reason ?? 'whitespace' });
  }
  if (truncate) {
    const index = segments[kept]?.index ?? input.length;
    const original = input.slice(index);
    changes.push({ pointer, index, original, replacement: '', code_points: codePoints(original), reason: 'truncated' });
  }
  const value = segments.slice(0, kept).map(segment => segment.output).join('');

  const issues: SanitizeIssue[] = [];
  if (unmappable.length > 0 && !options.allow_unmappable) issues.push({ pointer, code: 'text_unmappable', element: field.element, code_points: unmappable });
  if (value.length > field.max_length) issues.push({ pointer, code: 'text_too_long', element: field.element, max_length: field.max_length, length: value.length, ...(changes.some(change => change.replacement.length > change.original.length) ? { expanded: true } : {}) });
  if (value.length === 0) issues.push({ pointer, code: 'text_empty', element: field.element });
  else if (field.min_length !== undefined && value.length < field.min_length) issues.push({ pointer, code: 'text_too_short', element: field.element, min_length: field.min_length, length: value.length });
  return { value, changed: value !== input, changes, issues };
}

/** True when `value` already fits the charset of `spec` with no change (the sanitiser's fixed points). */
export function isSanitized(value: string, spec: TextFieldSpec | SanitizeCharset): boolean {
  const result = sanitizeText(value, spec);
  return !result.changed;
}

/** A text field inside an object: its path (`['address', 'street']`) and its FatturaPA element. */
export type SanitizeFieldPath = readonly [path: readonly string[], field: FatturapaTextField];

export interface SanitizedFields<T> {
  readonly value: T;
  /** True exactly when some field changed (then `changes` is not empty). */
  readonly changed: boolean;
  readonly changes: readonly SanitizeChange[];
  readonly issues: readonly SanitizeIssue[];
}

/**
 * Sanitises the text fields of `value` at `fields`, on a copy, with pointers relative to `value`
 * (`/address/street`). Fields that are absent or not strings are skipped; nothing else is touched.
 */
export function sanitizeFields<T>(value: T, fields: readonly SanitizeFieldPath[], options: Omit<SanitizeOptions, 'pointer'> = {}): SanitizedFields<T> {
  const copy = structuredClone(value) as Record<string, unknown>;
  const changes: SanitizeChange[] = [];
  const issues: SanitizeIssue[] = [];
  let changed = false;
  for (const [path, field] of fields) {
    const parent = path.slice(0, -1).reduce<Record<string, unknown> | undefined>((node, key) => {
      const next = node?.[key];
      return typeof next === 'object' && next !== null ? next as Record<string, unknown> : undefined;
    }, copy);
    const key = path[path.length - 1]!;
    const current = parent?.[key];
    if (typeof current !== 'string') continue;
    const result = sanitizeText(current, FATTURAPA_TEXT_FIELDS[field], { ...options, pointer: `/${path.join('/')}` });
    parent![key] = result.value;
    changed ||= result.changed;
    changes.push(...result.changes);
    issues.push(...result.issues);
  }
  return { value: copy as T, changed, changes, issues };
}
