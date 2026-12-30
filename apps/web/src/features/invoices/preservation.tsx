import { useEffect, useRef, useState } from 'react';
import { todayInRome } from '@openfatture/domain/civil-date';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { useArchiveOperator } from './archive-operator';
import { unwrap, V1ProblemError } from '@/api/v1-client';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/i18n';
import { canonical, checksum } from '@/lib/checksum';
import { saveBlob } from '@/lib/download';
import { useRights } from '../access/rights';
import { Loading, Problem, Time } from '../access/shared';
import { assertCurrent, useBilling } from './billing';
import { Pager, usePages } from './pagination';
import { Agreement, Evidence } from './preservation-forms';
import { agreementReview, inspectRow, mismatch, verifiedExport, type Head, type Item, type Proof, type Row, type Terms } from './preservation-model';

function PreservationSteps({ head }: { head: Head }) {
  const { t, locale } = useI18n();
  const review = agreementReview(head, todayInRome());
  const ade = !head.policy || head.policy.provider === 'agenzia_entrate';
  return <div className="preservation-facts preservation-steps">
    <strong>{t(`preservation.review.${review}`)}</strong>
    {ade && <>
      <ol>
        <li>{t('preservation.ade.select')}</li>
        <li>{t('preservation.ade.coverage')}</li>
        <li>{t('preservation.ade.reconcile')}</li>
      </ol>
      {head.livemode && <a href="https://www.agenziaentrate.gov.it/portale/schede/comunicazioni/fatture-e-corrispettivi/acc-servizio-fatture-e-corrispettivi"
        target="_blank" rel="noopener noreferrer">{t('preservation.ade.portal')} <span className="sr-only">{t('signup.newTab')}</span></a>}
    </>}
    <a href={`/docs/${locale}/guides/conservazione/`}>{t('public.preservation.guide')}</a>
  </div>;
}

function Coverage({ policy }: { policy: NonNullable<Head['policy']> }) {
  const { t, date } = useI18n();
  return <div className="preservation-facts">
    <strong>{t('preservation.terms', { sequence: policy.sequence })} · {t(`preservation.providerName.${policy.provider}`)}</strong>
    <p>{t(`preservation.directions.${policy.direction}`)} · {date(policy.coverage_from, 'long')} – {policy.coverage_through
      ? date(policy.coverage_through, 'long') : t('preservation.unlimited')}</p>
    <p>{policy.backfill_from ? t('preservation.earlier', { date: date(policy.backfill_from, 'long') }) : t('preservation.noEarlier')}</p>
    <details>
      <summary>{policy.provider_reference}</summary>
      <code>{policy.agreement_sha256}</code>
    </details>
  </div>;
}

function RecordDetails({ row }: { row: Row }) {
  const { t, date } = useI18n();
  const o = row.observation;
  return <details>
    <summary>{t('preservation.number', { sequence: row.sequence })} · {o ? t(`preservation.actions.${o.action}`) : t('preservation.agreement')} · <Time value={row.recorded_at} /></summary>
    {row.policy && <Coverage policy={row.policy} />}
    {o && <div className="grid gap-1">
      <p>{t('preservation.terms', { sequence: o.policy_sequence })} · {o.deposit_reference} · {date(o.observed_on, 'long')}</p>
      <code>{o.source}</code>
      <p>{t('preservation.expected')}</p><code>{o.original_sha256}</code>
      <p>{t('preservation.evidence')}</p><code>{o.evidence_sha256}</code>
      {o.retrieved_original_sha256 && <p>{t('preservation.same')}</p>}
    </div>}
    <div>{t('preservation.who')} · <code>{row.recorded_by}</code></div>
    <div>{t('preservation.hash')} · <code>{row.record_sha256}</code></div>
  </details>;
}

function Journal({ head }: { head: Head }) {
  const { t } = useI18n();
  const { company, root_sha256 } = head;
  const { api, mode, session } = useBilling(company);
  const pages = usePages(root_sha256);
  const query = useQuery({
    queryKey: ['v1', company, mode, 'preservation-records', session?.subject, root_sha256, pages.cursor],
    gcTime: 0, retry: false, refetchOnWindowFocus: false,
    queryFn: async ({ signal }) => {
      if (session) await assertCurrent(session, signal);
      const result = await unwrap(api.GET('/v1/preservation/records', {
        params: { query: { limit: 10, cursor: pages.cursor } }, signal,
      }));
      let previous: Row | undefined;
      if (!pages.cursor && result.data[0]?.record_sha256 !== root_sha256) throw mismatch();
      for (const row of result.data) {
        await inspectRow(row, head);
        if (row.sequence > head.sequence || (previous && (row.sequence !== previous.sequence - 1 ||
            row.record_sha256 !== previous.previous_sha256))) throw mismatch();
        previous = row;
      }
      return result;
    },
  });
  return <div ref={pages.top} tabIndex={-1} className="min-w-0">
    <strong>{t('preservation.journal')}</strong>
    {query.isPending ? <Loading /> : query.error ? <Problem error={query.error} retry={() => void query.refetch()} /> :
      <ol className="preservation-records">
        {query.data.data.map(row => <li key={row.sequence}><RecordDetails row={row} /></li>)}
      </ol>}
    {!query.error && <Pager pages={pages} next={query.data?.next_cursor} />}
  </div>;
}

function Original({ item, policy, busy, save }: { item: Item; policy: Head['policy']; busy: boolean; save: (proof: Proof) => void }) {
  const { t, date } = useI18n();
  const { manages } = useRights();
  return <div className="preservation-item">
    <div className="preservation-facts">
      <strong>{t(`preservation.coverage.${item.coverage}`)}</strong>
      <p>{t(`preservation.basis.${item.date_basis}`)} · {date(item.source_date, 'long')}</p>
      <p>{t('preservation.expected')}</p><code>{item.original_sha256}</code>
    </div>
    {item.latest ? <RecordDetails row={item.latest} /> : <p>{t('preservation.none')}</p>}
    {manages && !!item.allowed_actions.length && <Evidence key={item.item_token} item={item} policy={policy} busy={busy} save={save} />}
  </div>;
}

export default function Preservation({ company, source, digest }: {
  company: string; source: string | undefined; digest: string | undefined;
}) {
  const { t, locale } = useI18n();
  const { api, mode, session, check, live } = useBilling(company);
  const { manages, owner } = useRights();
  const header = { 'OpenFatture-Company': company, 'OpenFatture-Mode': mode };
  const key = ['v1', company, mode, 'preservation', session?.subject];
  const cache = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const [saved, setSaved] = useState<number>();
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const operator = useArchiveOperator(company);
  async function latest(signal: AbortSignal) {
    const head = check(await unwrap(api.GET('/v1/preservation', { signal })));
    if (head.company !== company || head.preservation_verified !== false || head.object !== 'preservation' ||
        (!!head.policy !== !!head.sequence) || (head.policy && head.policy.sequence > head.sequence)) throw mismatch();
    return head;
  }
  const query = useQuery({
    queryKey: [...key, source, digest, owner, manages], gcTime: 0, retry: false, refetchOnWindowFocus: false,
    queryFn: async ({ signal }) => {
      const [who, head] = await Promise.all([operator(signal), latest(signal)]);
      const issuer = await checksum(['IT', company, live, who.vat]);
      if ((head.policy?.issuer_sha256 === issuer) !== head.policy_matches_profile) throw mismatch();
      if (!source) return { who, head, item: null };
      const item = check(await unwrap(api.GET('/v1/preservation/items/{id}', { params: { path: { id: source } }, signal })));
      const previous = item.latest;
      if (item.company !== company || item.source !== source || item.preservation_verified !== false ||
          (digest && item.original_sha256 !== digest) || item.policy_sequence !== (head.policy?.sequence ?? null) ||
          (previous && (previous.sequence > head.sequence || previous.observation?.source !== source ||
            previous.observation.original_sha256 !== item.original_sha256))) throw mismatch();
      if (previous) await inspectRow(previous, head);
      return { who, head, item };
    },
  });
  if (query.isPending) return <Loading />;
  if (query.error) return <Problem error={query.error} retry={() => void query.refetch()} />;
  const { head, who, item } = query.data;
  async function act(input?: Proof | Terms) {
    if (request.current || query.isFetching) return;
    const { signal } = request.current = new AbortController();
    setBusy(true); setError(undefined); setSaved(undefined);
    try {
      if (canonical(await operator(signal)) !== canonical(who)) throw mismatch();
      if (!input) {
        const file = await verifiedExport(head,
          cursor => unwrap(api.GET('/v1/preservation/records', { params: { query: { limit: 100, cursor } }, signal })),
          () => latest(signal));
        if (!signal.aborted) saveBlob(file, `openfatture-${mode}-${company}-preservation-${head.sequence}.json`);
        return;
      }
      const isProof = 'action' in input;
      if (isProof ? !source || !manages : !!source || !owner) throw mismatch();
      const entry = isProof
        ? await unwrap(api.POST('/v1/preservation/items/{id}/observations', { params: { header, path: { id: source! } }, body: input, signal }))
        : await unwrap(api.POST('/v1/preservation/policies', { params: { header }, body: input, signal }));
      await inspectRow(entry, head);
      const recorded = entry.observation ?? entry.policy;
      if (!recorded || entry.recorded_by !== who.subject || (isProof ? entry.observation?.source !== source : !entry.policy) ||
          Object.entries(input).some(([field, value]) => field !== 'policy_token' && field !== 'item_token' &&
            recorded[field as keyof typeof recorded] !== value)) throw mismatch();
      if (!signal.aborted) setSaved(entry.sequence);
    } catch (issue) {
      if (!signal.aborted) setError(issue instanceof V1ProblemError && issue.status === 409 ? mismatch() : issue);
    } finally {
      if (input) await cache.invalidateQueries({ queryKey: key });
      request.current = null;
      if (!signal.aborted) setBusy(false);
    }
  }
  const disabled = busy || query.isFetching;
  return <div className="preservation-panel" aria-busy={disabled}>
    <p>{t('preservation.lead')} <a href={`/docs/${locale}/api/preservation/`}>{t('preservation.guide')}</a></p>
    {head.policy?.provider === 'external' && <a href={`/docs/${locale}/api/preservation-integrations/`}>{t('preservation.integrations')}</a>}
    <strong>{t(live ? 'preservation.live' : 'preservation.test', { vat: who.vat })}</strong>
    {head.policy && <Coverage policy={head.policy} />}
    {head.policy && !head.policy_matches_profile && <p role="alert">{t('preservation.coverage.issuer_changed')}</p>}
    {item ? <>
      {head.policy?.provider === 'agenzia_entrate' && <p>{t('preservation.ade.transit')}</p>}
      <a href={`/docs/${locale}/guides/conservazione/`}>{t('public.preservation.guide')}</a>
      <Original item={item} policy={head.policy} busy={disabled} save={input => void act(input)} />
    </> : <>
      <PreservationSteps head={head} />
      {owner && <Agreement head={head} key={head.policy_token} busy={disabled} save={input => void act(input)} />}
      {!!head.sequence && <>
        <p>{t('preservation.root', { sequence: head.sequence })} <code>{head.root_sha256}</code></p>
        <p>{t('preservation.pin')}</p>
        <Button type="button" className="justify-self-start" variant="outline" disabled={disabled} onClick={() => void act()}>{t('preservation.export')}</Button>
        <Journal head={head} key={head.root_sha256} />
      </>}
    </>}
    <Button className="justify-self-start" variant="outline" type="button" disabled={disabled} onClick={() => {
      setError(undefined); setSaved(undefined); void query.refetch();
    }}>{t('receiving.refresh')}</Button>
    {saved && <p role="status">{t('preservation.saved', { sequence: saved })}</p>}
    {error !== undefined && <Problem error={error} />}
  </div>;
}
