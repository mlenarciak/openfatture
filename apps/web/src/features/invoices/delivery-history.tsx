import { useQuery } from '@tanstack/react-query';
import { Link } from '@tanstack/react-router';
import { ArrowUpRight } from 'lucide-react';
import { unwrap } from '@/api/v1-client';
import { useI18n } from '@/i18n';
import type { Selected } from './delivery-actions';
import { inspectHistory, type Reservation } from './delivery-billing-model';
import { euro, formatAmount } from './money';
import { usePages, Pager } from './pagination';
import { Failure, Pending } from './routes';

export function Entry({ result, workspace, row }: { result: Reservation } & Pick<Selected, 'workspace' | 'row'>) {
  const { date, locale, t } = useI18n();
  const { company, live } = workspace;
  const source = result.notes.find(n => n.id === row.id)!;
  return <li className="join-entry">
    <div><strong>{result.reference}</strong> · {date(result.date, 'numeric')}</div>
    <p>{t('deferred.gross', { total: euro(result.document_total, locale) })}</p>
    {source.lines.map(item => <p key={item.line}>{t('deferred.map', {
      from: item.line, to: item.invoice_line, quantity: formatAmount(item.quantity, locale, 'quantity'),
      unit: row.details.lines[item.line - 1]!.unit,
    })}</p>)}
    {result.release ? <p>{t(`deferred.${result.release.reason}`)}</p> : <Link to={live ? '/reale/fatture/$id' : '/fatture/$id'}
      state={{ workspaceCompany: company }} params={{ id: result.invoice }}>
      {t('deferred.open')}<ArrowUpRight aria-hidden="true" size={16} />
    </Link>}
  </li>;
}

export default function History({ workspace, owner, row }: Selected) {
  const { t } = useI18n();
  const { company, api, keys } = workspace;
  const pages = usePages(row.state_sha256);
  const history = useQuery({ queryKey: [...keys.deliveries(company), 'history', owner.subject, row.id, row.version, pages.cursor],
    gcTime: 0, retry: false, queryFn: async ({ signal }) => inspectHistory(await unwrap(api.GET('/v1/delivery_notes/{id}/billings', {
      params: { path: { id: row.id }, query: { cursor: pages.cursor, limit: 5 } }, signal,
    })), workspace, row, pages.cursor),
  });
  return <section className="trade-sheet" ref={pages.top} tabIndex={-1}>
    <h2>{t('deferred.history')}</h2>
    {history.isPending ? <Pending /> : history.error ? <Failure error={history.error} retry={() => void history.refetch()} />
      : history.data.data.length ? <ul className="join-history">{history.data.data.map(result =>
        <Entry key={result.id} result={result} workspace={workspace} row={row} />)}</ul> : <p>{t('deferred.none')}</p>}
    <Pager pages={pages} next={history.data?.next_cursor} />
  </section>;
}
