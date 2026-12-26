import { useQuery } from '@tanstack/react-query';
import { unwrap, v1 } from '@/api/v1-client';
import { CheckField, SelectField, TextField } from '@/components/form-fields';
import { FieldGroup } from '@/components/ui/field';
import { NativeSelectOption } from '@/components/ui/native-select';
import { useI18n } from '@/i18n';
import { VAT_RATES } from '../onboarding/company-model';
import { invoiceChoices, type EditorDraft, type Invoice, type InvoiceChoices, type LineDraft } from './model';
import { Failure } from './routes';
import type { useInvoiceSeries } from './series-query';
import { SeriesSelector } from './series';
import { acceptsNature, docLabel, needsDutyDecision, needsReference, regimeLabel, type TaxField } from './vat-model';

type Props = {
  draft: EditorDraft; enabled?: readonly string[]; shown: (name: TaxField) => string | undefined;
};
type ChoicesProps = Props & { choose: (changes: Partial<InvoiceChoices>) => void };
export function DocumentFields({ register, draft, enabled, choose, shown, held, note }: ChoicesProps & {
  register: ReturnType<typeof useInvoiceSeries>; held: boolean; note: boolean;
}) {
  const { t } = useI18n();
  const { document, operation, series } = invoiceChoices(draft);
  // A TD24 supplied by an integration can have delivery documents the editor does not manage.
  const fixedType = note || document === 'TD24' || held;
  return <FieldGroup className="field-grid">
    <SelectField name="document" label={t('invoices.document.type')} value={document} disabled={fixedType}
      error={shown('document')} onChange={event => choose({ document: event.target.value })}>
      {fixedType ? <NativeSelectOption value={document}>{t(docLabel(document as Invoice['document_type']))}</NativeSelectOption> : <>
        <NativeSelectOption value="TD01">{t('srl.doc.TD01')}</NativeSelectOption>
        <NativeSelectOption value="TD02" disabled={!!operation}>{t('srl.doc.TD02')}</NativeSelectOption>
      </>}
    </SelectField>
    <SeriesSelector register={register} value={series} disabled={held} error={shown('series')} choose={series => choose({ series })} />
    {(operation || !!enabled?.length) && <SelectField className="wide" name="operation" label={t('srl.vat.operation')} value={operation}
      disabled={note || held || !enabled || document === 'TD24'} error={shown('operation')} onChange={event => choose({ operation: event.target.value })}
      hint={operation ? t(operation === 'RF11' ? 'srl.vat.travel' : 'srl.vat.exempt') : undefined}>
      <NativeSelectOption value="">{t('invoices.document.rf01')}</NativeSelectOption>
      {operation && !enabled?.includes(operation) && <NativeSelectOption value={operation} disabled>{t(regimeLabel(operation))}</NativeSelectOption>}
      {enabled?.map(code => <NativeSelectOption value={code} key={code} disabled={document === 'TD02' || document === 'TD24'}>{t(regimeLabel(code))}</NativeSelectOption>)}
    </SelectField>}
  </FieldGroup>;
}

export function DutyFields({ draft, shown, choose }: ChoicesProps) {
  const { t } = useI18n();
  const { operation, duty, nb1, recharge } = invoiceChoices(draft);
  const decision = operation === 'RF11' && needsDutyDecision(draft);
  if (!operation && !duty && !recharge && !nb1 && !draft.lines.some(line => line.vat === '0.00')) return null;
  return <>
    {(decision || duty) && <SelectField name="duty" label={t('srl.vat.duty')} value={duty} error={shown('duty')}
      onChange={event => choose({ duty: event.target.value as InvoiceChoices['duty'] })}>
      <NativeSelectOption value="">{t(decision ? 'srl.choose' : 'srl.vat.automatic')}</NativeSelectOption>
      {(decision || duty === 'yes') && <NativeSelectOption value="yes" disabled={!decision}>{t('srl.vat.applies')}</NativeSelectOption>}
      {(operation === 'RF11' || duty === 'no') && <NativeSelectOption value="no" disabled={operation !== 'RF11'}>{t('srl.vat.absent')}</NativeSelectOption>}
    </SelectField>}
    {(operation === 'RF18' || nb1) && <CheckField name="nb1" checked={nb1} disabled={draft.extra.type === 'credit_note' || draft.extra.type === 'debit_note'} error={shown('nb1')}
      onChange={event => choose({ nb1: event.target.checked })}>{t('srl.vat.nb1')}</CheckField>}
    {(recharge || (!nb1 && (operation !== 'RF11' || duty === 'yes'))) && <SelectField name="recharge" label={t('srl.vat.recharge')}
      value={recharge} error={shown('recharge')} onChange={event => choose({ recharge: event.target.value as InvoiceChoices['recharge'] })}>
      <NativeSelectOption value="">{t(draft.extra.type === 'credit_note' ? 'srl.vat.automatic' : 'srl.vat.profile')}</NativeSelectOption>
      <NativeSelectOption value="yes">{t('srl.options.charge_customer')}</NativeSelectOption>
      <NativeSelectOption value="no">{t('srl.options.absorb')}</NativeSelectOption>
    </SelectField>}
  </>;
}

export function VatFields({ draft, enabled, shown, line, update, leave, rate }: Props & {
  line: LineDraft; update: (values: Partial<LineDraft>, id: TaxField) => void; leave: (name: TaxField) => () => void; rate?: string;
}) {
  const { t, locale } = useI18n();
  const { operation } = invoiceChoices(draft);
  const zero = line.vat === '0.00';
  const foreign = draft.customerType === 'foreign_business';
  const rates: readonly string[] = operation || foreign ? [] : VAT_RATES;
  const list = useQuery({ queryKey: ['v1', 'codes', 'natura'], enabled: zero, staleTime: Infinity,
    queryFn: () => unwrap(v1().GET('/v1/meta/codes/{list}', { params: { path: { list: 'natura' } } })),
  });
  const natures = list.data?.entries.filter(entry => entry.status === 'active' && acceptsNature(entry.code, operation, draft.customerType, enabled?.includes('RF11'))) ?? [];
  const selected = natures.find(entry => entry.code === line.nature);
  const vatId = `${line.key}:vat` as const;
  const natureId = `${line.key}:nature` as const;
  const referenceId = `${line.key}:reference` as const;
  return <>
    <SelectField name={vatId} label={t('invoices.editor.line.vat')} value={line.vat} error={shown(vatId)} onBlur={leave(vatId)}
      onChange={event => update({ vat: event.target.value, nature: '', reference: '' }, vatId)}>
      <NativeSelectOption value="">{operation || foreign ? t('srl.choose') : [t('invoices.editor.line.vatDefault'), rate && `${Number(rate)}%`].filter(Boolean).join(' · ')}</NativeSelectOption>
      {line.vat && !zero && !rates.includes(line.vat) && <NativeSelectOption value={line.vat}>{t('invoices.editor.line.rate', { rate: Number(line.vat) })}</NativeSelectOption>}
      {rates.map(value => <NativeSelectOption key={value} value={value}>{t('invoices.editor.line.rate', { rate: Number(value) })}</NativeSelectOption>)}
      <NativeSelectOption value="0.00">{t('srl.vat.zero')}</NativeSelectOption>
    </SelectField>
    {zero && <SelectField name={natureId} label={t('srl.vat.nature')} value={line.nature ?? ''} disabled={!list.data}
      error={shown(natureId)} hint={selected && selected.label[locale].length > 26 ? selected.label[locale] : undefined} onBlur={leave(natureId)}
      onChange={event => update({ nature: event.target.value, reference: '' }, natureId)}>
      <NativeSelectOption value="">{t(list.isPending ? 'invoices.loading' : 'srl.choose')}</NativeSelectOption>
      {line.nature && !selected && <NativeSelectOption value={line.nature} disabled>{line.nature}</NativeSelectOption>}
      {natures.map(entry => <NativeSelectOption key={entry.code} value={entry.code}>{entry.code} · {entry.label[locale]}</NativeSelectOption>)}
    </SelectField>}
    {zero && list.error && <Failure error={list.error} retry={() => void list.refetch()} />}
    {(zero || line.reference) && <TextField name={referenceId} label={t('srl.vat.reference')} className="wide" maxLength={100}
      error={shown(referenceId)} hint={t(needsReference(operation, line) ? 'srl.vat.referenceHint' : 'onboarding.f.optional')}
      value={line.reference ?? ''} onChange={event => update({ reference: event.target.value }, referenceId)} onBlur={leave(referenceId)} />}
  </>;
}
