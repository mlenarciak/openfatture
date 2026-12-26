import { useQuery } from '@tanstack/react-query';
import { unwrap } from '@/api/v1-client';
import type { components } from '@/api/v1-schema';
import { LocalizedError, ROME_TIME_ZONE } from '@/i18n';
import { useBilling } from './billing';

export const DEFAULT_SERIES_CODE = 'FV';
export const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone: ROME_TIME_ZONE }).format(new Date());
type Series = components['schemas']['NumberingSeries'];
export function useSeries(company: string, year: number, enabled = true) {
  const { keys, api, check } = useBilling(company);
  return useQuery({
    enabled, staleTime: 0, refetchOnWindowFocus: false,
    queryKey: [...keys.series(company), year],
    queryFn: async ({ signal }) => {
      const result: Series[] = [];
      const seen = new Set<string>();
      let cursor: string | undefined;
      do {
        const page = await unwrap(api.GET('/v1/numbering_series', { signal, params: { query: { year, limit: 100, cursor } } }));
        if (page.has_more && (!page.next_cursor || seen.has(page.next_cursor))) throw new LocalizedError('direct.changed');
        if (page.next_cursor) seen.add(page.next_cursor);
        for (const item of page.data) {
          if (check(item).year !== year || (item.numbering_authority === 'erp' && (item.livemode || item.is_default)) ||
              (item.numbering_authority !== undefined && !['openfatture', 'erp'].includes(item.numbering_authority)) || result.some(row => row.code === item.code || row.id === item.id || row.is_default && item.is_default)) {
            throw new LocalizedError('direct.changed');
          }
          result.push(item);
        }
        cursor = page.has_more ? page.next_cursor ?? undefined : undefined;
      } while (cursor);
      return result;
    },
  });
}

export function useInvoiceSeries(company: string, date: string, code: string | undefined, enabled: boolean) {
  const series = useSeries(company, Number((date || today()).slice(0, 4)), enabled);
  const selected = series.data?.find(item => item.numbering_authority !== 'erp' && (code ? item.code === code : item.is_default));
  return { series, selected };
}
