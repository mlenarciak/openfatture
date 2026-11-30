/**
 * The SdI TEST peer pin list, shared by the receiver (`SDI_TEST_PEER_SHA256`) and the infrastructure
 * (`sdiTestPeerSha256` context), so a pin rotation is a configuration change with an overlap window.
 *
 *   list        = entry *( "," entry )      ; 1 to MAX_PEER_PINS entries; no empty entry; no repeated fingerprint
 *   entry       = fingerprint [ "@" notAfter ]
 *   fingerprint = SHA-256 of the DER leaf: 64 hex digits, any case, optional ':' byte separators
 *   notAfter    = YYYY-MM-DDTHH:MM:SSZ      ; UTC, second precision like an X.509 notAfter
 *
 * Whitespace around an entry is ignored. Every fingerprint is matched exactly; an entry past its `notAfter` no
 * longer authorizes its certificate. The certificate's own validity dates are always checked as well.
 * Messages name the setting and the entry position, never the configured value.
 */
export const MAX_PEER_PINS = 4;

export interface PeerPin {
  /** Lowercase hex SHA-256 fingerprint of the peer's DER certificate. */
  sha256: string;
  /** Optional last instant (inclusive) at which this pin is accepted. */
  notAfter?: Date;
}

const INSTANT = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}Z$/;
// Separate messages for the two halves of an entry, so an operator can tell which one is wrong without the value.
const FINGERPRINT_FORMAT = 'the fingerprint must be 64 hex digits (the SHA-256 of the DER certificate, optional \':\' separators)';
const NOT_AFTER_FORMAT = 'notAfter must be YYYY-MM-DDTHH:MM:SSZ (UTC, whole seconds, no milliseconds or offset)';

/** Splits a raw comma-separated list. A blank value is the empty list; empty entries are kept so parsing rejects them. */
export function splitPeerPinList(value: string): string[] {
  return value.trim() === '' ? [] : value.split(',').map(entry => entry.trim());
}

/** Parses and validates a pin list; throws on a malformed, oversized or ambiguous list. */
export function parsePeerPins(entries: readonly string[], setting: string): PeerPin[] {
  if (entries.length > MAX_PEER_PINS) throw new Error(`${setting} accepts at most ${MAX_PEER_PINS} fingerprints`);
  const pins = entries.map((entry, index) => {
    const at = entry.indexOf('@');
    const sha256 = (at < 0 ? entry : entry.slice(0, at)).trim().replaceAll(':', '').toLowerCase();
    const instant = at < 0 ? undefined : entry.slice(at + 1).trim();
    if (!/^[a-f0-9]{64}$/.test(sha256)) throw new Error(`${setting} entry ${index + 1}: ${FINGERPRINT_FORMAT}`);
    if (instant === undefined) return { sha256 };
    const notAfter = new Date(instant);
    // The round trip rejects impossible calendar dates (2026-02-30) that Date would otherwise roll over.
    if (!INSTANT.test(instant) || Number.isNaN(notAfter.getTime()) || notAfter.toISOString() !== instant.replace('Z', '.000Z')) {
      throw new Error(`${setting} entry ${index + 1}: ${NOT_AFTER_FORMAT}`);
    }
    return { sha256, notAfter };
  });
  if (new Set(pins.map(pin => pin.sha256)).size !== pins.length) throw new Error(`${setting} lists the same fingerprint more than once`);
  return pins;
}

/** Canonical form: a single pin without `notAfter` serializes to its bare lowercase fingerprint. */
export function formatPeerPin(pin: PeerPin): string {
  return pin.notAfter ? `${pin.sha256}@${pin.notAfter.toISOString().replace('.000Z', 'Z')}` : pin.sha256;
}

/** True when the pin authorizes a peer at `time` (milliseconds since the epoch). */
export function peerPinActive(pin: PeerPin, time: number): boolean {
  return !pin.notAfter || time <= pin.notAfter.getTime();
}

export interface PeerPinSummary {
  entries: number;
  /** Entries that authorize their certificate at the given time. */
  active: number;
  /** 1-based positions of the entries already past their `notAfter`. */
  expiredEntries: number[];
  /** Earliest and latest `notAfter` among the active entries (absent when no active entry has one). */
  earliestNotAfter?: string;
  latestNotAfter?: string;
}

/** A non-secret summary of a pin list at `time`: positions and instants only, never a fingerprint. */
export function summarizePeerPins(pins: readonly PeerPin[], time: number): PeerPinSummary {
  const active = pins.filter(pin => peerPinActive(pin, time));
  const bounds = active.flatMap(pin => pin.notAfter ? [pin.notAfter.getTime()] : []).sort((a, b) => a - b);
  const instant = (value: number | undefined) => value === undefined ? undefined : new Date(value).toISOString().replace('.000Z', 'Z');
  return {
    entries: pins.length, active: active.length,
    expiredEntries: pins.flatMap((pin, index) => peerPinActive(pin, time) ? [] : [index + 1]),
    ...(bounds.length ? { earliestNotAfter: instant(bounds[0]), latestNotAfter: instant(bounds.at(-1)) } : {}),
  };
}
