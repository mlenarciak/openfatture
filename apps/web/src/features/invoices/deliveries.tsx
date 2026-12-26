import './commercial.css';
import './delivery.css';
import './delivery-billing.css';
import { lazy, Suspense, useEffect, useRef, useState } from 'react';
import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ArrowLeft, ArrowUpRight, FilePlus2, PencilLine, RefreshCw } from 'lucide-react';
import { unwrap } from '@/api/v1-client';
import { SelectField, TextField } from '@/components/form-fields';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { NativeSelectOption } from '@/components/ui/native-select';
import { INTL_LOCALE, ROME_TIME_ZONE, useI18n } from '@/i18n';
import { useCommercial, type Commercial, type Operator } from './commercial-workspace';
import { currentNote, DeliveryActions } from './delivery-actions';
import { address, canBill, inspectRegister, states, validNote, validNumber, validReference, type Filters, type Note } from './delivery-model';
import { DeliveryPdf } from './delivery-pdf';
import { TestBadge } from './invoice-page';
import { euro, formatAmount } from './money';
import { Pager, usePages } from './pagination';
import { Failure, PageTitle, Pending } from './routes';

const Billing = lazy(() => import('./delivery-billing'));
const History = lazy(() => import('./delivery-history'));
const DeliveryEditor = lazy(() => import('./delivery-editor'));
const target = (live: boolean) => live ? '/reale/ddt/$id' : '/ddt/$id';
function State({ value }: { value: Note['status'] }) {
  const { t } = useI18n();
  return <Badge variant={value === 'dispatched' ? 'default' : 'secondary'} data-ddt={value}>{t(`ddt.status.${value}`)}</Badge>;
}

function List({ workspace }: { workspace: Commercial }) {
  const { t, date } = useI18n();
  const { api, company, live, keys, rights } = workspace;
  const [status, setStatus] = useState<Note['status'] | 'available' | ''>('');
  const [month, setMonth] = useState('');
  const [input, setInput] = useState('');
  const [kind, setKind] = useState<'reference' | 'number'>('reference');
  const [search, setSearch] = useState('');
  const editing = input.trim() !== search;
  const valid = (!month || /^\d{4}-(0[1-9]|1[0-2])$/.test(month)) &&
    (!input.trim() || (kind === 'number' ? validNumber(input.trim()) : validReference(input.trim())));
  const filters: Filters = {
    ...(status === 'available' ? { available: 'true' } : status ? { status } : {}),
    ...(month && { month }), ...(search && { [kind]: search }),
  };
  const pages = usePages(JSON.stringify(filters));
  const items = useQuery({ queryKey: [...keys.deliveries(company), 'list', filters, pages.cursor], retry: false, gcTime: 0,
    enabled: valid && !editing, queryFn: async ({ signal }) => inspectRegister(await unwrap(api.GET('/v1/delivery_notes', {
      params: { query: { ...filters, cursor: pages.cursor, limit: 20 } }, signal,
    })), workspace, filters, pages.cursor),
  });
  return <div className="invoice-page trade-work">
    <div className="page-heading">
      <PageTitle text={t('ddt.list')}>{t('ddt.list')}</PageTitle>
      {!live && <TestBadge />}
      {rights.prepareDelivery && <Button asChild><Link to={target(live)} params={{ id: 'nuovo' }} state={{ workspaceCompany: company }}>
        <FilePlus2 aria-hidden="true" />{t('shipment.create')}
      </Link></Button>}
    </div>
    <p>{t('ddt.lead')}</p>
    <div ref={pages.top} tabIndex={-1}><form className="trade-tools ddt-tools" onSubmit={event => {
      event.preventDefault();
      if (valid && editing) setSearch(input.trim());
      else if (valid && pages.index === 1) void items.refetch();
      else if (valid) pages.reset();
    }}>
      <SelectField label={t('ddt.filter')} value={status} onChange={event => setStatus(event.target.value as typeof status)}>
        <NativeSelectOption value="">{t('ddt.all')}</NativeSelectOption>
        {states.map(value => <NativeSelectOption key={value} value={value}>{t(`ddt.status.${value}`)}</NativeSelectOption>)}
        <NativeSelectOption value="available">{t('ddt.available')}</NativeSelectOption>
      </SelectField>
      <TextField type="month" label={t('ddt.month')} value={month} onChange={event => setMonth(event.target.value)} />
      <SelectField label={t('ddt.kind')} value={kind} onChange={event => { setInput(''); setSearch(''); setKind(event.target.value as typeof kind); }}>
        <NativeSelectOption value="reference">{t('ddt.reference')}</NativeSelectOption>
        <NativeSelectOption value="number">{t('ddt.number')}</NativeSelectOption>
      </SelectField>
      <TextField label={t('ddt.find')} autoComplete="off" type="search" value={input} onChange={event => setInput(event.target.value)} />
      <Button variant="outline" type="submit" disabled={!valid || (!editing && items.isFetching)}>
        <RefreshCw aria-hidden="true" />{t(editing ? 'ddt.apply' : 'ddt.refresh')}
      </Button>
    </form></div>
    {!valid ? <p className="field-hint">{t('ddt.badFilter')}</p> : editing ? null : items.isPending ? <Pending /> : items.error
      ? <Failure error={items.error} retry={() => void items.refetch()} /> : items.data.data.length ? <ul className="trade-list">
        {items.data.data.map(row => <li key={row.id}><Link to={target(live)} params={{ id: row.id }} state={{ workspaceCompany: company }}>
          <div><strong>{row.number ?? row.reference}</strong><span>{row.customer_name}</span></div>
          <div><span>{date(row.date, 'numeric')}</span>{row.number && <small>{row.reference}</small>}</div>
          <State value={row.status} />
          <small className="money">{row.status === 'dispatched' && t(row.available ? 'ddt.available' : 'ddt.full')}</small>
          <ArrowUpRight aria-hidden="true" size={16} />
        </Link></li>)}
      </ul> : <p>{t('ddt.empty')}</p>}
    {valid && !editing && <Pager pages={pages} next={items.data?.next_cursor} />}
  </div>;
}

function Shipment({ row }: { row: Note }) {
  const { t, locale, date } = useI18n();
  const stamp = new Intl.DateTimeFormat(INTL_LOCALE[locale], { dateStyle: 'medium', timeStyle: 'medium', timeZone: ROME_TIME_ZONE });
  const { details, issuer, buyer, status } = row;
  const { shipping: s } = details;
  const proof = row.dispatch ?? row.cancellation;
  const quantity = (amount: string) => formatAmount(amount, locale, 'quantity');
  return <section className="trade-sheet">
    <h2>{t('ddt.shipment', { date: date(details.date, 'long') })}</h2>
    <div className="trade-parties">
      <div><span>{t('ddt.seller')}</span><strong>{issuer.identity.name.denomination}</strong>
        <span>{t('ddt.vat', { vat: issuer.identity.vat_number })}</span><span>{address(issuer.seat)}</span></div>
      <div><span>{t('ddt.buyer')}</span><strong>{buyer.name}</strong>
        <span>{t('ddt.vat', { vat: buyer.vat_number })}</span><span>{address(buyer.address)}</span></div>
      <div><span>{t('ddt.destination')}</span><strong>{address(s.destination)}</strong></div>
      <div><span>{t('ddt.transport')}</span><strong>{t(`ddt.by.${s.transport_by}`)}</strong>
        {s.starts_at && <span>{t('ddt.starts', { time: stamp.format(new Date(s.starts_at)) })}</span>}
        {s.freight && <span>{t(`ddt.freight.${s.freight}`)}</span>}
      </div>
      {s.carrier && <div><span>{t('ddt.by.carrier')}</span><strong>{s.carrier.name}</strong>
        <span>{t('ddt.vat', { vat: s.carrier.vat_number })}</span><span>{address(s.carrier.address)}</span></div>}
      <div><span>{t('ddt.packages', { count: s.packages })}</span><strong>{s.appearance}</strong>
        {s.weight_kg && <span>{t('ddt.weight', { weight: quantity(s.weight_kg) })}</span>}</div>
    </div>
    <h2>{t('ddt.goods')}</h2>
    <ol className="ddt-lines">
      {details.lines.map((line, i) => <li key={i}>
        <div><strong>{line.description}</strong>{line.item_code && <code>{line.item_code}</code>}</div>
        <div className="ddt-measure">
          <strong>{quantity(line.quantity)} {line.unit}</strong>
          <span>{t('ddt.price', { price: euro(line.unit_price, locale), rate: quantity(line.vat_rate) })}</span>
        </div>
        {status === 'dispatched' && <p>{t('ddt.split', {
          committed: quantity(row.quantities[i]!.committed), remaining: quantity(row.quantities[i]!.remaining), unit: line.unit,
        })}</p>}
      </li>)}
    </ol>
    {status === 'dispatched' && <p className="field-hint">{t('ddt.reserved')}</p>}
    <details>
      <summary>{t('ddt.trace')}</summary>
      <p>{t('ddt.modified', { version: row.version, time: stamp.format(new Date(row.updated.at)) })}</p>
      {row.issuance && <p>{t('ddt.issuedAt', { time: stamp.format(new Date(row.issuance.at)) })}</p>}
      {proof && <p>{t('ddt.proofTime', { time: stamp.format(new Date(proof.at)) })}</p>}
      {proof?.evidence_sha256 && <p>{t('ddt.proofHash')} <code>{proof.evidence_sha256}</code></p>}
      <p>{t('ddt.termsHash')} <code>{row.terms_sha256}</code></p>
      <p>{t('ddt.stateHash')} <code>{row.state_sha256}</code></p>
    </details>
  </section>;
}

function Detail({ workspace, owner, id }: { workspace: Commercial; owner: Operator; id: string }) {
  const { t } = useI18n();
  const { company, keys, live } = workspace;
  const [consolidate, setConsolidate] = useState<Note>();
  const [editing, setEditing] = useState<Note>();
  const item = useQuery({ queryKey: [...keys.deliveries(company), 'detail', owner.subject, id], retry: false, gcTime: 0,
    queryFn: ({ signal }) => currentNote(workspace, id, signal),
  });
  if (consolidate && workspace.rights.prepareBilling) return <Suspense fallback={<Pending />}>
    <Billing row={consolidate} owner={owner} workspace={workspace} close={() => {
      setConsolidate(undefined);
      void item.refetch();
    }} />
  </Suspense>;
  if (editing && workspace.rights.prepareDelivery) return <Suspense fallback={<Pending />}>
    <DeliveryEditor workspace={workspace} owner={owner} row={editing} close={() => {
      setEditing(undefined);
      void item.refetch();
    }} />
  </Suspense>;
  if (item.isPending) return <Pending />;
  if (item.error) return <Failure error={item.error} retry={() => void item.refetch()} />;
  const row = item.data;
  const selected = { row, workspace, owner };
  const heading = row.number ?? row.reference;
  return <div className="invoice-page trade-work">
    <div className="page-heading">
      <PageTitle text={heading}>{heading}</PageTitle><State value={row.status} />{!live && <TestBadge />}
      {row.status === 'draft' && workspace.rights.prepareDelivery && <Button variant="outline" disabled={item.isFetching}
        onClick={() => setEditing(row)}><PencilLine aria-hidden="true" />{t('shipment.edit')}</Button>}
      <Button variant="outline" disabled={item.isFetching} onClick={() => void item.refetch()}>
        <RefreshCw aria-hidden="true" />{t('ddt.reload')}
      </Button>
    </div>
    <p>{t('ddt.order', { reference: row.reference })}</p>
    <div className="trade-grid">
      <Shipment row={row} />
      <div className="trade-steps">
        <div className="trade-file">
          <DeliveryPdf {...selected} />
          <p className="field-hint">{t('ddt.print')}</p>
          {(!live || row.status === 'cancelled' || row.status === 'draft') && <p className="field-warning">{t('ddt.invalidPrint')}</p>}
        </div>
        <DeliveryActions {...selected} />
        {row.status === 'dispatched' && <p role="status">{t(canBill(row) ? 'ddt.available' : 'ddt.full')}</p>}
        {canBill(row) && workspace.rights.prepareBilling && <Button disabled={item.isFetching} onClick={() => setConsolidate(row)}>
          {t('deferred.start')}
        </Button>}
        {row.status === 'dispatched' && workspace.rights.readBilling && <Suspense fallback={<Pending />}>
          <History {...selected} />
        </Suspense>}
      </div>
    </div>
  </div>;
}

export default function Deliveries({ company, id }: { company: string; id?: string }) {
  const { t } = useI18n();
  const workspace = useCommercial(company, 'deliveries');
  const { keys, live, rights } = workspace;
  const root = useRef<HTMLDivElement>(null);
  const valid = rights.deliveries && !!id && (id === 'nuovo' ? rights.prepareDelivery : validNote(id));
  const owner = useQuery({ queryKey: [...keys.deliveries(company), 'access', id], enabled: valid, retry: false, gcTime: 0,
    staleTime: Infinity, queryFn: ({ signal }) => workspace.operator(signal),
  });
  useEffect(() => { root.current?.querySelector<HTMLElement>('h1')?.focus(); }, [id, owner.isSuccess]);
  if (!id && rights.deliveries) return <List workspace={workspace} />;
  return <div className="trade-work" ref={root}>
    <Link className="trade-back" to={live ? '/reale/ddt' : '/ddt'} state={{ workspaceCompany: company }}>
      <ArrowLeft size={16} aria-hidden="true" />{t('ddt.back')}
    </Link>
    {!valid ? <p>{t('ddt.invalid')}</p> : owner.isPending ? <Pending /> : owner.error
      ? <Failure error={owner.error} retry={() => void owner.refetch()} />
      : id === 'nuovo' ? <Suspense fallback={<Pending />}><DeliveryEditor workspace={workspace} owner={owner.data} /></Suspense>
      : <Detail workspace={workspace} owner={owner.data} id={id!} />}
  </div>;
}
