import './foreign-entry.css';
import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useBlocker, useNavigate } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import { todayInRome } from '@openfatture/domain/civil-date';
import { foreignPurchaseCases, supportedSupplierCountries } from '@openfatture/domain/foreign-purchase';
import { formatDecimal } from '@openfatture/domain/money';
import { markUnsaved } from '@/api';
import { CheckField, SelectField, TextField, useFocusFirstError } from '@/components/form-fields';
import { Button } from '@/components/ui/button';
import { NativeSelectOption } from '@/components/ui/native-select';
import { useI18n } from '@/i18n';
import { type Commercial, type Operator, useReviewedWrite } from './commercial-workspace';
import { blank, blankLine, classify, outside, preview, save, validate, type Fields } from './foreign-entry';
import { rates, type Terms } from './foreign-model';
import { Evidence, Review, Treatment } from './foreign-summary';
import { TestBadge } from './invoice-page';
import { LocalFile } from './local-file';
import { AmountField } from './money';
import { Failure, PageTitle } from './routes';

const tokens = {
  name: 'supplier.name', country: 'supplier.address.country', tax_id: 'supplier.tax_id', tax_regime: 'supplier.tax_regime',
  city: 'supplier.address.city', street: 'supplier.address.street', street_number: 'supplier.address.street_number',
  postal_code: 'supplier.address.postal_code', number: 'original.number', date: 'original.date',
  received_on: 'original.received_on', operation_on: 'operation_on',
};

export default function Entry({ workspace, owner }: { workspace: Commercial; owner: Operator }) {
  const { t, locale, date } = useI18n();
  const { company, live, keys } = workspace;
  const [clean] = useState(blank);
  const [fields, setFields] = useState(clean);
  const [review, setReview] = useState<Terms>();
  const [attempted, setAttempted] = useState(false);
  const [verified, setVerified] = useState(false);
  const [prior, setPrior] = useState(false);
  const { run, busy, failure, clear } = useReviewedWrite();
  const { form, focusFirstError } = useFocusFirstError();
  const title = useRef<HTMLDivElement>(null);
  const alert = useRef<HTMLDivElement>(null);
  const leaving = useRef(false);
  const dirty = useRef(false);
  const navigate = useNavigate();
  const cache = useQueryClient();
  const day = todayInRome();
  const result = attempted || review ? validate(fields, day) : undefined;
  const allowed = !busy && (!review || (verified && prior));
  const names = new Intl.DisplayNames([locale], { type: 'region' });
  const countries = supportedSupplierCountries.map(code => ({ code, name: names.of(code) ?? code }))
    .sort((a, b) => a.name.localeCompare(b.name, locale));
  dirty.current = !leaving.current && JSON.stringify(clean) !== JSON.stringify(fields);
  useBlocker({ shouldBlockFn: ({ current, next }) => current.pathname !== next.pathname && dirty.current && !window.confirm(t('foreignEntry.leave')),
    enableBeforeUnload: () => dirty.current });
  useEffect(() => { markUnsaved(dirty.current); });
  useEffect(() => () => markUnsaved(false), []);
  useEffect(() => { title.current?.querySelector<HTMLElement>('h1')?.focus(); }, [review]);
  useEffect(() => { if (failure) alert.current?.focus(); }, [failure]);

  function fieldError(path: string) {
    const code = result?.errors[path];
    return code ? t(`foreignEntry.issues.${code}`) : undefined;
  }
  function patch(changes: Partial<Fields>) {
    clear();
    setFields(current => ({ ...current, ...changes }));
  }
  const dateHint = (value: string) => value ? date(value, 'long') : undefined;
  function input(key: keyof typeof tokens) {
    return { name: tokens[key], value: fields[key], error: fieldError(tokens[key]),
      onChange: (event: { target: { value: string } }) => patch({ [key]: event.target.value }) };
  }
  function line(index: number, changes: Partial<Fields['lines'][number]>) {
    patch({ lines: fields.lines.map((value, i) => i === index ? { ...value, ...changes } : value) });
  }
  function edit() {
    clear();
    setVerified(false);
    setPrior(false);
    setReview(undefined);
  }
  function submit(event: FormEvent) {
    event.preventDefault();
    if (!allowed) return;
    setAttempted(true);
    const { purchase } = validate(fields);
    if (!purchase) { focusFirstError(); return; }
    void run(async signal => {
      if (!review) {
        const terms = await preview(workspace, owner, purchase, signal);
        if (!signal.aborted) setReview(terms);
        return;
      }
      const row = await save(workspace, owner, purchase, review, signal);
      if (signal.aborted) return;
      await cache.invalidateQueries({ queryKey: [...keys.foreign(company), 'list'] });
      if (signal.aborted) return;
      leaving.current = true;
      dirty.current = false;
      markUnsaved(false);
      await navigate({ to: live ? '/reale/estero/$id' : '/estero/$id', params: { id: row.id },
        state: { workspaceCompany: company }, replace: true });
    });
  }

  const label = t(review ? 'foreignEntry.reviewTitle' : 'foreignEntry.title');
  const choose = <NativeSelectOption value="">{t('foreignEntry.choose')}</NativeSelectOption>;
  return <form ref={form} onSubmit={submit} noValidate autoComplete="off" className="invoice-page trade-work foreign-entry">
    <div ref={title} className="page-heading">
      <PageTitle text={label}>{label}</PageTitle>
      {!live && <TestBadge />}
    </div>
    {!review ? <>
      <p>{t('foreignEntry.intro')}</p>
      <fieldset className="trade-form" disabled={busy}>
        <h2>{t('foreignEntry.case')}</h2>
        <SelectField label={t('foreignEntry.kind')} name="kind" value={fields.kind} error={fieldError('kind')}
          hint={t('foreignEntry.what')} onChange={event => {
            clear();
            const kind = event.target.value as Fields['kind'];
            setFields(current => classify(current, kind));
          }}>
          {choose}
          {foreignPurchaseCases.map(kind => <NativeSelectOption key={kind} value={kind}>{t(`foreign.kinds.${kind}`)}</NativeSelectOption>)}
        </SelectField>
      </fieldset>
      <div className="trade-grid">
        <fieldset className="trade-form" disabled={busy}>
          <h2>{t('foreign.supplier')}</h2>
          <TextField label={t('foreignEntry.supplierName')} {...input('name')} />
          <div className="foreign-pair">
            <SelectField label={t('foreignEntry.country')} {...input('country')}>
              {choose}
              {countries.map(({ code, name }) => <NativeSelectOption value={code} key={code}>{name} · {code}</NativeSelectOption>)}
            </SelectField>
            <TextField label={t('foreignEntry.taxId')} hint={t('foreignEntry.noPrefix')} {...input('tax_id')} />
          </div>
          <SelectField label={t('foreignEntry.regime')} hint={t('foreignEntry.confirmRegime')} {...input('tax_regime')}>
            {choose}
            {['RF18', 'RF01'].map(code => <NativeSelectOption value={code} key={code}>{code}</NativeSelectOption>)}
          </SelectField>
          <div className="foreign-pair">
            <TextField label={t('foreignEntry.street')} {...input('street')} />
            <TextField label={t('foreignEntry.house')} {...input('street_number')} />
            <TextField label={t('foreignEntry.city')} {...input('city')} />
            <TextField label={t('foreignEntry.postcode')} {...input('postal_code')} />
          </div>
        </fieldset>
        <fieldset className="trade-form" disabled={busy}>
          <h2>{t('foreign.purchase')}</h2>
          <TextField label={t('foreignEntry.number')} maxLength={20} {...input('number')} />
          <TextField label={t('foreign.issued')} type="date" max={day} hint={dateHint(fields.date)} {...input('date')} />
          <TextField label={t('foreign.received')} type="date" max={day} hint={dateHint(fields.received_on)} {...input('received_on')} />
          <TextField label={t('foreign.operation')} type="date" max={day} hint={dateHint(fields.operation_on)} {...input('operation_on')} />
          <LocalFile label={t('foreignEntry.file')} name="original" category="foreignEntry" value={fields.sha256}
            error={fieldError('original.sha256')} change={sha256 => patch({ sha256 })} />
        </fieldset>
      </div>
      <fieldset className="trade-form" disabled={busy}>
        <h2>{t('foreign.lines')}</h2>
        {outside(fields.kind) && <p>{t('foreignEntry.outside')}</p>}
        {fields.lines.map((item, index) => {
          const key = 'lines.' + index + '.';
          const number = index + 1;
          return <fieldset key={index} className="foreign-item" aria-label={t('foreignEntry.line', { number })}>
            <TextField label={t('foreignEntry.description')} name={key + 'description'} value={item.description}
              error={fieldError(key + 'description')} onChange={e => line(index, { description: e.target.value })} />
            <AmountField kind="price" name={key + 'amount'} label={t('foreignEntry.amount')} amount={item.amount}
              error={fieldError(key + 'amount')} onAmount={amount => line(index, { amount })} />
            {!outside(fields.kind) && <SelectField label={t('foreignEntry.rate')} name={key + 'vat_rate'} value={item.vat_rate}
              error={fieldError(key + 'vat_rate')} onChange={e => line(index, { vat_rate: e.target.value })}>
              {choose}
              {rates.map(value => <NativeSelectOption value={value} key={value}>{formatDecimal(value, locale)}%</NativeSelectOption>)}
            </SelectField>}
            {fields.lines.length > 1 && <Button variant="ghost" type="button" onClick={() => patch({ lines: fields.lines.filter((_, i) => i !== index) })}>
              {t('foreignEntry.remove', { number })}
            </Button>}
          </fieldset>;
        })}
        {fields.lines.length < 100 && <Button type="button" variant="outline" className="justify-self-start" onClick={() => patch({ lines: [...fields.lines, blankLine()] })}>
          {t('foreignEntry.more')}
        </Button>}
      </fieldset>
      <p className="foreign-note">{t('foreign.note')}</p>
    </> : <>
      <Treatment type={review.assessment.document_type} />
      <Review terms={review} />
      <Evidence terms={review} />
      <fieldset className="trade-form" disabled={busy}>
        <p>{t('foreignEntry.keep')}</p>
        <CheckField name="classification" checked={verified} onChange={e => setVerified(e.target.checked)}>{t('foreignEntry.checked')}</CheckField>
        <CheckField name="prior" checked={prior} onChange={e => setPrior(e.target.checked)}>{t('foreignEntry.earlier')}</CheckField>
      </fieldset>
    </>}
    {failure && <div ref={alert} tabIndex={-1}>
      <Failure error={failure} />
      {review && <p>{t('foreignEntry.recovery')}</p>}
    </div>}
    <div className="trade-tools">
      {review && <Button type="button" variant="outline" onClick={edit} disabled={busy}>{t('foreignEntry.edit')}</Button>}
      <Button type="submit" disabled={!allowed}>{t(!review ? 'foreignEntry.preview' : review.assessment.document_type ? 'foreignEntry.record' : 'foreignEntry.without')}</Button>
    </div>
  </form>;
}
