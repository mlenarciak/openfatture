import { PreservationPanel } from './preservation-panel';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import type { components } from '@/api/v1-schema';
import { unwrap } from '@/api/v1-client';
import { CheckField, SelectField } from '@/components/form-fields';
import { Button } from '@/components/ui/button';
import { LocalizedError, useI18n } from '@/i18n';
import { saveBlob } from '@/lib/download';
import { useRights } from '../access/rights';
import { Loading, Problem, Time } from '../access/shared';
import { assertCurrent, useBilling } from './billing';
import { euro } from './money';

type File = components['schemas']['ReceivedInvoiceDetail'];
type Body = File['documents'][number];
type Request = components['schemas']['PurchaseReviewRequest'];
type Action = Request['action'];
type Reason = NonNullable<Request['reason']>;
const Classification = lazy(() => import('./purchase-work-cost'));
const reasons: Reason[] = ['supplier_query', 'duplicate', 'missing_evidence', 'personal', 'amount', 'unsupported', 'other'];

function Decision({ file, body, busy, record, readOnly }: {
  readOnly: boolean;
  file: File; body?: Body; busy: boolean; record: (input: Request) => void;
}) {
  const { t, locale } = useI18n();
  const { reviewPurchases } = useRights();
  const [reason, setReason] = useState<Reason | ''>('');
  const [confirmed, setConfirmed] = useState(false);
  const latest = body ? body.latest : file.file_review;
  const state = latest?.state ?? 'pending';
  const payable = body?.payable ? body.currency === 'EUR' ? euro(body.payable, locale) : body.payable + ' ' + body.currency : '—';
  function decide(action: Action) {
    record({
      sha256: file.sha256, version: latest?.version ?? 0, body_index: body?.index ?? 0, action,
      ...(action === 'approve' && body?.payable && { expected_amount: body.payable }),
      ...((action === 'hold' || action === 'exclude') && reason && { reason }),
    });
  }
  return <div className="purchase-body">
    <strong>{body ? t('purchases.body', { number: body.index }) : t('purchases.file')} · {t(`purchases.states.${state}`)}</strong>
    {body && <>
      <div>{body.document_type} · {body.number} · {body.date}</div>
      <p>{t('purchases.amount', { amount: payable })} {body.due_date && t('purchases.due', { date: body.due_date })}</p>
      <p>{t('purchases.attachments', { count: body.attachment_count })}</p>
      {body.issues.map(issue => <p key={issue}>{t(`purchases.issues.${issue}`)}</p>)}
      {body.possible_duplicate && <code>{body.possible_duplicate}</code>}
    </>}
    {latest && <p role="status">{latest.reason && t(`purchases.reason.why_${latest.reason}`) + ' · '}<Time value={latest.created} />
      {latest.purchase && <code>{latest.purchase}</code>}</p>}
    {!readOnly && body && latest?.purchase && state === 'approved' && <Suspense fallback={<Loading />}>
      <Classification origin={{ company: file.company, livemode: file.livemode, purchase: latest.purchase, received_invoice: file.id,
        body_index: body.index, review: latest.id, source_sha256: file.sha256 }} />
    </Suspense>}
    {!readOnly && reviewPurchases && state !== 'approved' && <fieldset className="grid min-w-0 gap-3" disabled={busy}>
      {body?.eligible && <>
        <CheckField checked={confirmed} onChange={event => setConfirmed(event.target.checked)}>
          {t('purchases.confirm', { amount: payable })}
        </CheckField>
        <Button className="justify-self-start" disabled={!confirmed} onClick={() => decide('approve')}>{t('purchases.approve')}</Button>
      </>}
      {state !== 'excluded' && <>
        <SelectField label={t('purchases.why')} value={reason} onChange={event => setReason(event.target.value as Reason | '')}>
          <option value="">{t('purchases.choose')}</option>
          {reasons.map(item => <option key={item} value={item}>{t(`purchases.reason.why_${item}`)}</option>)}
        </SelectField>
        <div className="flex flex-wrap gap-2">
          {state === 'pending' && <Button variant="outline" disabled={!reason} onClick={() => decide('hold')}>{t('purchases.hold')}</Button>}
          <Button variant="outline" disabled={!reason} onClick={() => decide('exclude')}>{t('purchases.exclude')}</Button>
        </div>
      </>}
      {state !== 'pending' && <Button className="justify-self-start" variant="outline" onClick={() => decide('reopen')}>{t('purchases.reopen')}</Button>}
    </fieldset>}
  </div>;
}

export default function PurchaseReview({ company, id, digest, readOnly = false }: { company: string; id: string; digest: string; readOnly?: boolean }) {
  const { api, keys, session, check } = useBilling(company);
  const { t } = useI18n();
  const cache = useQueryClient();
  const [error, setError] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const key = [...keys.received(company), 'detail', id, digest];
  const query = useQuery({
    queryKey: key, retry: false, gcTime: 0,
    queryFn: async ({ signal }) => {
      if (session) await assertCurrent(session, signal);
      const row = check(await unwrap(api.GET('/v1/received_invoices/{id}', { params: { path: { id } }, signal })));
      if (row.id !== id || row.sha256 !== digest || row.company !== company) throw new LocalizedError('direct.changed');
      return row;
    },
  });
  async function run(action: (signal: AbortSignal) => Promise<void>, refresh = false) {
    if (request.current) return;
    const { signal } = request.current = new AbortController();
    setBusy(true);
    setError(undefined);
    try {
      if (session) await assertCurrent(session, signal);
      await action(signal);
    } catch (issue) { if (!signal.aborted) setError(issue); }
    finally {
      if (refresh) await Promise.all([key, [...keys.received(company), 'work']].map(queryKey => cache.invalidateQueries({ queryKey })));
      request.current = null;
      if (!signal.aborted) setBusy(false);
    }
  }
  function record(body: Request) {
    void run(async signal => {
      const row = check(await unwrap(api.POST('/v1/received_invoices/{id}/reviews', { params: { path: { id } }, body, signal })));
      if (row.received_invoice !== id || row.body_index !== body.body_index || row.sha256 !== digest || row.action !== body.action) {
        throw new LocalizedError('direct.changed');
      }
    }, true);
  }
  function download(kind: 'original' | 'metadata', expected: string) {
    void run(async signal => {
      const result = check(await unwrap(api.GET('/v1/received_invoices/{id}/files/{kind}', { params: { path: { id, kind } }, signal })));
      const bytes = Uint8Array.from(atob(result.content_base64), character => character.charCodeAt(0));
      const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), n => n.toString(16).padStart(2, '0')).join('');
      if (result.received_invoice !== id || result.kind !== kind || hash !== expected || bytes.length !== result.bytes ||
          result.sha256 !== hash) throw new LocalizedError('archive.mismatch');
      if (!signal.aborted) saveBlob(new Blob([bytes], { type: 'application/octet-stream' }), id + (kind === 'original' ? '.bin' : '-MT.xml'));
    });
  }
  if (query.isPending) return <Loading />;
  if (query.error) return <Problem error={query.error} retry={() => void query.refetch()} />;
  const file = query.data;
  return <section className="grid min-w-0 gap-3" aria-label={t('purchases.heading')} aria-busy={busy}>
    <h2>{t('purchases.heading')}</h2>
    {readOnly && <p>{t('periods.source')} · <code>{file.file_name}</code></p>}
    <div>{file.supplier?.name} · {file.supplier?.vat_number}</div>
    <p>{t('purchases.lead')}</p>
    <div className="flex flex-wrap gap-2">
      {(!session || readOnly) && <Button variant="outline" size="sm" disabled={busy} onClick={() => download('original', digest)}>{t('purchases.get')}</Button>}
      {file.metadata && <Button variant="outline" size="sm" disabled={busy} onClick={() => download('metadata', file.metadata!.sha256)}>{t('purchases.metadata')}</Button>}
    </div>
    {!readOnly && <PreservationPanel company={company} source={id} digest={digest} />}
    {file.issues.map(issue => <p key={issue}>{t(`purchases.issues.${issue}`)}</p>)}
    {file.issue_codes.length > 0 && <code>{file.issue_codes.join(' · ')}</code>}
    {error !== undefined && <Problem error={error} />}
    {(!file.documents.length || (file.file_review && file.file_review.state !== 'pending')) &&
      <Decision readOnly={readOnly} key={'file' + file.file_review?.version} busy={busy} file={file} record={record} />}
    {file.documents.map(body => <Decision readOnly={readOnly} key={body.index + '-' + body.version} busy={busy} file={file} body={body} record={record} />)}
  </section>;
}
