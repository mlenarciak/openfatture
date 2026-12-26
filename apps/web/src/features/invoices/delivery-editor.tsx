import './delivery-form.css';
import { useEffect, useRef, useState } from 'react';
import { useBlocker, useNavigate } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import { markUnsaved } from '@/api';
import { unwrap } from '@/api/v1-client';
import { TextField, useFocusFirstError } from '@/components/form-fields';
import { Button } from '@/components/ui/button';
import { LocalizedError, useI18n } from '@/i18n';
import { useReviewedWrite, type Commercial, type Operator } from './commercial-workspace';
import { CustomerPicker } from './customers';
import { currentNote } from './delivery-actions';
import { GoodsFields, Shipping } from './delivery-fields';
import { initial, place, prepare, sameBuyer, type Buyer, type Form } from './delivery-form';
import { address, changed, inspectNote, invalid, reviewed, validReference, type Note } from './delivery-model';
import { Failure, PageTitle } from './routes';
import { today } from './series-query';

type Props = { workspace: Commercial; owner: Operator; row?: Note; close?: () => void };
export default function DeliveryEditor({ workspace, owner, row, close }: Props) {
  const { t, locale } = useI18n();
  const { api, live, company, keys, rights } = workspace;
  const [clean] = useState(() => initial(locale, row));
  const [data, setData] = useState(clean);
  const [check, setCheck] = useState(false);
  const navigate = useNavigate();
  const cache = useQueryClient();
  const { busy, failure, run } = useReviewedWrite();
  const { form, focusFirstError } = useFocusFirstError();
  const dirty = useRef(false);
  const leaving = useRef(false);
  dirty.current = !leaving.current && JSON.stringify(clean) !== JSON.stringify(data);
  const leave = () => !dirty.current || window.confirm(t('invoices.editor.leave'));
  useBlocker({ shouldBlockFn: ({ current, next }) => current.pathname !== next.pathname && !leave(), enableBeforeUnload: () => dirty.current });
  useEffect(() => { markUnsaved(dirty.current); });
  useEffect(() => () => markUnsaved(false), []);
  useEffect(() => { form.current?.querySelector('h1')?.focus(); }, [form]);
  const update = (patch: Partial<Form>) => setData(value => ({ ...value, ...patch }));
  const buyerChanged = () => new LocalizedError('shipment.changed');
  const label = t(row ? 'shipment.edit' : 'shipment.create');
  const scheduledDay = today();
  async function save(signal: AbortSignal) {
    const proposal = prepare(data, row);
    if (!proposal || !data.customer || !rights.prepareDelivery) throw invalid();
    await workspace.operator(signal, owner);
    if (row && changed(row, await currentNote(workspace, row.id, signal))) throw invalid();
    const id = data.customer.id;
    const saved = workspace.customerAt(await unwrap(api.GET('/v1/customers/{id}', { params: { path: { id } }, signal })), id);
    if (saved.type !== 'it_business' || !sameBuyer(data.customer, saved)) {
      cache.removeQueries({ queryKey: keys.customers(company), type: 'inactive' });
      await cache.invalidateQueries({ queryKey: keys.customers(company) });
      throw buyerChanged();
    }
    if (signal.aborted || !prepare(data, row)) throw invalid();
    const result = await inspectNote(row ? await unwrap(api.POST('/v1/delivery_notes/{id}/revisions', {
      params: { path: { id: row.id } }, body: { ...reviewed(row), details: proposal.details }, signal,
    })) : await unwrap(api.POST('/v1/delivery_notes', { body: proposal, signal })), workspace, row?.id);
    if (result.reference !== proposal.reference || result.details.customer !== id || (!row &&
        (result.created.actor.type !== 'user' || result.created.actor.id !== owner.subject)) ||
        (row && result.version <= row.version)) throw invalid();
    if (signal.aborted) return;
    leaving.current = true;
    dirty.current = false;
    markUnsaved(false);
    cache.setQueryData([...keys.deliveries(company), 'detail', owner.subject, result.id], result);
    await cache.invalidateQueries({ queryKey: [...keys.deliveries(company), 'list'] });
    if (signal.aborted) return;
    if (row) close?.();
    else await navigate({ to: live ? '/reale/ddt/$id' : '/ddt/$id', params: { id: result.id }, replace: true, state: { workspaceCompany: company } });
  }
  const choose = (customer?: Buyer) => update({ customer, destination: customer?.address ?? place() });
  return <form className="shipment-form" ref={form} aria-label={label} noValidate onSubmit={event => {
    event.preventDefault();
    // Keep controls focusable while reporting local validation errors.
    setCheck(true);
    if (!prepare(data, row)) { focusFirstError(); return; }
    void run(save);
  }}>
    <PageTitle text={label}>{label}</PageTitle>
    <p>{t('shipment.intro')}</p>
    <fieldset disabled={busy}>
      <section className="trade-sheet">
        <h2>{t('shipment.order')}</h2>
        <div className="shipment-grid">
          <TextField name="reference" label={t('ddt.reference')} autoComplete="off" maxLength={48} readOnly={!!row}
            hint={t(row ? 'shipment.fixed' : 'shipment.referenceHint')} value={data.reference}
            onChange={event => update({ reference: event.target.value })} error={check && !validReference(data.reference.trim()) ? t('shipment.referenceError') : undefined} />
          <TextField name="deliveryDay" type="date" label={t('shipment.date')} min={scheduledDay} max="2999-12-31"
            value={data.date} onChange={event => update({ date: event.target.value })}
            error={check && (data.date < scheduledDay || data.date > '2999-12-31') ? t('shipment.dateError') : undefined} />
        </div>
        <CustomerPicker company={company} chosen={data.customer} businessOnly error={check && !data.customer ? t('shipment.buyerError') : undefined}
          onChoose={next => {
            if (!next) return choose();
            if ('id' in next && next.type === 'it_business') {
              const { id, name, address, vat_number, tax_code } = next;
              choose({ id, name, address, vat_number, tax_code });
            }
          }} />
        {data.customer && <p className="field-hint">{t('ddt.vat', { vat: data.customer.vat_number })} · {address(data.customer.address)}</p>}
      </section>
      <Shipping data={data} update={update} check={check} row={row} />
      <GoodsFields data={data} update={update} check={check} />
    </fieldset>
    {check && !prepare(data, row) && <p role="alert" className="field-error">{t('shipment.invalid')}</p>}
    {failure && <Failure error={failure} />}
    <div className="trade-tools">
      <Button type="submit" disabled={busy}>{t(busy ? 'ddt.pending' : row ? 'shipment.revise' : 'shipment.save')}</Button>
      {row && <Button type="button" disabled={busy} variant="outline" onClick={() => { if (leave()) close?.(); }}>{t('shipment.cancel')}</Button>}
    </div>
  </form>;
}
