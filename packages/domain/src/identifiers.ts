/**
 * Italian and international identifier checks (plan §3.5 layer L2, `00305`/`00306` checksum only)
 * and a synthetic-identifier generator for fixtures and developer sandboxes.
 *
 * - Partita IVA and the 11-digit codice fiscale of entities: the Luhn-style check digit of
 *   DM 23/12/1976 (art. 35 DPR 633/1972).
 * - 16-character codice fiscale of natural persons: DM 23/12/1976 check character, including
 *   omocodia (digits replaced by `LMNPQRSTUV`).
 * - IBAN: ISO 13616 mod-97, with the Italian/Sammarinese CIN check.
 * - CAP and province: the XSD patterns, plus the list of province codes as advisory data.
 *
 * These checks are syntactic. They never prove that a number is registered: SdI checks the
 * Anagrafe Tributaria at reception (00305/00306), and VIES/IPA lookups are advisory (L2).
 */
import { isCivilDate, type CivilDate } from './civil-date.js';

/** Where each rule comes from. The registry services are the authoritative check; ours is syntactic. */
export const IDENTIFIER_SOURCES = Object.freeze({
  partita_iva: { rule: 'DM 23/12/1976 check digit; art. 35 DPR 633/1972', source_url: 'https://telematici.agenziaentrate.gov.it/VerificaPIVA/Scegli.do?parameter=verificaPiva' },
  codice_fiscale: { rule: 'DM 23/12/1976, sistemi di codificazione dei soggetti da iscrivere nell\'anagrafe tributaria', source_url: 'https://telematici.agenziaentrate.gov.it/VerificaCF/Scegli.do?parameter=verificaCf' },
  iban: { rule: 'ISO 13616-1:2020, mod 97-10 (ISO 7064); CIN of the Italian BBAN', source_url: 'https://www.swift.com/standards/data-standards/iban-international-bank-account-number' },
  cap_province: { rule: 'FatturaPA XSD CAPType and ProvinciaType', source_url: 'https://www.fatturapa.gov.it/export/documenti/fatturapa/v1.4/Schema_VFPR12_v1.2.3.xsd' },
  /** [S] Secondary source for the office codes in use; it only places the synthetic marker, never blocks. */
  synthetic_office: { rule: 'Partita IVA office codes in use: 001–100 (provincial offices), 120, 121, 888, 999', source_url: 'https://it.wikipedia.org/wiki/Partita_IVA' },
});

/** `placeholder`: checksum-valid but never assigned, such as `00000000000` (SdI rejects it with 00305/00306). */
export type IdentifierFailure = 'format' | 'checksum' | 'date' | 'length' | 'placeholder';
export type IdentifierCheck<Extra = {}> =
  | ({ valid: true; normalized: string } & Extra)
  | { valid: false; normalized: string; reason: IdentifierFailure };

const normalize = (value: unknown) => (typeof value === 'string' ? value.replace(/[\s ]/g, '').toUpperCase() : '');

// ---------------------------------------------------------------------------------------------
// Partita IVA / 11-digit codice fiscale
// ---------------------------------------------------------------------------------------------

/** Check digit of an 11-digit Italian number (Partita IVA, entity or provisional codice fiscale). */
export function partitaIvaCheckDigit(first10: string): number {
  if (!/^\d{10}$/.test(first10)) throw new RangeError('Expected 10 digits');
  let sum = 0;
  for (let i = 0; i < 10; i++) {
    let digit = first10.charCodeAt(i) - 48;
    if (i % 2 === 1) { digit *= 2; if (digit > 9) digit -= 9; }
    sum += digit;
  }
  return (10 - (sum % 10)) % 10;
}

/**
 * Validates an Italian Partita IVA (11 digits, no `IT` prefix; spaces are ignored): 7-digit
 * matricola, 3-digit office code, check digit. The matricola `0000000` is never assigned, so the
 * common placeholder `00000000000`, whose check digit happens to be valid, gives `placeholder`.
 */
export function validatePartitaIva(value: unknown): IdentifierCheck {
  const normalized = normalize(value);
  if (!/^\d{11}$/.test(normalized)) return { valid: false, normalized, reason: 'format' };
  if (partitaIvaCheckDigit(normalized.slice(0, 10)) !== normalized.charCodeAt(10) - 48) return { valid: false, normalized, reason: 'checksum' };
  if (normalized.startsWith('0000000')) return { valid: false, normalized, reason: 'placeholder' };
  return { valid: true, normalized };
}
export const isPartitaIva = (value: unknown) => validatePartitaIva(value).valid;

// ---------------------------------------------------------------------------------------------
// Codice fiscale (16-character personal code, or 11-digit entity code)
// ---------------------------------------------------------------------------------------------

/** Check-character values for characters in odd positions (1st, 3rd, …); digits use the A–J values. */
const ODD_VALUES = [1, 0, 5, 7, 9, 13, 15, 17, 19, 21, 2, 4, 18, 20, 11, 3, 6, 8, 12, 14, 16, 10, 22, 25, 24, 23] as const;
const charValue = (c: string) => (c >= '0' && c <= '9' ? c.charCodeAt(0) - 48 : c.charCodeAt(0) - 65);

/** The control character shared by the codice fiscale (on 15 characters) and the Italian IBAN CIN (on 22). */
function controlCharacter(text: string): string {
  let sum = 0;
  for (let i = 0; i < text.length; i++) {
    const value = charValue(text[i]!);
    sum += i % 2 === 0 ? ODD_VALUES[value]! : value;
  }
  return String.fromCharCode(65 + (sum % 26));
}

export function codiceFiscaleCheckCharacter(first15: string): string {
  if (!/^[A-Z0-9]{15}$/.test(first15)) throw new RangeError('Expected 15 uppercase alphanumerics');
  return controlCharacter(first15);
}

/** Omocodia: AdE replaces digits with these letters (0→L … 9→V) to separate identical codes. */
export const OMOCODIA_LETTERS = 'LMNPQRSTUV';
/** Positions (0-based) that hold digits, in the order AdE substitutes them (rightmost first). */
export const OMOCODIA_POSITIONS = [14, 13, 12, 10, 9, 7, 6] as const;
const MONTH_LETTERS = 'ABCDEHLMPRST';
const PERSONAL_CF = /^[A-Z]{6}[0-9LMNPQRSTUV]{2}[ABCDEHLMPRST][0-9LMNPQRSTUV]{2}[A-Z][0-9LMNPQRSTUV]{3}[A-Z]$/;
const DAYS_IN_MONTH = [31, 29, 31, 30, 31, 30, 31, 31, 30, 31, 30, 31] as const; // the century is unknown: allow 29 February

export interface PersonalCodiceFiscale {
  kind: 'person';
  /** Number of digit positions replaced by omocodia letters (0–7). */
  omocodia: number;
  /** The code with omocodia letters turned back into digits (the "base" code, check character recomputed). */
  base: string;
  sex: 'M' | 'F';
  birth: { year_two_digits: string; month: number; day: number };
  /** Belfiore code of the comune (A–M…) or of the foreign state (Z…). */
  belfiore: string;
}
export type CodiceFiscaleCheck = IdentifierCheck<PersonalCodiceFiscale | { kind: 'entity' }>;

function decodeOmocodia(code: string): string {
  const chars = code.split('');
  for (const position of OMOCODIA_POSITIONS) {
    const index = OMOCODIA_LETTERS.indexOf(chars[position]!);
    if (index >= 0) chars[position] = String(index);
  }
  return chars.join('');
}

/**
 * Validates a codice fiscale: the 16-character personal code (with omocodia) or the 11-digit
 * code of an entity or a provisional personal code. Lowercase and spaces are normalised.
 * Any combination of omocodia substitutions is accepted (AdE assigns them right to left, but
 * the registry, not the syntax, is authoritative).
 */
export function validateCodiceFiscale(value: unknown): CodiceFiscaleCheck {
  const normalized = normalize(value);
  if (/^\d{11}$/.test(normalized)) {
    const check = validatePartitaIva(normalized);
    return check.valid ? { valid: true, normalized, kind: 'entity' } : check;
  }
  if (normalized.length !== 16) return { valid: false, normalized, reason: normalized.length === 0 ? 'format' : 'length' };
  if (!PERSONAL_CF.test(normalized)) return { valid: false, normalized, reason: 'format' };
  if (codiceFiscaleCheckCharacter(normalized.slice(0, 15)) !== normalized[15]) return { valid: false, normalized, reason: 'checksum' };
  const decoded = decodeOmocodia(normalized);
  const month = MONTH_LETTERS.indexOf(decoded[8]!) + 1;
  const rawDay = Number(decoded.slice(9, 11));
  const sex = rawDay > 40 ? 'F' : 'M';
  const day = sex === 'F' ? rawDay - 40 : rawDay;
  if (day < 1 || day > DAYS_IN_MONTH[month - 1]!) return { valid: false, normalized, reason: 'date' };
  const omocodia = OMOCODIA_POSITIONS.filter(position => normalized[position] !== decoded[position]).length;
  const base = decoded.slice(0, 15) + codiceFiscaleCheckCharacter(decoded.slice(0, 15));
  return { valid: true, normalized, kind: 'person', omocodia, base, sex, birth: { year_two_digits: decoded.slice(6, 8), month, day }, belfiore: decoded.slice(11, 15) };
}
export const isCodiceFiscale = (value: unknown) => validateCodiceFiscale(value).valid;

// ---------------------------------------------------------------------------------------------
// IBAN
// ---------------------------------------------------------------------------------------------

/**
 * Lengths from the SWIFT IBAN registry for the SEPA countries most invoices use. Other countries
 * are checked by the XSD pattern and mod-97 only, so an outdated table can never reject them.
 */
export const IBAN_LENGTHS: Readonly<Record<string, number>> = Object.freeze({
  AD: 24, AT: 20, BE: 16, BG: 22, CH: 21, CY: 28, CZ: 24, DE: 22, DK: 18, EE: 20, ES: 24, FI: 18, FR: 27,
  GB: 22, GI: 23, GR: 27, HR: 21, HU: 28, IE: 22, IS: 26, IT: 27, LI: 21, LT: 20, LU: 20, LV: 21, MC: 27,
  MT: 31, NL: 18, NO: 15, PL: 28, PT: 25, RO: 24, SE: 24, SI: 19, SK: 24, SM: 27, VA: 22,
});
/** XSD `IBANType`: `[a-zA-Z]{2}[0-9]{2}[a-zA-Z0-9]{11,30}` (validated here after upper-casing). */
const IBAN_PATTERN = /^[A-Z]{2}\d{2}[A-Z0-9]{11,30}$/;
const ITALIAN_BBAN = /^[A-Z]\d{10}[A-Z0-9]{12}$/; // CIN + ABI(5) + CAB(5) + conto(12)

function mod97(text: string): number {
  let remainder = 0;
  for (const char of text) {
    const value = char >= 'A' ? String(char.charCodeAt(0) - 55) : char;
    for (const digit of value) remainder = (remainder * 10 + (digit.charCodeAt(0) - 48)) % 97;
  }
  return remainder;
}

export function ibanCheckDigits(country: string, bban: string): string {
  return String(98 - mod97(`${bban}${country}00`)).padStart(2, '0');
}
/** CIN of an Italian or Sammarinese BBAN, computed on ABI + CAB + account number. */
export function italianCin(abiCabAccount: string): string {
  if (!/^\d{10}[A-Z0-9]{12}$/.test(abiCabAccount)) throw new RangeError('Expected ABI(5) + CAB(5) + 12-character account');
  return controlCharacter(abiCabAccount);
}

/** Validates an IBAN in paper (`IT60 X054 …`) or electronic format; returns the electronic format. */
export function validateIban(value: unknown): IdentifierCheck<{ country: string }> {
  const normalized = normalize(value);
  if (!IBAN_PATTERN.test(normalized)) return { valid: false, normalized, reason: 'format' };
  const country = normalized.slice(0, 2);
  const expected = IBAN_LENGTHS[country];
  if (expected !== undefined && normalized.length !== expected) return { valid: false, normalized, reason: 'length' };
  if (mod97(normalized.slice(4) + normalized.slice(0, 4)) !== 1) return { valid: false, normalized, reason: 'checksum' };
  if (country === 'IT' || country === 'SM') {
    const bban = normalized.slice(4);
    if (!ITALIAN_BBAN.test(bban)) return { valid: false, normalized, reason: 'format' };
    if (italianCin(bban.slice(1)) !== bban[0]) return { valid: false, normalized, reason: 'checksum' };
  }
  return { valid: true, normalized, country };
}
export const isIban = (value: unknown) => validateIban(value).valid;

// ---------------------------------------------------------------------------------------------
// CAP and province
// ---------------------------------------------------------------------------------------------

/** XSD `CAPType`. Foreign addresses use `00000` (the foreign postcode goes in `Indirizzo`). */
export const isCap = (value: unknown): value is string => typeof value === 'string' && /^\d{5}$/.test(value);
/** XSD `ProvinciaType` (pattern only). */
export const isProvinceSyntax = (value: unknown): value is string => typeof value === 'string' && /^[A-Z]{2}$/.test(value);

/**
 * Province and metropolitan-city codes (sigle) in use, plus the Sardinian codes of 2005–2016
 * (`CI`, `OG`, `OT`, `VS`) that still appear on addresses while the regional reorganisation settles.
 * SdI checks only the pattern, so this list is advisory: an unknown code is a warning, never a block.
 */
export const PROVINCE_CODES = Object.freeze([
  'AG', 'AL', 'AN', 'AO', 'AP', 'AQ', 'AR', 'AT', 'AV', 'BA', 'BG', 'BI', 'BL', 'BN', 'BO', 'BR', 'BS', 'BT', 'BZ', 'CA',
  'CB', 'CE', 'CH', 'CL', 'CN', 'CO', 'CR', 'CS', 'CT', 'CZ', 'EN', 'FC', 'FE', 'FG', 'FI', 'FM', 'FR', 'GE', 'GO', 'GR',
  'IM', 'IS', 'KR', 'LC', 'LE', 'LI', 'LO', 'LT', 'LU', 'MB', 'MC', 'ME', 'MI', 'MN', 'MO', 'MS', 'MT', 'NA', 'NO', 'NU',
  'OR', 'PA', 'PC', 'PD', 'PE', 'PG', 'PI', 'PN', 'PO', 'PR', 'PT', 'PU', 'PV', 'PZ', 'RA', 'RC', 'RE', 'RG', 'RI', 'RM',
  'RN', 'RO', 'SA', 'SI', 'SO', 'SP', 'SR', 'SS', 'SU', 'SV', 'TA', 'TE', 'TN', 'TO', 'TP', 'TR', 'TS', 'TV', 'UD', 'VA',
  'VB', 'VC', 'VE', 'VI', 'VR', 'VT', 'VV',
] as const);
export const HISTORICAL_PROVINCE_CODES = Object.freeze(['CI', 'OG', 'OT', 'VS'] as const);
const KNOWN_PROVINCES = new Set<string>([...PROVINCE_CODES, ...HISTORICAL_PROVINCE_CODES]);

export function validateProvince(value: unknown): { valid: boolean; known: boolean } {
  const valid = isProvinceSyntax(value);
  return { valid, known: valid && KNOWN_PROVINCES.has(value) };
}

// ---------------------------------------------------------------------------------------------
// Synthetic identifiers (fixtures and developer sandboxes)
// ---------------------------------------------------------------------------------------------

/** Small deterministic PRNG (mulberry32), so fixtures are reproducible from a seed. */
function mulberry32(seed: number) {
  let state = seed >>> 0;
  return () => {
    state = (state + 0x6d2b79f5) >>> 0;
    let t = state;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

/** Synthetic personal codes always start with the surname code `XXX`, which no real surname produces. */
export const SYNTHETIC_CF_SURNAME = 'XXX';
/**
 * Office code (digits 8–10) of every synthetic Partita IVA and 11-digit codice fiscale. AdE assigns
 * 001–100 (provincial offices), 120, 121, 888 and 999 (`IDENTIFIER_SOURCES.synthetic_office`, [S]),
 * so a number with office `199` is not a registered one and cannot be a real sole trader's.
 * Sandbox magic identifiers must use another code.
 */
export const SYNTHETIC_PIVA_OFFICE = '199';
const CONSONANTS = 'BCDFGHJKLMNPQRSTVWZ';
const SYNTHETIC_BELFIORE = ['A662', 'A944', 'D612', 'D969', 'F205', 'F839', 'G273', 'H501', 'L219', 'L736'] as const;

export interface SyntheticCodiceFiscaleOptions {
  sex?: 'M' | 'F';
  birth_date?: CivilDate;
  /** Apply this many omocodia substitutions, right to left (0–7). */
  omocodia?: number;
}

/** True for a valid Partita IVA (or 11-digit codice fiscale) that carries the synthetic office code. */
export function isSyntheticPartitaIva(value: unknown): boolean {
  const check = validatePartitaIva(value);
  return check.valid && check.normalized.slice(7, 10) === SYNTHETIC_PIVA_OFFICE;
}

/**
 * Deterministic generator of checksum-valid identifiers for tests, docs and developer sandboxes.
 *
 * The values are **synthetic**: they pass every syntactic check, and carry a marker that keeps
 * them apart from registered numbers (office code `SYNTHETIC_PIVA_OFFICE`, surname code
 * `SYNTHETIC_CF_SURNAME`). Synthetic identities stay in test mode; live transmission is gated
 * separately (VAT-ownership verification, plan §4.8).
 */
export function createSyntheticIdentifiers(seed = 1) {
  const random = mulberry32(seed);
  const int = (maxExclusive: number) => Math.floor(random() * maxExclusive);
  const digits = (count: number) => Array.from({ length: count }, () => String(int(10))).join('');
  const pick = <T>(items: readonly T[]) => items[int(items.length)]!;

  const elevenDigits = () => {
    // Matricola 0000001–9999999 (0000000 is a placeholder) + the synthetic office code + check digit.
    const first10 = String(1 + int(9_999_999)).padStart(7, '0') + SYNTHETIC_PIVA_OFFICE;
    return first10 + partitaIvaCheckDigit(first10);
  };

  return {
    partitaIva: elevenDigits,
    entityCodiceFiscale: elevenDigits,
    codiceFiscale(options: SyntheticCodiceFiscaleOptions = {}): string {
      const sex = options.sex ?? (int(2) === 0 ? 'M' : 'F');
      if (options.birth_date !== undefined && !isCivilDate(options.birth_date)) throw new RangeError(`Not a civil date: ${options.birth_date}`);
      const birth = options.birth_date ?? `${1950 + int(56)}-${String(1 + int(12)).padStart(2, '0')}-${String(1 + int(28)).padStart(2, '0')}`;
      const [year, month, day] = birth.split('-');
      const name = Array.from({ length: 3 }, () => pick(CONSONANTS.split(''))).join('');
      const dayCode = String(Number(day) + (sex === 'F' ? 40 : 0)).padStart(2, '0');
      const chars = `${SYNTHETIC_CF_SURNAME}${name}${year!.slice(2)}${MONTH_LETTERS[Number(month) - 1]}${dayCode}${pick(SYNTHETIC_BELFIORE)}`.split('');
      const substitutions = Math.max(0, Math.min(OMOCODIA_POSITIONS.length, options.omocodia ?? 0));
      for (const position of OMOCODIA_POSITIONS.slice(0, substitutions)) chars[position] = OMOCODIA_LETTERS[Number(chars[position])]!;
      const first15 = chars.join('');
      return first15 + codiceFiscaleCheckCharacter(first15);
    },
    /** An Italian IBAN with a valid CIN and check digits. */
    iban(): string {
      const abiCabAccount = digits(22);
      const bban = italianCin(abiCabAccount) + abiCabAccount;
      return `IT${ibanCheckDigits('IT', bban)}${bban}`;
    },
  };
}
