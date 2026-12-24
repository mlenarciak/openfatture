import { Plus, Trash2 } from 'lucide-react';
import { validatePartitaIva } from '@openfatture/domain/identifiers';
import { SelectField, TextField } from '@/components/form-fields';
import { NativeSelectOption } from '@/components/ui/native-select';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/i18n';
import { AmountField } from './money';
import { type Form, positive, product, scheduled, type Row } from './delivery-form';
import type { Note, Place } from './delivery-model';

type Props = { data: Form; update: (patch: Partial<Form>) => void; check: boolean };

function Address({ value, change, prefix, check }: {
  value: Place; change: (address: Place) => void; prefix: string; check: boolean;
}) {
  const { t } = useI18n();
  const required = t('shipment.required');
  const error = (valid: boolean, reason: string = required) => check && !valid ? reason : undefined;
  return <div className="shipment-grid">
    <TextField name={prefix + 'street'} label={t('onboarding.f.identity.address.street')} className="shipment-wide"
      maxLength={60} value={value.street} onChange={event => change({ ...value, street: event.target.value })} error={error(!!value.street.trim())} />
    <TextField name={prefix + 'street_number'} label={t('onboarding.f.identity.address.number')} maxLength={8}
      value={value.street_number ?? ''} onChange={event => change({ ...value, street_number: event.target.value })} />
    <TextField name={prefix + 'postal_code'} label={t('onboarding.f.identity.address.postalCode')} inputMode="numeric"
      maxLength={5} value={value.postal_code} onChange={event => change({ ...value, postal_code: event.target.value })}
      error={error(/^\d{5}$/.test(value.postal_code), t('shipment.cap'))} />
    <TextField name={prefix + 'city'} label={t('onboarding.f.identity.address.city')} maxLength={60}
      value={value.city} onChange={event => change({ ...value, city: event.target.value })} error={error(!!value.city.trim())} />
    <TextField name={prefix + 'province'} label={t('onboarding.f.identity.address.province')} maxLength={2}
      value={value.province} onChange={event => change({ ...value, province: event.target.value.toUpperCase() })}
      error={error(/^[A-Z]{2}$/.test(value.province), t('customers.errors.province'))} />
  </div>;
}

export function Shipping({ data, update, check, row }: Props & { row?: Note }) {
  const { t } = useI18n();
  const { carrier, destination, weight, packages, appearance, freight, transport_by } = data;
  const starts = scheduled(data, row);
  const required = t('shipment.required');
  return <>
    <section className="trade-sheet">
      <h2>{t('ddt.destination')}</h2>
      <Button type="button" className="shipment-action" variant="outline" disabled={!data.customer}
        onClick={() => data.customer && update({ destination: data.customer.address })}>{t('shipment.copy')}</Button>
      <Address prefix="to_" value={destination} change={value => update({ destination: value })} check={check} />
    </section>
    <section className="trade-sheet">
      <h2>{t('shipment.shipping')}</h2>
      <div className="shipment-grid">
        <SelectField name="transport_by" label={t('ddt.transport')} value={transport_by}
          onChange={event => update({ transport_by: event.target.value as Form['transport_by'] })}>
          {(['seller', 'buyer', 'carrier'] as const).map(value => <NativeSelectOption key={value} value={value}>{t(`ddt.by.${value}`)}</NativeSelectOption>)}
        </SelectField>
        <SelectField name="freight" label={t('shipment.freight')} value={freight}
          onChange={event => update({ freight: event.target.value as Form['freight'] })}>
          <NativeSelectOption value="">{t('shipment.none')}</NativeSelectOption>
          {(['prepaid', 'collect'] as const).map(value => <NativeSelectOption key={value} value={value}>{t(`ddt.freight.${value}`)}</NativeSelectOption>)}
        </SelectField>
        <TextField type="time" name="departure" label={t('shipment.time')} value={data.time} hint={t('shipment.clock')}
          onChange={event => update({ time: event.target.value })}
          error={data.time && (!starts || Date.parse(starts) <= Date.now()) ? t('shipment.badTime') : undefined} />
        <TextField name="packages" label={t('shipment.packages')} inputMode="numeric" maxLength={6} value={packages}
          onChange={event => update({ packages: event.target.value })} error={check && !/^[1-9]\d{0,5}$/.test(packages) ? t('shipment.count') : undefined} />
        <TextField name="appearance" label={t('shipment.appearance')} maxLength={80} value={appearance}
          onChange={event => update({ appearance: event.target.value })} error={check && !appearance.trim() ? required : undefined} />
        <AmountField name="weight" label={t('shipment.weight')} kind="quantity" amount={weight}
          onAmount={weight => update({ weight })} error={check && weight.text && !positive(weight) ? t('shipment.positive') : undefined} />
      </div>
      {transport_by === 'carrier' && <fieldset className="shipment-carrier">
        <legend>{t('ddt.by.carrier')}</legend>
        <div className="shipment-grid">
          <TextField name="carrier_name" label={t('shipment.carrier')} maxLength={80} value={carrier.name}
            onChange={event => update({ carrier: { ...carrier, name: event.target.value } })}
            error={check && !carrier.name.trim() ? required : undefined} />
          <TextField name="carrier_vat" label={t('shipment.vat')} inputMode="numeric" value={carrier.vat_number} maxLength={11}
            onChange={event => update({ carrier: { ...carrier, vat_number: event.target.value } })}
            error={check && !validatePartitaIva(carrier.vat_number).valid ? t('customers.errors.vatNumber') : undefined} />
        </div>
        <Address prefix="carrier_" value={carrier.address} change={address => update({ carrier: { ...carrier, address } })} check={check} />
      </fieldset>}
    </section>
  </>;
}

export function GoodsFields({ data: { lines }, update, check }: Props) {
  const { t, locale } = useI18n();
  const positiveMessage = t('shipment.positive');
  return <section className="trade-sheet">
    <h2>{t('ddt.goods')}</h2>
    <p className="field-hint">{t('shipment.goodsHint')}</p>
    {lines.map((row, i) => {
      const set = (patch: Partial<Row>) => update({ lines: lines.map(line => line === row ? { ...line, ...patch } : line) });
      return <fieldset className="shipment-line" key={row.key}>
        <legend>{t('shipment.item', { number: i + 1 })}</legend>
        <div className="shipment-grid">
          <TextField name={`description-${i}`} label={t('invoices.editor.line.description')} className="shipment-wide"
            value={row.description} maxLength={1000} error={check && !row.description.trim() ? t('shipment.required') : undefined}
            onChange={event => set({ description: event.target.value })} />
          <TextField name={`code-${i}`} label={t('shipment.code')} value={row.item_code ?? ''} maxLength={35}
            error={check && row.item_code?.trim() && !/^[\x21-\x7E]{1,35}$/.test(row.item_code.trim()) ? t('shipment.badCode') : undefined}
            onChange={event => set({ item_code: event.target.value })} />
          <TextField name={`unit-${i}`} label={t('shipment.unit')} value={row.unit} maxLength={10}
            error={check && !row.unit.trim() ? t('shipment.required') : undefined} onChange={event => set({ unit: event.target.value })} />
          <AmountField name={`qty-${i}`} kind="quantity" label={t('invoices.editor.line.quantity')} amount={row.quantity}
            error={check && !positive(row.quantity) ? positiveMessage : undefined} onAmount={quantity => set({ quantity })} />
          <AmountField name={`price-${i}`} kind="price" label={t('invoices.editor.line.price')} amount={row.unit_price}
            error={check && !positive(row.unit_price) ? positiveMessage : undefined} onAmount={unit_price => set({ unit_price })} />
          <SelectField name={`vat-${i}`} className="shipment-wide" label={t('invoices.editor.line.vat')} value={row.vat_rate}
            error={check && !row.vat_rate ? t('shipment.required') : undefined}
            onChange={event => set({ vat_rate: event.target.value as Row['vat_rate'] })}>
            <NativeSelectOption value="">{t('shipment.selectVat')}</NativeSelectOption>
            {(['22.00', '10.00', '5.00', '4.00'] as const).map(value =>
              <NativeSelectOption key={value} value={value}>{t('invoices.editor.line.rate', { rate: Number(value) })}</NativeSelectOption>)}
          </SelectField>
        </div>
        {lines.length > 1 && <Button type="button" variant="outline" size="sm" className="shipment-action"
          onClick={() => update({ lines: lines.filter(line => line !== row) })}>
          <Trash2 aria-hidden="true" size={16} />{t('shipment.remove', { number: i + 1 })}
        </Button>}
      </fieldset>;
    })}
    <Button type="button" variant="outline" className="shipment-action" disabled={lines.length >= 50}
      onClick={() => update({ lines: [...lines, product(locale)] })}><Plus aria-hidden="true" />{t('invoices.editor.line.add')}</Button>
  </section>;
}
