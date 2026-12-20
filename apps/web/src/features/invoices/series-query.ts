import { useQuery } from '@tanstack/react-query';
import { boundV1, unwrap } from '@/api/v1-client';
import type { components } from '@/api/v1-schema';
import { ROME_TIME_ZONE } from '@/i18n';
import { keys } from './model';

export const today = () => new Intl.DateTimeFormat('sv-SE', { timeZone: ROME_TIME_ZONE }).format(new Date());
type Series = components['schemas']['NumberingSeries'];
export function useSeries(company: string, year: number, enabled = true) {
  return useQuery({
    enabled, staleTime: 0, refetchOnWindowFocus: false,
    queryKey: [...keys.series(company), year],
    queryFn: async () => {
      const result: Series[] = [];
      let cursor: string | undefined;
      do {
        const page = await unwrap(boundV1(company, 'test').GET('/v1/numbering_series', { params: { query: { year, limit: 100, cursor } } }));
        result.push(...page.data);
        cursor = page.has_more ? page.next_cursor ?? undefined : undefined;
      } while (cursor);
      return result;
    },
  });
}

export function useInvoiceSeries(company: string, date: string, code: string | undefined, enabled: boolean) {
  const series = useSeries(company, Number((date || today()).slice(0, 4)), enabled);
  const selected = series.data?.find(item => code ? item.code === code : item.is_default);
  return { series, selected };
}
