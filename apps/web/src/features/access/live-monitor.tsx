import { useEffect, useRef, useState } from 'react';
import { boundV1, unwrap, V1ProblemError } from '@/api/v1-client';
import { TextField } from '@/components/form-fields';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { DialogContent, DialogDescription, DialogHeader, DialogTitle } from '@/components/ui/dialog';
import { statusLabel } from '@/features/invoices/model';
import { euro } from '@/features/invoices/money';
import { useI18n } from '@/i18n';
import { Time } from './shared';
import type { Membership } from './rights';
import { PAGE_SIZE, receivedPage, statusSummary } from './live-read';

const options = { cache: 'no-store', redirect: 'error', referrerPolicy: 'no-referrer' } as const;

type Result<T> = { pending?: boolean; failure?: 'monitor.denied' | 'monitor.failed'; data?: T };

/** No query cache, background requests or retry. Unmounting on close, a grant/tenant change or switching
 * views drops the result and cancels the request, even if it is waiting for a session refresh. */
function useLiveRead<T>() {
  const { t } = useI18n();
  const [result, setResult] = useState<Result<T>>({});
  const active = useRef<AbortController | null>(null);
  useEffect(() => () => active.current?.abort(), []);
  const blocked = !!result.pending || result.failure === 'monitor.denied';
  async function run(read: (signal: AbortSignal) => Promise<T>) {
    if (active.current || blocked) return;
    const controller = new AbortController();
    active.current = controller;
    setResult({ pending: true });
    try {
      const data = await read(controller.signal);
      if (!controller.signal.aborted) setResult({ data });
    } catch (error) {
      const denied = error instanceof V1ProblemError && [401, 403, 404].includes(error.status);
      if (!controller.signal.aborted) setResult({ failure: denied ? 'monitor.denied' : 'monitor.failed' });
    } finally {
      active.current = null;
    }
  }
  const feedback = result.pending ? <p role="status">{t('invoices.loading')}</p>
    : result.failure && <p role="alert" className="field-error">{t(result.failure)}</p>;
  return { run, feedback, blocked, data: result.data, clear: () => setResult({}) };
}

function Outgoing({ id }: { id: string }) {
  const { t, date, locale } = useI18n();
  const [input, setInput] = useState('');
  const reference = input.trim();
  const { run, blocked, clear, feedback, data } = useLiveRead<ReturnType<typeof statusSummary>>();
  return <>
    <form className="grid gap-3" autoComplete="off" onSubmit={event => {
      event.preventDefault();
      if (!reference || reference.length > 128) return;
      void run(async signal => statusSummary(await unwrap(boundV1(id, 'live').GET('/v1/invoices', {
        ...options, signal, params: { query: { client_reference_id: reference } },
      })), reference));
    }}>
      <TextField label={t('monitor.reference')} hint={t('monitor.referenceHint')} maxLength={128}
        autoComplete="off" autoCapitalize="none" spellCheck={false} disabled={blocked}
        value={input} onChange={event => { clear(); setInput(event.target.value); }} />
      <Button type="submit" disabled={blocked || !reference}>{t('monitor.check')}</Button>
    </form>
    {feedback}
    <div aria-live="polite">
      {data === null && <p>{t('monitor.missing')}</p>}
      {data && <div className="grid gap-3 rounded-lg border p-3">
        <div className="flex flex-wrap justify-between gap-2">
          <strong>{data.type} {data.number} · {date(data.date, 'long')}</strong>
          <strong className="money">{euro(data.total, locale)}</strong>
        </div>
        <dl className="grid grid-cols-2 gap-2">
          <dt>{t('invoices.list.status')}</dt>
          <dd>{t(data.status === 'delivered' ? 'monitor.accepted' : statusLabel(data.status, true))}</dd>
          <dt>{t('monitor.fiscal')}</dt><dd>{t(`monitor.issuance.${data.issuance}`)}</dd>
          {data.sdiId && <><dt>{t('invoices.attempts.sdiId')}</dt><dd className="font-mono">{data.sdiId}</dd></>}
        </dl>
        {data.review && <p className="field-warning">{t('monitor.review')}</p>}
        {data.exported && <p className="field-warning">{t('monitor.exported')}</p>}
      </div>}
    </div>
  </>;
}

function Incoming({ id }: { id: string }) {
  const { t } = useI18n();
  const { run, blocked, feedback, data } = useLiveRead<ReturnType<typeof receivedPage>>();
  const load = (cursors: string[]) => {
    const cursor = cursors.at(-1);
    void run(async signal => receivedPage(await unwrap(boundV1(id, 'live').GET('/v1/received_invoices', {
      ...options, signal, params: { query: { limit: PAGE_SIZE, ...(cursor && { cursor }) } },
    })), cursors));
  };
  return <>
    <p>{t('monitor.incomingHint')}</p>
    <Button type="button" disabled={blocked} onClick={() => load([])}>{t(data ? 'monitor.reload' : 'monitor.load')}</Button>
    {feedback}
    {data && <>
      {!data.files.length ? <p role="status">{t('monitor.noFiles')}</p> : <table className="w-full table-fixed text-left">
        <thead><tr><th scope="col">{t('invoices.attempts.sdiId')}</th><th scope="col">{t('monitor.received')}</th></tr></thead>
        <tbody>{data.files.map(file => <tr key={file.sdiId} className="border-t">
          <td className="py-2 pr-2 font-mono">{file.sdiId}</td>
          <td><Time value={file.received} /></td>
        </tr>)}</tbody>
      </table>}
      <div className="flex flex-wrap items-center justify-between gap-1">
        <Button type="button" size="sm" variant="outline" disabled={!data.cursors.length}
          onClick={() => load(data.cursors.slice(0, -1))}>{t('workspace.prev')}</Button>
        <span role="status">{t('workspace.page', { number: data.cursors.length + 1 })}</span>
        <Button type="button" size="sm" variant="outline" disabled={!data.next}
          onClick={() => data.next && load([...data.cursors, data.next])}>{t('workspace.next')}</Button>
      </div>
    </>}
  </>;
}

export default function LiveMonitor({ company, outgoing, incoming }: { company: Membership; outgoing: boolean; incoming: boolean }) {
  const { t } = useI18n();
  const [showFiles, setShowFiles] = useState(!outgoing);
  return <DialogContent className="max-h-[85dvh] grid-cols-1 overflow-y-auto [overflow-wrap:anywhere] sm:max-w-xl">
    <DialogHeader className="pr-7">
      <Badge variant="outline">{t('monitor.live')}</Badge>
      <DialogTitle>{company.display_name}</DialogTitle>
      <code className="text-xs">{company.id}</code>
      <DialogDescription>{t('monitor.lead')}</DialogDescription>
    </DialogHeader>
    {outgoing && incoming ? <div className="flex flex-wrap gap-2">
      <Button type="button" className="grow" variant={!showFiles ? 'secondary' : 'outline'} aria-pressed={!showFiles}
        onClick={() => setShowFiles(false)}>{t('monitor.outgoing')}</Button>
      <Button type="button" className="grow" variant={showFiles ? 'secondary' : 'outline'} aria-pressed={showFiles}
        onClick={() => setShowFiles(true)}>{t('monitor.incoming')}</Button>
    </div> : <h3 className="font-medium">{t(outgoing ? 'monitor.outgoing' : 'monitor.incoming')}</h3>}
    {showFiles ? <Incoming id={company.id} /> : <Outgoing id={company.id} />}
  </DialogContent>;
}
