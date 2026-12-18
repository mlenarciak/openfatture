/**
 * The local journal of every SdI TEST attempt (JSON lines, mode 0600, directory 0700). It is the registry that
 * keeps file names unique (SdI refuses a reused name with 00002, also after a rejection): a name is burned when its
 * attempt line is written, before any byte leaves, so a crash or an unknown outcome never frees it. Lines hold
 * metadata only: no key, certificate, path or invoice XML.
 */
import { randomUUID } from 'node:crypto';
import { closeSync, constants, fstatSync, fsyncSync, lstatSync, mkdirSync, openSync, readFileSync, writeSync, type Stats } from 'node:fs';
import { homedir } from 'node:os';
import path from 'node:path';

export const DEFAULT_JOURNAL = path.join(process.env.XDG_DATA_HOME || path.join(homedir(), '.local', 'share'), 'openfatture', 'sdi-test', 'journal.jsonl');
/** The SdI TEST daily limit of the channel (Sistema di Accreditamento, Test di interoperabilità). */
export const DAILY_LIMIT = 2000;

export interface AttemptEntry { readonly scenario: string; readonly file_name: string; readonly sha256: string; readonly bytes: number; readonly recipient_code?: string; readonly invoice_sdi?: string; readonly endpoint: string; readonly encoding: string }
export interface ResultEntry {
  readonly outcome: 'accepted' | 'refused' | 'fault' | 'http_error' | 'not_sent' | 'unknown';
  readonly http_status?: number; readonly identificativo_sdi?: string; readonly data_ora_ricezione?: string; readonly errore?: string;
  readonly esito?: 'ES00' | 'ES01' | 'ES02'; readonly scarto?: 'EN00' | 'EN01'; readonly scarto_sha256?: string;
  readonly fault?: string; readonly error?: string; readonly tls?: { protocol: string; cipher: string; peer: string; peer_sha256: string };
}
type Line = ({ type: 'attempt' } & AttemptEntry | { type: 'result' } & ResultEntry) & { v: 1; id: string; at: string };

/** Case-folded, like the file-name guard of packages/fatturapa: SdI's case sensitivity is not documented. */
const nameKey = (name: string) => name.toUpperCase();
const romeDay = (iso: string) => new Intl.DateTimeFormat('en-CA', { timeZone: 'Europe/Rome' }).format(new Date(iso));
const mine = (stat: Stats) => typeof process.getuid !== 'function' || stat.uid === process.getuid();

/** The journal and its directory must be the caller's own: nobody else may delete, replace or read the registry. */
function checkFile(stat: Stats): void {
  if (!stat.isFile()) throw new Error('The journal must be a regular file (not a link)');
  if (stat.mode & 0o077 || !mine(stat)) throw new Error('The journal must be yours and not readable by group or others (chmod 600)');
}
/** A real directory of the caller's that nobody else can write (a missing one passes: it is created 0700). */
export function assertPrivateDirectory(directory: string, label: string): void {
  let stat;
  try { stat = lstatSync(directory); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return; throw new Error(`Cannot read the ${label} directory`); }
  if (!stat.isDirectory() || stat.mode & 0o022 || !mine(stat)) throw new Error(`The ${label} directory must be a real directory of yours, writable by you only (chmod 700)`);
}
const checkDirectory = (directory: string) => assertPrivateDirectory(directory, 'journal');

export class Journal {
  private constructor(readonly file: string) {}

  /** Opens (never creates) the journal: a missing file is an empty journal; a symlink, a non-file, broad modes or another owner are refused. */
  static open(file = DEFAULT_JOURNAL): Journal {
    checkDirectory(path.dirname(file));
    let stat;
    try { stat = lstatSync(file); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return new Journal(file); throw new Error('Cannot read the journal'); }
    checkFile(stat);
    return new Journal(file);
  }

  lines(): Line[] {
    let text: string;
    try { text = readFileSync(this.file, 'utf8'); } catch (error) { if ((error as NodeJS.ErrnoException).code === 'ENOENT') return []; throw new Error('Cannot read the journal'); }
    return text.split('\n').filter(line => line.trim()).map((line, index) => {
      try { const parsed = JSON.parse(line) as Line; if (parsed.v === 1 && parsed.id && parsed.at) return parsed; } catch { /* reported below */ }
      throw new Error(`Journal line ${index + 1} is not a journal entry: fix or move the journal before sending`);
    });
  }

  /** True when a file name was ever attempted (any outcome). */
  used(fileName: string): boolean {
    return this.lines().some(line => line.type === 'attempt' && nameKey(line.file_name) === nameKey(fileName));
  }

  attemptsOn(day: string): number {
    return this.lines().filter(line => line.type === 'attempt' && romeDay(line.at) === day).length;
  }

  /**
   * Burns the name and returns the attempt id. Refuses a name already in the journal; two concurrent runs that both
   * append the same name are told apart by re-reading: only the first line for a name may send.
   */
  reserve(entry: AttemptEntry, now = new Date()): string {
    if (this.used(entry.file_name)) throw new Error(`Refused: ${entry.file_name} was already used (SdI would reject it with 00002)`);
    if (this.attemptsOn(romeDay(now.toISOString())) >= DAILY_LIMIT) throw new Error(`Refused: ${DAILY_LIMIT} files already sent today (SdI TEST daily limit)`);
    const id = randomUUID();
    this.append({ v: 1, id, at: now.toISOString(), type: 'attempt', ...entry });
    const first = this.lines().find(line => line.type === 'attempt' && nameKey(line.file_name) === nameKey(entry.file_name));
    if (first?.id !== id) throw new Error(`Refused: ${entry.file_name} was reserved concurrently by another run`);
    return id;
  }

  record(id: string, result: ResultEntry, now = new Date()): void {
    this.append({ v: 1, id, at: now.toISOString(), type: 'result', ...result });
  }

  private append(line: Line): void {
    mkdirSync(path.dirname(this.file), { recursive: true, mode: 0o700 });
    checkDirectory(path.dirname(this.file));
    const fd = openSync(this.file, constants.O_WRONLY | constants.O_APPEND | constants.O_CREAT | constants.O_NOFOLLOW, 0o600);
    try {
      checkFile(fstatSync(fd));
      writeSync(fd, `${JSON.stringify(line)}\n`);
      fsyncSync(fd);
    } finally { closeSync(fd); }
  }
}
