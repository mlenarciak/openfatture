import { useQuery } from '@tanstack/react-query';
import { boundV1, unwrap } from '@/api/v1-client';

/** An opt-in to a synthetic SRL walkthrough must never select or query the live profile. */
export function useFirstSale(company: string) {
  return useQuery({
    queryKey: ['v1', 'first-sale', company, 'test'], gcTime: 0, retry: false,
    queryFn: async ({ signal }) => {
      const row = await unwrap(boundV1(company, 'test').GET('/v1/company/profile', {
        params: { query: { mode: 'test' } }, signal,
      }));
      return row.object === 'fiscal_profile' && row.livemode === false && row.company === company &&
        /^cmp_[0-9A-HJKMNP-TV-Z]{26}$/.test(company) && row.profile.segment === 'societa' &&
        row.profile.legal_form === 'srl' && row.profile.tax_regime === 'RF01';
    },
  });
}
