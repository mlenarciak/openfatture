import { useEffect, useRef, useState } from 'react';
import { Link, useBlocker, useNavigate } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { todayInRome } from '@openfatture/domain/civil-date';
import { markUnsaved } from '@/api';
import { CheckField, SelectField, TextField } from '@/components/form-fields';
import { Button } from '@/components/ui/button';
import { NativeSelectOption } from '@/components/ui/native-select';
import { useI18n } from '@/i18n';
import { useReviewedWrite, type Commercial, type Operator } from './commercial-workspace';
import { TestBadge } from './invoice-page';
import type { Invoice } from './model';
import { euro } from './money';
import { Calendar, planPath, salePath, Template } from './recurrence-calendar';
import { initial, loadSource, preview, ready, save, type Fields } from './recurrence-commands';
import type { Proposal } from './recurrence-model';
import { earliest } from './recurrence-source';
import { Failure, PageTitle, Pending } from './routes';

type Props = { workspace: Commercial; owner: Operator };
function Form({ workspace, owner, doc }: Props & { doc: Invoice }) {
  const { t, date, locale } = useI18n();
  const { company, keys, live } = workspace;
  const [clean] = useState(() => initial(doc));
  const [fields, setFields] = useState(clean);
  const [review, setReview] = useState<Proposal>();
  const [checked, setChecked] = useState(false);
  const [auto, setAuto] = useState(false);
  const { run, busy, failure, clear } = useReviewedWrite();
  const cache = useQueryClient();
  const navigate = useNavigate();
  const leaving = useRef(false);
  const dirty = useRef(false);
  const heading = useRef<HTMLHeadingElement>(null);
  const alert = useRef<HTMLDivElement>(null);
  const today = todayInRome();
  const valid = ready(fields, doc, today);
  const eligible = Object.values(valid).every(Boolean);
  const automatic = fields.release_policy === 'draft_only';
  const allowed = eligible && !busy && (!review || (checked && (!automatic || auto)));
  dirty.current = !leaving.current && JSON.stringify(clean) !== JSON.stringify(fields);
  useBlocker({ shouldBlockFn: ({ current, next }) => current.pathname !== next.pathname && dirty.current && !window.confirm(t('plan.leave')),
    enableBeforeUnload: () => dirty.current });
  useEffect(() => { markUnsaved(dirty.current); });
  useEffect(() => () => markUnsaved(false), []);
  useEffect(() => { heading.current?.focus(); }, [review]);
  useEffect(() => { if (failure) alert.current?.focus(); }, [failure]);

  function edit() {
    clear();
    setChecked(false);
    setAuto(false);
    setReview(undefined);
  }
  async function submit(signal: AbortSignal) {
    if (!allowed) return;
    if (!review) {
      const proposed = await preview(workspace, owner, doc, fields, signal);
      if (!signal.aborted) setReview(proposed);
      return;
    }
    const result = await save(workspace, owner, doc, fields, review, signal);
    if (signal.aborted) return;
    await cache.invalidateQueries({ queryKey: [...keys.recurring(company), 'list'] });
    if (signal.aborted) return;
    leaving.current = true;
    dirty.current = false;
    markUnsaved(false);
    await navigate({ to: planPath(live), params: { id: result.id }, replace: true, state: { workspaceCompany: company } });
  }
  return <form className="trade-work recurring-setup" aria-label={t('plan.form')} onSubmit={event => {
    event.preventDefault();
    void run(submit);
  }}>
    <h2 tabIndex={-1} ref={heading}>{t(review ? 'plan.review' : 'plan.form')}</h2>
    {!review ? <div className="trade-grid">
      <div className="trade-form">
        <fieldset disabled={busy}>
          <TextField name="reference" label={t('plan.reference')} hint={t('plan.refHint')} maxLength={48} autoComplete="off"
            value={fields.reference} onChange={event => setFields({ ...fields, reference: event.target.value })}
            error={fields.reference && !valid.reference ? t('plan.badRef') : undefined} required />
          <div className="plan-dates">
            <TextField type="date" name="start" label={t('plan.start')} value={fields.start_date} required min={today}
              onChange={event => setFields({ ...fields, start_date: event.target.value })}
              error={fields.start_date && !valid.date ? t('plan.earliest', { date: date(earliest(doc), 'numeric') }) : undefined} />
            <SelectField name="interval" label={t('plan.frequency')} value={fields.interval}
              onChange={event => setFields({ ...fields, interval: event.target.value as Fields['interval'] })}>
              {(['monthly', 'quarterly', 'yearly'] as const).map(item =>
                <NativeSelectOption key={item} value={item}>{t(`recurring.interval.${item}`)}</NativeSelectOption>)}
            </SelectField>
          </div>
          <TextField name="cycles" label={t('plan.cycles')} value={fields.cycles} inputMode="numeric" maxLength={3}
            hint={valid.cycles ? t('plan.cycleHint') : undefined} error={!valid.cycles ? t('plan.cycleHint') : undefined}
            onChange={event => setFields({ ...fields, cycles: event.target.value })} required />
          <SelectField name="short" label={t('plan.short')} value={fields.short_month}
            onChange={event => setFields({ ...fields, short_month: event.target.value as Fields['short_month'] })}>
            <NativeSelectOption value="last_day">{t('plan.last_day')}</NativeSelectOption>
            <NativeSelectOption value="skip">{t('plan.skip')}</NativeSelectOption>
          </SelectField>
          <SelectField name="weekend" label={t('plan.weekend')} value={fields.weekend}
            onChange={event => setFields({ ...fields, weekend: event.target.value as Fields['weekend'] })}>
            {(['keep', 'previous_friday', 'next_monday'] as const).map(item =>
              <NativeSelectOption key={item} value={item}>{t(`plan.${item}`)}</NativeSelectOption>)}
          </SelectField>
          <SelectField name="policy" label={t('plan.policy')} value={fields.release_policy}
            onChange={event => setFields({ ...fields, release_policy: event.target.value as Fields['release_policy'] })}
            hint={automatic ? t('plan.policyHint') : undefined}>
            <NativeSelectOption value="review_each">{t('plan.manual')}</NativeSelectOption>
            <NativeSelectOption value="draft_only">{t('plan.automatic')}</NativeSelectOption>
          </SelectField>
        </fieldset>
        <Button type="submit" disabled={!allowed}>{t('plan.preview')}</Button>
      </div>
      <section className="trade-file">
        <h3>{t('plan.source', { number: doc.number!, date: date(doc.date, 'long') })}</h3>
        <strong>{'name' in doc.customer_details ? doc.customer_details.name : [doc.customer_details.first_name, doc.customer_details.last_name].join(' ')}</strong>
        <p>{t('recurring.amount')} · {euro(doc.totals.document_total, locale)}</p>
        <p>{t('plan.check')}</p>
        <p className="field-hint">{t('recurring.dates')}</p>
        <Link to={salePath(live)} params={{ id: doc.id }} state={{ workspaceCompany: company }}>{t('recurring.original', { number: doc.number! })}</Link>
      </section>
    </div> : <>
      <div className="trade-parties recurring-summary">
        <div><strong>{review.reference}</strong><span>{t('plan.source', { number: review.source_number, date: date(review.source_date, 'numeric') })}</span></div>
        <div><strong>{t(`recurring.interval.${fields.interval}`)}</strong><span>{t('plan.cycles')} · {fields.cycles}</span></div>
        <div><strong>{t(`plan.${fields.short_month}`)}</strong><span>{t(`plan.${fields.weekend}`)}</span></div>
        <div><strong>{t(`recurring.policy.${fields.release_policy}`)}</strong></div>
      </div>
      <div className="trade-grid">
        <Calendar row={review} workspace={workspace} />
        <Template row={review} />
      </div>
      <div className="trade-form">
        <p>{t('plan.check')}</p>
        <CheckField checked={checked} disabled={busy} onChange={event => setChecked(event.target.checked)}>
          {t('plan.confirm', { amount: euro(review.document_total, locale) })}
        </CheckField>
        {automatic && <CheckField checked={auto} disabled={busy} onChange={event => setAuto(event.target.checked)}>{t('plan.verifyAuto')}</CheckField>}
        <div className="trade-tools">
          <Button type="button" variant="outline" disabled={busy} onClick={edit}>{t('plan.change')}</Button>
          <Button type="submit" disabled={!allowed}>{t('plan.save')}</Button>
        </div>
      </div>
    </>}
    {failure && <div tabIndex={-1} ref={alert}>
      <Failure error={failure} />
      {review && <p className="field-hint">{t('plan.recover')}</p>}
    </div>}
  </form>;
}

export function Setup({ workspace, owner, id }: Props & { id: string }) {
  const { t } = useI18n();
  const { keys, live, company } = workspace;
  const source = useQuery({ queryKey: [...keys.recurring(company), 'source', owner.subject, id], retry: false, gcTime: 0,
    refetchOnWindowFocus: false, refetchOnReconnect: false, queryFn: ({ signal }) => loadSource(workspace, id, signal),
  });
  const title = source.data?.existing ? t('plan.existing') : t('plan.title');
  const current = source.data?.existing;
  return <div className="invoice-page trade-work">
    <div className="page-heading"><PageTitle text={title}>{title}</PageTitle>{!live && <TestBadge />}</div>
    {source.isPending ? <Pending /> : source.error ? <Failure error={source.error} retry={() => void source.refetch()} />
      : current ? <section className="next-step">
        <h2>{current.reference}</h2><p>{current.customer_name} · {t(`recurring.state.${current.status}`)}</p>
        <Link to={planPath(live)} params={{ id: current.id }} state={{ workspaceCompany: company }}>{t('recurring.openPlan')}</Link>
      </section>
        : <><p>{t('plan.lead')}</p><Form workspace={workspace} owner={owner} doc={source.data.doc} /></>}
  </div>;
}
