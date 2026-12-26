import { useEffect, useMemo, useRef, useSyncExternalStore } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import type { Me } from './rights';

/** Browser projection only. The API independently enforces the authoritative UTC instant. */
export function deadlineClock(deadlines: string[]) {
  const values = deadlines.map(Date.parse).filter(Number.isFinite).sort((a, b) => a - b);
  const read = () => {
    const now = Date.now();
    for (let i = values.length - 1; i >= 0; i--) if (values[i]! <= now) return values[i]!;
    return 0;
  };
  function subscribe(onChange: () => void) {
    if (!values.length) return () => {};
    let id: ReturnType<typeof setTimeout> | undefined;
    function schedule() {
      clearTimeout(id);
      const now = Date.now();
      const next = values.find(value => value > now);
      if (next) id = setTimeout(tick, Math.min(next - now, 2_000_000_000));
    }
    function tick() {
      schedule();
      onChange();
    }
    schedule();
    window.addEventListener('pageshow', tick);
    document.addEventListener('visibilitychange', tick);
    return () => {
      clearTimeout(id);
      window.removeEventListener('pageshow', tick);
      document.removeEventListener('visibilitychange', tick);
    };
  }
  return { read, subscribe };
}

/** Return a stable snapshot until one of the watched boundaries is reached. */
export function useDeadline(values: (string | undefined)[]) {
  const key = values.filter(Boolean).join(',');
  const { read, subscribe } = useMemo(() => deadlineClock(key ? key.split(',') : []), [key]);
  return useSyncExternalStore(subscribe, read, read);
}

export function remainingAccess(me: Me, cutoff: number): Me {
  if (!me.memberships) return me;
  const companies = me.memberships.companies.filter(company =>
    !company.access_expires_at || Date.parse(company.access_expires_at) > cutoff);
  if (companies.length === me.memberships.companies.length) return me;
  return { ...me, memberships: { ...me.memberships, companies } };
}

/** Unmount a lapsed workspace before the next network poll, even offline. Purge only affected caches. */
export function useCompanyTerms(me?: Me) {
  const cache = useQueryClient();
  const cutoff = useDeadline(me?.memberships?.companies.map(company => company.access_expires_at) ?? []);
  const visible = useMemo(() => me && remainingAccess(me, cutoff), [me, cutoff]);
  const previous = useRef<string[]>([]);
  useEffect(() => {
    if (!visible || !me) return;
    const ids = (visible.memberships?.companies ?? []).map(company => company.id);
    const lost = new Set([...previous.current, ...(me.memberships?.companies ?? []).map(company => company.id)]);
    for (const id of ids) lost.delete(id);
    for (const id of lost) cache.removeQueries({ queryKey: ['v1', id] });
    previous.current = ids;
    // Remove lapsed entries even when the network is down. Never overwrite a fresher response.
    if (visible !== me) cache.setQueryData<Me>(['v1', 'me'], current => current === me ? visible : undefined);
  }, [cache, me, visible]);
  return visible;
}
