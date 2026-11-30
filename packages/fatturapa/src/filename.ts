/**
 * FatturaPA file names (FISC-11, plan §3.7): `<IdPaese><IdFiscale>_<progressivo>.<ext>`.
 *
 * - IdFiscale is 11 to 16 characters for IT and 2 to 28 otherwise; the progressivo is 1 to 5 characters
 *   from `[a-zA-Z0-9]`; the extension is `.xml`, `.xml.p7m` or `.zip` [V: Allegato A 1.10 §1.2.2]. A
 *   name that breaks this is refused by SdI with 00001, and any name ever sent before with 00002.
 * - For client-named channels (manual, PEC) the 5 characters are **allocated randomly**, never derived
 *   from the invoice number, and guarded by a conditional put on `FNAME#<prefix>#<chars>` (the storage
 *   port arrives with PR-14; `FileNameRegistry` is its interface). Names are never reused, also after a
 *   rejection. The user may fix the first character, to keep OpenFatture's names apart from those of
 *   other tools they use with the same codice fiscale.
 * - The guard key is case-folded, so two allocated names never differ only in letter case: whether SdI
 *   compares names case-sensitively is not documented, and the space stays above 60 million names.
 * - For Aruba, Aruba assigns the name (`uploadFileName`): it is stored, never invented here.
 */

export const FILE_NAME_ALPHABET = '0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz';
export const PROGRESSIVO_LENGTH = 5;
export const FILE_NAME_SOURCE_URL = 'https://www.agenziaentrate.gov.it/portale/documents/d/guest/allegato-a-specifiche-tecniche-vers-1-10_';

export type FileNameExtension = 'xml' | 'xml.p7m' | 'zip';
export type FileNameFailure = 'format' | 'country' | 'identifier_length' | 'progressivo' | 'extension';

export type ParsedFileName =
  | { readonly valid: true; readonly country: string; readonly id: string; readonly progressivo: string; readonly extension: FileNameExtension }
  | { readonly valid: false; readonly reason: FileNameFailure };

/** Checks a file name against the SdI naming rules (00001). The identifier is not checked for existence, as SdI does not. */
export function parseFileName(name: string): ParsedFileName {
  const match = /^([A-Za-z]{2})([A-Za-z0-9]+)_([^.]+)\.(.+)$/.exec(name);
  if (!match) return { valid: false, reason: 'format' };
  const [, country, id, progressivo, extension] = match as unknown as [string, string, string, string, string];
  if (!/^[A-Z]{2}$/.test(country)) return { valid: false, reason: 'country' };
  if (country === 'IT' ? id.length < 11 || id.length > 16 : id.length < 2 || id.length > 28) return { valid: false, reason: 'identifier_length' };
  if (!/^[A-Za-z0-9]{1,5}$/.test(progressivo)) return { valid: false, reason: 'progressivo' };
  if (extension !== 'xml' && extension !== 'xml.p7m' && extension !== 'zip') return { valid: false, reason: 'extension' };
  return { valid: true, country, id, progressivo, extension };
}

/** `IT` plus the transmitter's codice fiscale (or other identifier). */
export function fileNamePrefix(transmitter: { readonly country: string; readonly id: string }): string {
  const prefix = `${transmitter.country}${transmitter.id}`;
  if (!parseFileName(`${prefix}_0.xml`).valid) throw new RangeError('Invalid transmitter identifier for a file name');
  return prefix;
}

/** The guard item key that reserves a name: case-folded, so names never differ only in case. */
export const fileNameGuardKey = (prefix: string, progressivo: string) => `FNAME#${prefix.toUpperCase()}#${progressivo.toUpperCase()}`;

/** The storage side of the allocator: a conditional put that succeeds once per key (PR-14). */
export interface FileNameRegistry {
  /** Reserves `key`; resolves `false` when it is already taken. */
  reserve(key: string): Promise<boolean>;
}

/** An in-memory registry, for tests, the sandbox and the browser demo. */
export class MemoryFileNameRegistry implements FileNameRegistry {
  readonly keys = new Set<string>();
  async reserve(key: string): Promise<boolean> {
    if (this.keys.has(key)) return false;
    this.keys.add(key);
    return true;
  }
}

/** A source of uniform random integers in `[0, max)`; defaults to `crypto.getRandomValues` with rejection sampling. */
export type RandomInt = (max: number) => number;
const UINT32 = 2 ** 32;
/** Uniform in `[0, max)` for any integer `max` from 1 to 2^32: a 32-bit draw, rejecting the biased tail. */
export const cryptoRandomInt: RandomInt = max => {
  if (!Number.isInteger(max) || max < 1 || max > UINT32) throw new RangeError('max must be an integer from 1 to 2^32');
  const limit = UINT32 - (UINT32 % max);
  const word = new Uint32Array(1);
  do globalThis.crypto.getRandomValues(word); while (word[0]! >= limit);
  return word[0]! % max;
};

export interface AllocateFileNameOptions {
  readonly transmitter: { readonly country: string; readonly id: string };
  readonly registry: FileNameRegistry;
  /** The first character, fixed by the user (Impostazioni → Invio). */
  readonly first_character?: string;
  readonly extension?: FileNameExtension;
  readonly random?: RandomInt;
  /** Attempts before giving up (each attempt is one conditional put). */
  readonly max_attempts?: number;
}

export interface AllocatedFileName {
  readonly file_name: string;
  readonly progressivo: string;
  readonly guard_key: string;
}

export class FileNameExhaustedError extends Error {
  constructor(readonly attempts: number) {
    super(`No free file name after ${attempts} attempts`);
    this.name = 'FileNameExhaustedError';
  }
}

/** Allocates a never-used file name: random characters, reserved through the registry. */
export async function allocateFileName(options: AllocateFileNameOptions): Promise<AllocatedFileName> {
  const prefix = fileNamePrefix(options.transmitter);
  const first = options.first_character;
  if (first !== undefined && !/^[A-Za-z0-9]$/.test(first)) throw new RangeError('The first character must be a letter or a digit');
  const random = options.random ?? cryptoRandomInt;
  const attempts = options.max_attempts ?? 8;
  for (let attempt = 0; attempt < attempts; attempt++) {
    let progressivo = first ?? '';
    while (progressivo.length < PROGRESSIVO_LENGTH) progressivo += FILE_NAME_ALPHABET[random(FILE_NAME_ALPHABET.length)]!;
    const guard_key = fileNameGuardKey(prefix, progressivo);
    if (await options.registry.reserve(guard_key)) return { file_name: `${prefix}_${progressivo}.${options.extension ?? 'xml'}`, progressivo, guard_key };
  }
  throw new FileNameExhaustedError(attempts);
}
