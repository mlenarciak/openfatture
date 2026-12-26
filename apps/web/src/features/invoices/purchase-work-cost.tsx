import { useEffect, useRef, useState } from 'react';
import { useInfiniteQuery, useQueryClient } from '@tanstack/react-query';
import { unwrap } from '@/api/v1-client';
import { CheckField, SelectField } from '@/components/form-fields';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/i18n';
import { Loading, Problem, Time } from '../access/shared';
import { useRights } from '../access/rights';
import { assertCurrent, useBilling } from './billing';
import { categories, categoryLabel, changed, inspectEntry, inspectHistory, type Category, type Change, type Entry, type Origin } from './purchase-work-model';

function Edit({ source, current, save, busy }: {
  source: Origin; current?: Entry; save: (body: Change) => void; busy: boolean;
}) {
  const { t } = useI18n();
  const [reopen, setReopen] = useState(false);
  const [name, setName] = useState<Category | ''>('');
  const [reason, setReason] = useState<Change['reason'] | ''>('');
  const [confirm, setConfirm] = useState(false);
  const reasons = reopen ? ['needs_review', 'missing_evidence'] as const : ['correction', 'reallocation'] as const;
  const why = !current ? 'initial' : current.action === 'reopen' ? 'reviewed' : reason;
  const category = reopen ? null : name || null;
  const ready = confirm && (reopen || !!category && category !== current?.category) && !!why && !busy;
  return <form className="grid gap-3 min-w-0" onSubmit={event => {
    event.preventDefault();
    if (ready && why) save({ review: source.review, source_sha256: source.source_sha256, body_index: source.body_index,
      version: current?.version ?? 0, previous_sha256: current?.record_sha256 ?? null,
      category, reason: why, action: reopen ? 'reopen' : 'assign' });
  }}>
    <p>{t('purchaseWork.disclosure')}</p>
    <fieldset className="grid gap-3 min-w-0" disabled={busy}>
      {current?.category && <CheckField checked={reopen} onChange={event => {
        setReopen(event.target.checked); setName(''); setReason(''); setConfirm(false);
      }}>{t('purchaseWork.reopen')}</CheckField>}
      {!reopen && <SelectField label={t('purchaseWork.choose')} value={name} onChange={event => {
        setName(event.target.value as Category | ''); setConfirm(false);
      }}>
        <option value="">—</option>
        {categories.filter(value => value !== current?.category).map(value => <option key={value} value={value}>{t(categoryLabel(value))}</option>)}
      </SelectField>}
      {current?.category && <SelectField label={t('purchaseWork.why')} value={reason} onChange={event => {
        setReason(event.target.value as Change['reason'] | ''); setConfirm(false);
      }}>
        <option value="">—</option>
        {reasons.map(value => <option key={value} value={value}>{t(`purchaseWork.reason.${value}`)}</option>)}
      </SelectField>}
      <CheckField checked={confirm} disabled={(!reopen && !name) || !why} onChange={event => setConfirm(event.target.checked)}>
        {t('purchaseWork.confirm')}
      </CheckField>
      <Button className="justify-self-start" type="submit" disabled={!ready}>
        {t(reopen ? 'purchaseWork.confirmReopen' : current ? 'purchaseWork.change' : 'purchaseWork.save')}
      </Button>
    </fieldset>
  </form>;
}

const endpoint = '/v1/purchases/{id}/classifications' as const;
type Page = { cursor?: string; after?: Entry };
function Record({ origin }: { origin: Origin }) {
  const { t } = useI18n();
  const { reviewPurchases } = useRights();
  const { api, session, keys, live } = useBilling(origin.company);
  const cache = useQueryClient();
  const task = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  useEffect(() => () => task.current?.abort(), []);
  const path = { id: origin.purchase };
  const key = [...keys.received(origin.company), 'classification', origin, session?.subject];
  async function load(signal: AbortSignal, page: Page, limit = 20) {
    if (live !== origin.livemode) throw changed();
    if (session) await assertCurrent(session, signal);
    const data = await unwrap(api.GET(endpoint, { params: { path, query: { cursor: page.cursor, limit } }, signal }));
    return inspectHistory(data, origin, page.after);
  }
  const history = useInfiniteQuery({
    queryKey: key, initialPageParam: {} as Page, gcTime: 0, retry: false, refetchOnWindowFocus: false,
    queryFn: ({ pageParam, signal }) => load(signal, pageParam),
    getNextPageParam: last => last.next_cursor ? { after: last.data.at(-1), cursor: last.next_cursor } : undefined,
  });
  const current = history.data?.pages[0]?.data[0];
  async function save(body: Change) {
    if (task.current || !reviewPurchases || history.isFetching || !history.isSuccess) return;
    const { signal } = task.current = new AbortController();
    setError(undefined);
    setBusy(true);
    try {
      const first = await load(signal, {}, 1);
      if (first.data[0]?.record_sha256 !== current?.record_sha256) throw changed();
      if (session) await assertCurrent(session, signal);
      signal.throwIfAborted();
      const entry = await inspectEntry(await unwrap(api.POST(endpoint, { params: { path }, body, signal })), origin);
      if (entry.version !== body.version + 1 || entry.previous_sha256 !== body.previous_sha256 ||
          entry.reason !== body.reason || entry.category !== body.category || entry.action !== body.action ||
          (session && (entry.actor.type !== 'user' || entry.actor.id !== session.subject))) throw changed();
    } catch (issue) { if (!signal.aborted) setError(issue); }
    finally {
      await Promise.all([key, [...keys.received(origin.company), 'work']].map(queryKey => cache.invalidateQueries({ queryKey })));
      task.current = null;
      if (!signal.aborted) setBusy(false);
    }
  }
  if (history.isPending) return <Loading />;
  if (history.error) return <Problem error={history.error} retry={() => void history.refetch()} />;
  return <div className="grid gap-3 min-w-0" aria-busy={busy}>
    <strong role="status">{t(categoryLabel(current?.category ?? (current ? 'reopened' : 'unclassified')))}</strong>
    {error !== undefined && <div><Problem error={error} /><p>{t('purchaseWork.retry')}</p></div>}
    {reviewPurchases && <Edit key={current?.record_sha256 ?? 'new'} source={origin} current={current}
      save={body => void save(body)} busy={busy || history.isFetching} />}
    {current && <details>
      <summary>{t('purchaseWork.history')}</summary>
      {history.data.pages.flatMap(page => page.data).map(entry => <div key={entry.version} className="py-2 border-b min-w-0">
        <strong>{t(categoryLabel(entry.category ?? 'reopened'))}</strong> · {t(`purchaseWork.reason.${entry.reason}`)}
        <p>{t('purchaseWork.version', { version: entry.version })} · <Time value={entry.created} /></p>
        <code>{entry.actor.id}</code>
        <code>{entry.record_sha256}</code>
      </div>)}
      {history.hasNextPage && <Button variant="outline" type="button" disabled={busy || history.isFetching}
        onClick={() => void history.fetchNextPage()}>{t('purchaseWork.older')}</Button>}
    </details>}
  </div>;
}

export default function Classification({ origin }: { origin: Origin }) {
  const { t } = useI18n();
  const [open, setOpen] = useState(false);
  return <details className="purchase-category min-w-0" onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="cursor-pointer font-semibold">{t('purchaseWork.cost')}</summary>
    {open && <Record origin={origin} />}
  </details>;
}
