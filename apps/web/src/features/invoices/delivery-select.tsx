import { useQuery } from '@tanstack/react-query';
import { Plus, X } from 'lucide-react';
import { unwrap } from '@/api/v1-client';
import { CheckField } from '@/components/form-fields';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/i18n';
import type { Selected } from './delivery-actions';
import { quantityError, remaining, type Picked } from './delivery-billing-model';
import { inspectRegister, units, type Header } from './delivery-model';
import { AmountField, formatAmount, euro } from './money';
import { usePages, Pager } from './pagination';
import { Failure, Pending } from './routes';

export function Candidates({ workspace, owner, row, picked, add }: Selected & { picked: Picked[]; add: (header: Header) => void }) {
  const { t, date } = useI18n();
  const { keys, api, company } = workspace;
  const month = row.details.date.slice(0, 7);
  const pages = usePages(row.id);
  const filters = { available: 'true', month, customer: row.details.customer } as const;
  const list = useQuery({ queryKey: [...keys.deliveries(company), 'available', owner.subject, filters, pages.cursor],
    gcTime: 0, retry: false, queryFn: async ({ signal }) => inspectRegister(await unwrap(api.GET('/v1/delivery_notes', {
      params: { query: { ...filters, cursor: pages.cursor, limit: 20 } }, signal,
    })), workspace, filters, pages.cursor),
  });
  const choices = list.data?.data.filter(item => !picked.some(s => s.note.id === item.id));
  return <section className="trade-sheet" ref={pages.top} tabIndex={-1}>
    <h3>{t('deferred.others', { month: date(month, 'monthYear') })}</h3>
    {list.isPending ? <Pending /> : list.error ? <Failure error={list.error} retry={() => void list.refetch()} />
      : choices?.length ? <ul className="join-candidates">
        {choices.map(header => <li key={header.id}>
          <div><strong>{header.number}</strong><p>{header.reference} · {date(header.date, 'numeric')}</p></div>
          <Button type="button" disabled={picked.length >= 20} variant="outline" onClick={() => add(header)}>
            <Plus aria-hidden="true" size={15} />{t('deferred.add')}<span className="sr-only"> {header.number}</span>
          </Button>
        </li>)}
      </ul> : <p className="field-hint">{t('deferred.noOthers')}</p>}
    <Pager pages={pages} next={list.data?.next_cursor} />
  </section>;
}

export function Quantities({ entry, replace, remove }: { entry: Picked; replace: (entry: Picked) => void; remove?: () => void }) {
  const { t, locale, date } = useI18n();
  const { note, lines } = entry;
  const qty = (value: string) => formatAmount(value, locale, 'quantity');
  const update = (index: number, patch: Partial<Picked['lines'][number]>) =>
    replace({ note, lines: lines.map((row, i) => index === i ? { ...row, ...patch } : row) });
  return <section className="trade-sheet join-note">
    <div className="trade-tools">
      <h3>{note.number}</h3>
      {remove && <Button variant="outline" size="sm" type="button" onClick={remove}>
        <X aria-hidden="true" size={15} />{t('deferred.remove')}<span className="sr-only"> {note.number}</span>
      </Button>}
    </div>
    <p>{note.reference} · {date(note.details.date, 'numeric')}</p>
    {lines.map(({ amount, include }, i) => {
      const row = note.details.lines[i]!;
      const { remaining: balance } = note.quantities[i]!;
      if (units(balance) === 0n) return null;
      const error = quantityError(entry, i);
      const left = remaining(entry, i);
      return <div key={i} className="join-line">
        <div>
          <CheckField checked={include} onChange={event => update(i, { include: event.target.checked })}>
            {t('deferred.line', { line: i + 1, goods: row.description })}
            {row.item_code && <span> · {row.item_code}</span>}
          </CheckField>
          <p>{t('deferred.stock', { quantity: qty(balance), unit: row.unit, price: euro(row.unit_price, locale), rate: qty(row.vat_rate) })}</p>
        </div>
        <AmountField name={note.id + '-' + i} kind="quantity" label={t('deferred.take', { unit: row.unit })}
          amount={amount} onAmount={amount => update(i, { amount })} disabled={!include}
          error={error ? t(error) : undefined} hint={left && t('deferred.after', { quantity: qty(left), unit: row.unit })} />
      </div>;
    })}
    {!lines.some(line => line.include) && <p className="field-warning">{t('deferred.empty')}</p>}
  </section>;
}
