import { useEffect, useRef, useState, type ChangeEvent } from 'react';
import { formatEuro } from '@openfatture/domain/money';
import { useNavigate } from '@tanstack/react-router';
import { sessionEmail } from '@/auth';
import { CheckField, SelectField, TextField } from '@/components/form-fields';
import { FieldGroup, FieldLegend, FieldSet } from '@/components/ui/field';
import { NativeSelectOption as Option } from '@/components/ui/native-select';
import { useI18n, type MessageKey } from '@/i18n';
import {
  capital, companyDraft, companyFieldOf, companyFields, companyRequest, companyResume, enabledRegimes, registrationErrors,
  SPECIAL_REGIMES, stepFor, updateCompany, VAT_RATES, type CompanyAnswers, type CompanyField,
} from './company-model';
import { italianVat, paymentErrors } from './draft';
import { Actions, AddressFields, CompanyReview, LABELS, Progress, StepTitle, useScreenErrors, type ReviewProps, type Step } from './onboarding';

const labels: Record<CompanyField, MessageKey> = {
  ...LABELS, stamp_duty_policy: 'srl.vat.recharge', legal_form: 'srl.fields.legal_form', denomination: 'srl.fields.denomination', pec: 'srl.fields.pec',
  number: 'srl.fields.number', office: 'srl.fields.office', share_capital: 'srl.fields.share_capital', sole_shareholder: 'srl.fields.sole_shareholder',
  liquidation_status: 'srl.fields.liquidation_status', vat_default_rate: 'srl.fields.vat_default_rate', esigibilita_default: 'srl.fields.esigibilita_default',
  RF11: 'srl.fields.RF11', RF18: 'srl.fields.RF18',
};
type Fields = Pick<ReturnType<typeof useScreenErrors<CompanyField>>, 'shown' | 'leave'> & {
  answers: CompanyAnswers; set: (field: CompanyField, value: string) => void; managing?: boolean; bankLocked?: boolean;
};

export function CompanyFields({ answers: a, set, shown, leave, managing, bankLocked, step }: Fields & { step?: 'company' | 'billing' }) {
  const { t } = useI18n();
  const field = (name: CompanyField) => ({
    name, label: t(labels[name]), value: a[name], error: shown(name), onBlur: leave(name),
    onChange: (event: ChangeEvent<HTMLInputElement | HTMLSelectElement>) => set(name, event.target.value),
  });
  const select = (name: 'legal_form' | 'sole_shareholder' | 'liquidation_status' | 'esigibilita_default', options: readonly Exclude<CompanyAnswers[typeof name], ''>[]) =>
    <SelectField {...field(name)} disabled={managing && name === 'legal_form'}>
      {!a[name] && <Option value="">{t('srl.choose')}</Option>}
      {options.map(value => <Option value={value} key={value}>{t(`srl.options.${value}`)}</Option>)}
    </SelectField>;
  return <>
    {step !== 'billing' && <>
      <FieldGroup className="field-grid">
        {select('legal_form', ['srl', 'srls'])}
        <TextField {...field('denomination')} readOnly={managing} autoComplete="organization" />
        <TextField {...field('vat_number')} readOnly={managing} autoComplete="off" inputMode="numeric"
          onBlur={() => { set('vat_number', italianVat(a.vat_number)); leave('vat_number')(); }} />
        <TextField {...field('tax_code')} readOnly={managing} autoComplete="off" inputMode="numeric" />
        <TextField {...field('email')} type="email" autoComplete="email" />
        <TextField {...field('pec')} type="email" autoComplete="off" />
      </FieldGroup>
      <AddressFields field={field} company />
      <FieldSet className="address-fields">
        <FieldLegend>{t('srl.rea')}</FieldLegend>
        <FieldGroup className="field-grid">
          <TextField {...field('office')} autoCapitalize="characters" maxLength={2} autoComplete="off" />
          <TextField {...field('number')} maxLength={20} autoComplete="off" />
          <TextField {...field('share_capital')} inputMode="decimal" autoComplete="off" className="wide" />
          {select('sole_shareholder', ['SU', 'SM'])}
          {select('liquidation_status', ['LN', 'LS'])}
        </FieldGroup>
      </FieldSet>
    </>}
    {step !== 'company' && <>
      {managing && <h2>{t('srl.billing')}</h2>}
      <p className="onboarding-lead">{t('srl.lead')}</p>
      <FieldGroup className="field-grid">
        <SelectField {...field('vat_default_rate')}>{VAT_RATES.map(rate => <Option key={rate} value={rate}>{Number(rate)}%</Option>)}</SelectField>
        {select('esigibilita_default', ['I', 'D'])}
        <SelectField className="wide" {...field('stamp_duty_policy')} hint={t('onboarding.f.invoicing.stamp.hint')}>
          {(['absorb', 'charge_customer'] as const).map(value => <Option key={value} value={value}>{t(`srl.options.${value}`)}</Option>)}
        </SelectField>
      </FieldGroup>
      <FieldSet className="address-fields">
        <FieldLegend>{t('srl.special')}</FieldLegend>
        <p className="field-hint">{t('srl.specialHint')}</p>
        {SPECIAL_REGIMES.map(code => <CheckField key={code} name={code} checked={a[code] === 'yes'} error={shown(code)}
          onChange={event => set(code, event.target.checked ? 'yes' : 'no')}>{t(labels[code])}</CheckField>)}
      </FieldSet>
      {!managing && <TextField {...field('next_invoice_number')} inputMode="numeric" autoComplete="off" hint={t('srl.numberHint')} />}
      <TextField {...field('iban')} readOnly={bankLocked} autoComplete="off" autoCapitalize="characters" spellCheck={false} hint={t(bankLocked ? 'profile.bankLocked' : 'onboarding.f.invoicing.iban.hint')} />
    </>}
  </>;
}

export function CompanyDetails({ answers: a, busy, go, live = false }: { answers: CompanyAnswers; live?: boolean; busy?: boolean; go?: (step: Step) => void }) {
  const { t, locale } = useI18n();
  const none = t('onboarding.f.summary.none');
  const row = (key: CompanyField | 'seat' | 'special', value: string) => <>
    <dt>{t(key === 'seat' ? 'srl.seat' : key === 'special' ? 'srl.special' : labels[key])}</dt><dd>{value.trim() || none}</dd>
  </>;
  const heading = (step: 'company' | 'billing') => <div className="summary-heading">
    <h2 id={step}>{t(`srl.${step}`)}</h2>
    {go && <button type="button" className="link-button" disabled={busy} onClick={() => go(step)}>{t('onboarding.f.summary.edit')}<span className="sr-only"> {t(`srl.${step}`)}</span></button>}
  </div>;
  const paid = capital(a);
  return <>
    <section className="summary-section" aria-labelledby="company">
      {heading('company')}
      <dl>
        {row('legal_form', t(`srl.options.${a.legal_form}`))}
        {row('denomination', a.denomination)}
        {row('vat_number', italianVat(a.vat_number))}
        {row('tax_code', a.tax_code)}
        {row('seat', `${a.street.trim()}${a.street_number.trim() ? ' ' + a.street_number.trim() : ''}, ${a.postal_code} ${a.city.trim()} (${a.province.toUpperCase()})`)}
        {row('email', a.email)}
        {row('pec', a.pec)}
        {row('number', [a.office.trim().toUpperCase(), a.number.trim()].filter(Boolean).join(' · '))}
        {row('share_capital', paid ? formatEuro(paid, locale) : '')}
        {row('sole_shareholder', a.sole_shareholder && t(`srl.options.${a.sole_shareholder}`))}
        {row('liquidation_status', a.liquidation_status && t(`srl.options.${a.liquidation_status}`))}
      </dl>
    </section>
    <section className="summary-section" aria-labelledby="billing">
      {heading('billing')}
      <dl>
        {row('vat_default_rate', `RF01 · ${Number(a.vat_default_rate)}%`)}
        {row('esigibilita_default', t(`srl.options.${a.esigibilita_default}`))}
        {row('stamp_duty_policy', t(`srl.options.${a.stamp_duty_policy}`))}
        {row('special', enabledRegimes(a).join(' · '))}
        {go && row('next_invoice_number', `FV · ${Number(a.next_invoice_number)}`)}
        {row('iban', a.iban.replace(/\s+/g, '').toUpperCase())}
      </dl>
    </section>
    <section className="setup-tip">
      <p>{t(live ? 'direct.registerNote' : 'srl.activation')}</p>
      <a href={`/docs/${locale}/api/sdicoop/`} target="_blank" rel="noopener">{t('srl.guide')} <span className="sr-only">{t('signup.newTab')}</span></a>
    </section>
  </>;
}

type WizardProps = ReviewProps & { step: 'company' | 'billing' | 'review' };
export default function CompanyWizard({ step, go, draft, update, ...props }: WizardProps) {
  const { t, locale } = useI18n();
  const navigate = useNavigate();
  const [server, setServer] = useState<Partial<Record<CompanyField, string>>>({});
  const root = useRef<HTMLDivElement>(null);
  const fix = useRef<CompanyField>(undefined);
  const answers = companyDraft(draft.s, sessionEmail());
  const resume = companyResume(answers);
  const redirect = (step === 'review' && resume !== 'review') || (step === 'billing' && resume === 'company') ? resume : undefined;
  useEffect(() => {
    if (redirect) void navigate({ to: '/onboarding/$step', params: { step: redirect }, replace: true });
    else {
      const field = fix.current;
      fix.current = undefined;
      const title = root.current?.querySelector('h1');
      (field && root.current?.querySelector<HTMLElement>(`[name="${field}"]`) || title)?.focus();
      if (title) document.title = `${title.textContent} · OpenFatture`;
    }
  }, [step, navigate, redirect]);
  if (redirect) return <p role="status">{t('common.loadingWorkspaceEllipsis')}</p>;
  const set = (key: CompanyField, value: string) => {
    update(current => ({ ...current, last: 'S', s: updateCompany(companyDraft(current.s, sessionEmail()), key, value, locale) }));
    if (value !== answers[key]) setServer(current => ({ ...current, [key]: undefined }));
  };
  return <div ref={root}>
    {step === 'review' ? <CompanyReview {...props} draft={draft} update={update} request={account => companyRequest(answers, account)}
      fieldOf={companyFieldOf} fieldLabel={key => labels[key]} local={{ ...registrationErrors(answers), ...paymentErrors(answers) }}
      onRefused={setServer} onFix={key => { fix.current = key; go(stepFor(key)); }} onBack={() => go('billing')} lead={t('srl.review')}>
      {busy => <CompanyDetails answers={answers} busy={busy} go={go} />}
    </CompanyReview> : <CompanyStep key={step} step={step} go={go} answers={answers} set={set} server={server} />}
  </div>;
}

function CompanyStep({ answers, step, set, go, server }: Pick<Fields, 'answers' | 'set'> & {
  step: 'company' | 'billing'; go: ReviewProps['go']; server: Partial<Record<CompanyField, string>>;
}) {
  const { t } = useI18n();
  const first = step === 'company';
  const errors = first ? registrationErrors(answers) : paymentErrors(answers);
  const { form, check, shown, leave, summary } = useScreenErrors<CompanyField>(errors, companyFields, server);
  return <form ref={form} noValidate onSubmit={event => { if (check(event)) go(first ? 'billing' : 'review'); }}>
    <StepTitle>{t(`srl.${step}`)}</StepTitle>
    <Progress index={first ? 1 : 2} />
    {first && <><p className="onboarding-lead">{t('srl.registration')}</p><p className="field-hint">{t('onboarding.f.local')}</p></>}
    {summary && <p className="form-summary" role="alert">{t('onboarding.f.errors.summary')}</p>}
    <CompanyFields step={step} answers={answers} set={set} shown={shown} leave={leave} />
    <Actions onBack={() => go(first ? 'start' : 'company')} next={t('onboarding.continue')} />
  </form>;
}
