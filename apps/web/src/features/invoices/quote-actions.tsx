import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { ArrowRight } from 'lucide-react';
import { unwrap, V1ProblemError } from '@/api/v1-client';
import { CheckField, SelectField, TextField } from '@/components/form-fields';
import { Button } from '@/components/ui/button';
import { NativeSelectOption } from '@/components/ui/native-select';
import { useI18n } from '@/i18n';
import { useReviewedWrite, type Commercial, type Operator } from './commercial-workspace';
import { LocalFile } from './local-file';
import { euro } from './money';
import { channels, inspectQuote, invalid, linked, outcomes, type Convert, type Decision, type Quote } from './quote-model';
import { Failure, Pending } from './routes';
import { today } from './series-query';

export type Selected = { row: Quote; workspace: Commercial; owner: Operator };
const channelLabel = (channel: Decision['channel']) => channel === 'other' ? 'different' : channel;

function LinkedInvoice({ row, workspace }: Selected) {
  const { t } = useI18n();
  const { company, live, api, keys, invoiceAt } = workspace;
  const id = row.conversion!.invoice;
  const result = useQuery({ queryKey: [...keys.quotes(company), 'draft', row.id, id], retry: false, gcTime: 0,
    queryFn: async ({ signal }) => linked(invoiceAt(await unwrap(api.GET('/v1/invoices/{id}', { params: { path: { id } }, signal })), id), row),
  });
  if (result.isPending) return <Pending />;
  if (result.error instanceof V1ProblemError && result.error.status === 404) return <p className="field-warning">{t('quote.deleted')}</p>;
  if (result.error) return <Failure error={result.error} retry={() => void result.refetch()} />;
  return <section className="trade-form">
    <h3>{t('quote.linked')}</h3>
    {result.data.review_hash !== row.conversion!.draft_review_hash && <p className="field-warning">{t('quote.edited')}</p>}
    <Button asChild><Link to={live ? '/reale/fatture/$id' : '/fatture/$id'} params={{ id }} state={{ workspaceCompany: company }}>
      {t('quote.openInvoice')}<ArrowRight data-icon="inline-end" aria-hidden="true" />
    </Link></Button>
  </section>;
}

export function DecisionHistory({ row }: { row: Quote }) {
  const { t, date } = useI18n();
  const recorded = row.decision;
  if (!recorded) return null;
  return <section className="trade-form">
    <h3>{t('quote.history')}</h3>
    <p><strong>{t(`quote.action.${recorded.action}`)}</strong> · {t(`quote.channel.${channelLabel(recorded.channel)}`)} · {date(recorded.occurred_on, 'long')}</p>
    <p>{t('quote.who', { actor: recorded.actor.id })}</p>
    <p className="field-hint">{t('quote.proofInfo')}</p>
    <details><summary>{t('quote.proof')}</summary><code>{recorded.evidence_sha256}</code></details>
  </section>;
}

function Action({ row, workspace, owner }: Selected) {
  const { t, locale, date } = useI18n();
  const { company, api, keys } = workspace;
  const cache = useQueryClient();
  const { run, busy, failure } = useReviewedWrite();
  const convert = row.status === 'accepted';
  const [action, setAction] = useState<Decision['action'] | ''>('');
  const [channel, setChannel] = useState<Decision['channel'] | ''>('');
  const [day, setDay] = useState(today);
  const [evidence, setEvidence] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const first = row.decision?.occurred_on ?? row.offer.date;
  const current = today();
  const last = convert || current < row.valid_until ? current : row.valid_until;
  const validDay = !!day && first <= day && day <= last;
  const ready = validDay && (convert || (current <= row.valid_until && !!action && !!channel && !!evidence));
  const title = t(convert ? 'quote.convert' : 'quote.record');
  const total = row.offer.totals.document_total;

  async function submit(signal: AbortSignal) {
    if (!ready || !confirmed) return;
    const params = { path: { id: row.id } };
    const check = (response: Quote) => inspectQuote(response, workspace, row.id);
    const fresh = await check(await unwrap(api.GET('/v1/quotes/{id}', { params, signal })));
    if (fresh.status !== row.status || fresh.quote_sha256 !== row.quote_sha256 ||
        fresh.decision?.decision_sha256 !== row.decision?.decision_sha256) throw invalid();
    await workspace.operator(signal, owner);
    let result: Quote;
    if (convert && row.decision?.action === 'accept') {
      const body: Convert = { date: day, decision_sha256: row.decision.decision_sha256, expected_total: total, terms_checked: true };
      result = await check(await unwrap(api.POST('/v1/quotes/{id}/draft', { params, body, signal })));
      const record = result.conversion;
      if (!record || record.date !== day || record.decision_sha256 !== body.decision_sha256 ||
          record.actor.type !== 'user' || record.actor.id !== owner.subject) throw invalid();
    } else {
      if (convert || !action || !channel) throw invalid();
      const body: Decision = { action, channel, occurred_on: day, evidence_checked: true,
        evidence_sha256: evidence, quote_sha256: row.quote_sha256 };
      result = await check(await unwrap(api.POST('/v1/quotes/{id}/decisions', { params, body, signal })));
      const choice = result.decision;
      if (!choice || choice.occurred_on !== day || choice.action !== action || choice.channel !== channel ||
          choice.evidence_sha256 !== evidence || choice.actor.type !== 'user' || choice.actor.id !== owner.subject) throw invalid();
    }
    if (result.quote_sha256 !== row.quote_sha256) throw invalid();
    if (signal.aborted) return;
    if (convert) await cache.invalidateQueries({ queryKey: keys.invoices(company) });
    await cache.invalidateQueries({ queryKey: keys.quotes(company) });
  }

  return <form className="trade-form" aria-label={title} onSubmit={event => {
    event.preventDefault();
    void run(submit);
  }}>
    <h3>{title}</h3>
    <p>{t(convert ? 'quote.convertInfo' : 'quote.recordHelp')}</p>
    <fieldset disabled={busy}>
      {!convert && <>
        <SelectField label={t('quote.actionLabel')} value={action} onChange={event => { setAction(event.target.value as typeof action); setConfirmed(false); }}>
          <NativeSelectOption value="">{t('quote.choose')}</NativeSelectOption>
          {outcomes.map(value => <NativeSelectOption key={value} value={value}>{t(`quote.action.${value}`)}</NativeSelectOption>)}
        </SelectField>
        <SelectField label={t('quote.channelLabel')} value={channel} onChange={event => { setChannel(event.target.value as typeof channel); setConfirmed(false); }}>
          <NativeSelectOption value="">{t('quote.chooseChannel')}</NativeSelectOption>
          {channels.map(value => <NativeSelectOption key={value} value={value}>{t(`quote.channel.${channelLabel(value)}`)}</NativeSelectOption>)}
        </SelectField>
      </>}
      <TextField name="offerDay" type="date" label={t(convert ? 'invoices.editor.date' : 'quote.occurred')}
        value={day} min={first} max={last} onChange={event => { setDay(event.target.value); setConfirmed(false); }}
        error={validDay ? undefined : t('quote.badDate', { first: date(first, 'numeric'), last: date(last, 'numeric') })} />
      {!convert && <LocalFile name="offerEvidence" label={t('quote.evidence')} value={evidence}
        change={hash => { setEvidence(hash); setConfirmed(false); }} />}
      <CheckField checked={confirmed} disabled={!ready} onChange={event => setConfirmed(event.target.checked)}>
        {convert ? t('quote.confirm', { total: euro(total, locale) }) : t('quote.checkEvidence', { reference: row.reference })}
      </CheckField>
    </fieldset>
    {failure && <><Failure error={failure} /><p className="field-hint">{t('quote.recover')}</p></>}
    <Button type="submit" disabled={!ready || !confirmed || busy}>{busy ? t('quote.pending') : title}</Button>
  </form>;
}

export function QuoteActions(props: Selected) {
  const { t } = useI18n();
  const { row, workspace: { rights } } = props;
  if (row.conversion) return rights.invoices ? <LinkedInvoice {...props} /> : null;
  if (row.status === 'open') return rights.decideQuote ? <Action {...props} /> : null;
  if (row.status !== 'accepted') return <p>{t('quote.closed')}</p>;
  if (!rights.convertQuote) return null;
  if (typeof row.offer.customer === 'string' && !rights.customers) return <p>{t('quote.customerAccess')}</p>;
  return <Action {...props} />;
}
