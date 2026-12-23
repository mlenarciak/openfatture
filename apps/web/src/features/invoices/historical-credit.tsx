import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { unwrap, V1ProblemError } from '@/api/v1-client';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/i18n';
import { canonical, checksum } from '@/lib/checksum';
import { useRights } from '../access/rights';
import { Loading, Problem, Time } from '../access/shared';
import { useArchiveOperator } from './archive-operator';
import { useBilling } from './billing';
import { Approve, Correction, Withdraw } from './historical-credit-forms';
import { changed, inspectBasis, inspectReview, type Band, type Command, type Draft, type Receipt, type Review, type Sale } from './historical-credit-model';
import { statusLabel } from './model';
import { euro } from './money';
import { Pager, usePages } from './pagination';

function Bands({ rows }: { rows: Band[] }) {
  const { t, locale } = useI18n();
  return <ul className="grid gap-1">{rows.map(item =>
    <li key={item.rate} className="tabular-nums">
      <strong>{Number(item.rate)}%</strong> · {t('historical.breakdown', { net: euro(item.taxable, locale), tax: euro(item.tax, locale),
        total: euro(item.total, locale) })}
    </li>)}</ul>;
}

function Proof({ data }: { data: Receipt }) {
  const { t, date } = useI18n();
  return <details>
    <summary>{data.number} · {date(data.date, 'long')} · {data.receipt_type}</summary>
    <div className="grid min-w-0 gap-1">
      <code>{data.source}</code>
      <Bands rows={data.rows} />
      <p>{t('historical.originalHash')}</p><code>{data.original_sha256}</code>
      <p>{t('historical.receiptHash', { id: data.sdi_id })}</p><code>{data.receipt_sha256}</code>
    </div>
  </details>;
}

function Decision({ row }: { row: Review }) {
  const { t } = useI18n();
  return <details>
    <summary>{row.sequence} · {t(row.action === 'approve' ? 'historical.approved' : 'historical.withdrawn')} · <Time value={row.reviewed_at} /></summary>
    <div className="grid min-w-0 gap-1">
      <code>{row.reviewed_by}</code>
      <p>{t('historical.proof')}</p><code>{row.evidence_sha256}</code>
      <p>{t('historical.decisionHash')}</p><code>{row.record_sha256}</code>
      <p>{t('historical.journal', { count: row.history_entries })}</p><code>{row.history_sha256}</code>
    </div>
  </details>;
}

function Earlier({ sale, latest }: { sale: Sale; latest: Review }) {
  const { t } = useI18n();
  const { api, mode } = useBilling(sale.company);
  const pages = usePages(latest.record_sha256);
  const [open, setOpen] = useState(false);
  const list = useQuery({
    queryKey: ['v1', sale.company, mode, 'historical-decisions', sale.id, latest.record_sha256, pages.cursor],
    enabled: open, gcTime: 0, retry: false, refetchOnWindowFocus: false,
    queryFn: async ({ signal }) => {
      const result = await unwrap(api.GET('/v1/invoice_imports/{id}/credit_reviews', {
        params: { path: { id: sale.id }, query: { cursor: pages.cursor, limit: 10 } }, signal,
      }));
      for (const [i, row] of result.data.entries()) {
        await inspectReview(row, sale);
        if (!i && !pages.cursor && row.record_sha256 !== latest.record_sha256) throw changed();
        if (i && result.data[i - 1]!.previous_sha256 !== row.record_sha256) throw changed();
      }
      return result;
    },
  });
  return <details onToggle={event => setOpen(event.currentTarget.open)}>
    <summary>{t('historical.decisions')}</summary>
    {open && <div ref={pages.top} tabIndex={-1}>
      {list.error ? <Problem error={list.error} /> : !list.data ? <Loading /> : <>
        {list.data.data.map(r => <Decision key={r.sequence} row={r} />)}
        <Pager pages={pages} next={list.data.next_cursor} />
      </>}
    </div>}
  </details>;
}

export default function HistoricalReview({ company, source, digest, linked }: {
  company: string; source: string; digest: string; linked: boolean;
}) {
  const { t } = useI18n();
  const { api, live, mode, session, keys, check } = useBilling(company);
  const { owner, manages } = useRights();
  const operator = useArchiveOperator(company);
  const cache = useQueryClient();
  const key = ['v1', company, mode, 'historical-credit', source, digest, session?.subject, owner, manages];
  const path = { id: source };
  const load = async (signal: AbortSignal) => {
    const [who, sale] = await Promise.all([operator(signal), unwrap(api.GET('/v1/invoice_imports/{id}', { params: { path }, signal }))]);
    if (sale.id !== source || sale.company !== company || check(sale).files[0]?.sha256 !== digest || sale.direction !== 'outbound') throw changed();
    try {
      const basis = await unwrap(api.GET('/v1/invoice_imports/{id}/credit_basis', { params: { path }, signal }));
      await inspectBasis(basis, sale, who.version);
      return { who, sale, basis, latest: basis.latest };
    } catch (issue) {
      // Expired working copies cannot be approved. The owner can still withdraw a previous decision.
      if (!(issue instanceof V1ProblemError) || issue.status !== 410) throw issue;
      const records = await unwrap(api.GET('/v1/invoice_imports/{id}/credit_reviews', { params: { path, query: { limit: 1 } }, signal }));
      const latest = records.data[0] ?? null;
      if (latest) await inspectReview(latest, sale);
      return { who, sale, basis: null, latest };
    }
  };
  const query = useQuery({ queryKey: key, queryFn: ({ signal }) => load(signal), retry: false, gcTime: 0, refetchOnWindowFocus: false });
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState<'approve' | 'withdraw' | { id: string }>();
  const [error, setError] = useState<unknown>();
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  async function act(command: Command | Draft, intent?: string) {
    const seen = query.data;
    if (pending.current || !seen || query.isFetching || !manages) return;
    const { signal } = pending.current = new AbortController();
    setBusy(true); setError(undefined); setSaved(undefined);
    try {
      const current = await load(signal);
      if (canonical(current.who) !== canonical(seen.who) || current.latest?.record_sha256 !== seen.latest?.record_sha256 ||
          current.basis?.review_token !== seen.basis?.review_token || signal.aborted) throw changed();
      if ('action' in command) {
        if (!owner || (command.action === 'approve' && current.basis?.status !== 'review')) throw changed();
        const header = { 'OpenFatture-Company': company, 'OpenFatture-Mode': mode };
        const row = await unwrap(api.POST('/v1/invoice_imports/{id}/credit_reviews', { params: { path, header }, signal, body: command }));
        await inspectReview(row, current.sale);
        if (row.reviewed_by !== seen.who.subject || row.source !== source || row.action !== command.action ||
            (command.action === 'approve' && row.evidence_sha256 !== command.evidence_sha256)) throw changed();
        if (!signal.aborted) setSaved(command.action);
      } else {
        if (!intent || current.basis?.status !== 'approved' || current.latest?.record_sha256 !== command.review_sha256) throw changed();
        const header = { 'Idempotency-Key': await checksum([intent, source, command]) };
        const note = check(await unwrap(api.POST('/v1/invoice_imports/{id}/credit_note', { params: { path, header }, signal, body: command })));
        if (note.origin_import?.id !== source || note.origin_import.sha256 !== digest || note.document_type !== 'TD04' ||
            note.client_reference_id !== command.client_reference_id || note.origin_import.review_sha256 !== command.review_sha256 ||
            note.totals.document_total !== command.expected_total || note.customer_details.type !== 'it_business' ||
            note.customer_details.vat_number !== current.sale.buyer?.vat_number || note.related_document?.number !== current.basis.original?.number) throw changed();
        if (!signal.aborted) {
          cache.setQueryData(keys.invoice(company, note.id), note);
          void cache.invalidateQueries({ queryKey: keys.lists(company) });
          setSaved({ id: note.id });
        }
      }
    } catch (issue) {
      if (!signal.aborted) setError(issue);
    } finally {
      if (!signal.aborted) {
        // A missing response may still have committed. Read the decision and links before another action.
        await cache.invalidateQueries({ queryKey: key });
        if (!signal.aborted) setBusy(false);
      }
      pending.current = null;
    }
  }
  const link = (id: string, label: string) => <Link className="add-company" to={live ? '/reale/fatture/$id' : '/fatture/$id'}
    params={{ id }} state={{ workspaceCompany: company }}>{label}</Link>;
  if (query.isPending) return <Loading />;
  if (query.error || !query.data) return <div><Problem error={query.error} />
    <Button type="button" onClick={() => void query.refetch()}>{t('historical.refresh')}</Button></div>;
  const { sale, basis, latest } = query.data;
  const disabled = busy || query.isFetching;
  return <div className="grid min-w-0 gap-3 [overflow-wrap:anywhere]" aria-busy={disabled}>
    <p>{t('historical.scope')}</p>
    <div>{sale.buyer?.name} · {sale.buyer?.vat_number}</div>
    <code>{source}</code>
    {error !== undefined && <div role="alert"><Problem error={error} /><p>{t('historical.recheck')}</p></div>}
    {saved && <p role="status">{typeof saved === 'string' ? t(saved === 'approve' ? 'historical.approved' : 'historical.withdrawn')
      : link(saved.id, t('historical.open'))}</p>}
    {!basis ? <p role="alert">{t('historical.expired')}</p> : <>
      {basis.blocked_by && <p role="alert">{t(`historical.blocks.${basis.blocked_by}`)} {basis.related_import}</p>}
      {basis.original && <>
        <Proof data={basis.original} />
        <div><strong>{t('historical.prior', { count: basis.prior_credits.length })}</strong>
          {basis.prior_credits.map(p => <Proof key={p.source} data={p} />)}</div>
        <div><strong>{t('historical.after')}</strong><Bands rows={basis.available_after_imports} /></div>
      </>}
      {!!basis.notes?.length && <div className="grid min-w-0 gap-2">
        <strong>{t('historical.notes')}</strong>
        {basis.notes.map(note => <div key={note.id}>
          {link(note.id, (note.number ?? note.id) + ' · ' + t(statusLabel(note.status, live)))}
          <p>{t(note.reserved ? 'historical.reserved' : 'historical.free')}</p><Bands rows={note.rows} />
        </div>)}
      </div>}
      {basis.status === 'approved' && <div><strong>{t('historical.available')}</strong><Bands rows={basis.available_for_new_notes ?? []} /></div>}
      {basis.status === 'review' && (!owner || linked) && <p>{t('historical.required')}</p>}
      {basis.status === 'review' && owner && !linked && <Approve key={basis.review_token} basis={basis} busy={disabled} save={cmd => void act(cmd)} />}
      {basis.status === 'approved' && manages && !linked &&
        <Correction key={basis.review_token} sale={sale} basis={basis} busy={disabled} create={(cmd, intent) => void act(cmd, intent)} />}
    </>}
    {latest && <>
      <Decision row={latest} />
      {latest.sequence > 1 && <Earlier sale={sale} latest={latest} />}
      {!linked && latest.action === 'approve' && latest.source === sale.id && owner &&
        <Withdraw key={latest.record_sha256} latest={latest} busy={disabled} save={cmd => void act(cmd)} />}
    </>}
    <Button type="button" size="sm" className="justify-self-start" variant="outline" disabled={disabled}
      onClick={() => { setError(undefined); setSaved(undefined); void query.refetch(); }}>{t('historical.refresh')}</Button>
  </div>;
}
