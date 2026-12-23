export type Term = { kind: 'keep' | 'fixed' | 'ongoing'; wall: string; confirmed: boolean };
export const initialTerm = (current?: string): Term => ({ kind: current ? 'keep' : 'ongoing', wall: '', confirmed: false });

/** A datetime-local field records the Rome wall clock regardless of the operator's browser zone.
 * Round-trip each possible nearby offset to reject gaps and ambiguous times at the DST boundary.
 */
export function romeInstant(wall: string) {
  if (!/^\d{4}-\d\d-\d\dT\d\d:\d\d$/.test(wall)) return;
  const nominal = Date.parse(wall + ':00Z');
  if (!Number.isFinite(nominal)) return;
  const formatter = new Intl.DateTimeFormat('en-GB', {
    timeZone: 'Europe/Rome', year: 'numeric', month: '2-digit', day: '2-digit',
    hour: '2-digit', minute: '2-digit', hourCycle: 'h23',
  });
  const matches = [0, 1, 2, 3].map(offset => nominal - offset * 3_600_000)
    .filter(candidate => {
      const parts = Object.fromEntries(formatter.formatToParts(candidate).map(part => [part.type, part.value]));
      return `${parts.year}-${parts.month}-${parts.day}T${parts.hour}:${parts.minute}` === wall;
    });
  return matches.length === 1 ? new Date(matches[0]!).toISOString() : undefined;
}

export function termDecision(term: Term, previous: string | undefined, privileged: boolean, cutoff: number) {
  const end = term.kind === 'keep' ? previous : term.kind === 'fixed' ? romeInstant(term.wall) : undefined;
  const problem = term.kind === 'ongoing' ? null : privileged ? 'manager' :
    !end ? 'invalid' : Date.parse(end) <= cutoff ? (term.kind === 'keep' ? 'renew' : 'past') : null;
  const confirm = !!previous && term.kind === 'ongoing';
  const refused = !!problem || (confirm && !term.confirmed);
  return { end, problem, confirm, refused } as const;
}
