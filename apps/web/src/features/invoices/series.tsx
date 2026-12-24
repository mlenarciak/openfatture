import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { unwrap } from '@/api/v1-client';
import { CheckField, SelectField, TextField } from '@/components/form-fields';
import { Button } from '@/components/ui/button';
import { FieldGroup } from '@/components/ui/field';
import { NativeSelectOption as Option } from '@/components/ui/native-select';
import { errorMessage, LocalizedError, useI18n } from '@/i18n';
import { useRights } from '../access/rights';
import { assertCurrent, useBilling } from './billing';
import { DEFAULT_SERIES_CODE as DEFAULT, today, useSeries, type useInvoiceSeries } from './series-query';
import { Failure, Pending } from './routes';

const ERP = 'erp' as const;

export function SeriesSelector({ register, value, disabled, error, choose }: {
  register: ReturnType<typeof useInvoiceSeries>; value: string; disabled: boolean; error?: string; choose: (value: string) => void;
}) {
  const { t } = useI18n();
  const { series, selected } = register;
  return <>
    <SelectField name="series" label={t('srl.series.current')} value={value || selected?.code || DEFAULT} disabled={disabled || !series.isSuccess || series.fetchStatus !== 'idle'}
      error={error ?? (!disabled && series.isSuccess && !selected?.next_number ? t('srl.series.none') : undefined)} onChange={event => choose(event.target.value)}
      hint={series.isSuccess && series.fetchStatus === 'idle' && selected?.next_number && !disabled ? t('srl.series.next', { number: selected.next_number }) : undefined}>
      {!selected && <Option value={value || DEFAULT}>{value || DEFAULT}</Option>}
      {series.data?.filter(item => item.numbering_authority !== ERP).map(item => <Option key={item.id} value={item.code} disabled={!item.next_number}>{item.code}{!item.next_number && ` · ${t('srl.series.none')}`}</Option>)}
    </SelectField>
    {series.error && <Failure error={series.error} retry={() => void series.refetch()} />}
  </>;
}

export function SeriesManager({ company, writable }: { company: string; writable: boolean }) {
  const i18n = useI18n();
  const { t, date } = i18n;
  const { owner } = useRights();
  const now = today();
  const current = Number(now.slice(0, 4));
  const [year, setYear] = useState(current);
  const series = useSeries(company, year);
  const { session, live, check, api, keys } = useBilling(company);
  const pending = useRef<AbortController | null>(null);
  useEffect(() => () => pending.current?.abort(), []);
  const [external, setExternal] = useState(false);
  const [approved, setApproved] = useState(false);
  const cache = useQueryClient();
  const [busy, setBusy] = useState(false);
  const [saved, setSaved] = useState('');
  const [failure, setFailure] = useState<Error>();
  const [open, setOpen] = useState(false);
  const [code, setCode] = useState('');
  const [digits, setDigits] = useState('1');
  const [next, setNext] = useState('1');
  const [last, setLast] = useState('');
  const [start, setStart] = useState('');
  async function create(event: FormEvent) {
    event.preventDefault();
    if (external && (live || !owner || !approved)) return;
    if (busy || pending.current || (session && (!approved || !session.opened.fiscal))) return;
    const { signal } = pending.current = new AbortController();
    setFailure(undefined); setBusy(true); setSaved('');
    try {
      if (session) await assertCurrent(session, signal);
      signal.throwIfAborted();
      const result = await unwrap(api.POST('/v1/numbering_series', { signal, body: {
        ...(external && { numbering_authority: ERP, confirm_external_writer: true as const }),
        code, year, next_invoice_number: Number(next), last_date: last || undefined, not_before: start || undefined,
        format: Number(digits) === 1 ? undefined : `{seq:${Number(digits)}}/{code}`,
      } }));
      if (signal.aborted) return;
      if (check(result).code !== code || result.year !== year || result.is_default ||
          (result.numbering_authority ?? 'openfatture') !== (external ? ERP : 'openfatture')) throw new LocalizedError('direct.changed');
      setSaved(result.code);
      setExternal(false);
      setCode(''); setNext('1'); setDigits('1'); setLast(''); setStart(''); setOpen(false);
    } catch (error) {
      if (!signal.aborted) setFailure(error as Error);
    } finally {
      if (!signal.aborted) {
        void cache.invalidateQueries({ queryKey: keys.series(company) });
        setBusy(false); setApproved(false);
      }
      pending.current = null;
    }
  }
  return <section className="summary-section" aria-labelledby="series-title">
    <div className="summary-heading">
      <h2 id="series-title">{t(live ? 'direct.registers' : 'srl.series.title')}</h2>
      <SelectField className="max-w-32" label={t('srl.series.year')} name="year" value={year} disabled={busy}
        onChange={event => { setYear(Number(event.target.value)); setApproved(false); setLast(''); setStart(''); setSaved(''); setFailure(undefined); }}>
        {[current, current + 1].map(y => <Option key={y} value={y}>{String(y)}</Option>)}
      </SelectField>
    </div>
    <p className="field-hint">{t('srl.series.info')}</p>
    {series.isPending ? <Pending /> : series.error ? <Failure error={series.error} retry={() => void series.refetch()} />
      : <dl>{series.data.map(row => <div key={row.id} className="contents">
        <dt>{row.code}</dt><dd>{row.numbering_authority === ERP && <p className="font-medium">{t('erp.writer')}</p>}
          {row.opening_state === 'pending' ? t('handover.pending') : row.next_number ? t('srl.series.next', { number: row.next_number }) : t('srl.series.none')}
          {row.last_date && <p className="field-hint">{t('srl.series.last')} · {date(row.last_date, 'numeric')}</p>}
          {row.not_before && <p className="field-hint">{t('srl.series.start')} · {date(row.not_before, 'numeric')}</p>}
        </dd>
      </div>)}</dl>}
    <p className="form-status-text" role="status">{saved && t('srl.series.saved', { code: saved })}</p>
    {writable && series.isSuccess && (open ? <form onSubmit={event => void create(event)}>
      <FieldGroup className="field-grid" inert={busy} onChange={() => setApproved(false)}>
        {owner && !live && <SelectField name="numbering_authority" label={t('erp.label')} value={external ? ERP : 'openfatture'}
          hint={external ? t('erp.hint') : undefined} onChange={event => { setExternal(event.target.value === ERP); setApproved(false); }}>
          <Option value="openfatture">{t('erp.internal')}</Option>
          <Option value={ERP}>{t('erp.external')}</Option>
        </SelectField>}
        <TextField name="code" label={t('srl.series.code')} hint={t('srl.series.codeHint')} required maxLength={10} value={code}
          autoComplete="off" pattern={'[A-Z0-9][A-Z0-9_\\-]{0,9}'} onChange={event => setCode(event.target.value.toUpperCase())} />
        <TextField name="next_invoice_number" label={t('onboarding.f.invoicing.nextNumber.label')} type="number" min="1" max="999999999" required value={next}
          onChange={event => { setNext(event.target.value); if (Number(event.target.value) < 2) setLast(''); }} />
        <TextField name="digits" label={t('srl.series.digits')} type="number" min="1" max="9" required value={digits}
          onChange={event => setDigits(event.target.value)}
          hint={code && next && t('srl.series.next', { number: `${String(Number(next)).padStart(Math.min(9, Number(digits)), '0')}/${code}` })} />
        <TextField name="last_date" label={t('srl.series.last')} type="date" disabled={year > current || Number(next) < 2} value={last}
          min={`${year}-01-01`} max={now} hint={t('onboarding.f.optional')} onChange={event => setLast(event.target.value)} />
        <TextField name="not_before" label={t('srl.series.start')} type="date" value={start} min={last || `${year}-01-01`} max={`${year}-12-31`}
          hint={t('onboarding.f.optional')} onChange={event => setStart(event.target.value)} />
      </FieldGroup>
      {owner && !live && external && <CheckField checked={approved} disabled={busy || !code} onChange={event => setApproved(event.target.checked)}>
        {t('erp.confirm', { code: code || '…' })}
      </CheckField>}
      {session?.opened.fiscal && <CheckField checked={approved} disabled={busy} onChange={event => setApproved(event.target.checked)}>
        {t('direct.registerApproval', { year: String(year), vat: session.opened.fiscal.profile.identity.vat_number })}
      </CheckField>}
      {failure && <p className="form-failure" role="alert">{errorMessage(failure, i18n)}</p>}
      <div className="onboarding-actions">
        <Button type="button" variant="outline" disabled={busy} onClick={() => { setOpen(false); setExternal(false); setApproved(false); setFailure(undefined); }}>{t('common.cancel')}</Button>
        <Button type="submit" disabled={busy || ((live || external) && !approved)}>{t('srl.series.add')}</Button>
      </div>
    </form> : <Button type="button" variant="outline" onClick={() => setOpen(true)}>{t('srl.series.add')}</Button>)}
  </section>;
}
