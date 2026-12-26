import { useEffect, useRef, useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { todayInRome } from '@openfatture/domain/civil-date';
import { CheckField } from '@/components/form-fields';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/i18n';
import { useReviewedWrite, type Commercial, type Operator } from './commercial-workspace';
import { euro } from './money';
import { salePath } from './recurrence-calendar';
import { apply, availability, commands, type Command } from './recurrence-control';
import type { Schedule } from './recurrence-model';
import { Failure, Pending } from './routes';

type Props = { row: Schedule; workspace: Commercial; owner: Operator };
type Outcome = { state: string; action: Command; invoice?: string | null };
export const planKey = ({ keys, company }: Commercial, owner: Operator, id: string) =>
  [...keys.recurring(company), 'detail', owner.subject, id];

export function Actions(props: Props) {
  const { row, workspace } = props;
  const { t } = useI18n();
  const [outcome, setOutcome] = useState<Outcome>();
  const [day, setDay] = useState(() => todayInRome());
  const notice = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const timer = window.setInterval(() => setDay(todayInRome()), 30_000);
    return () => clearInterval(timer);
  }, []);
  useEffect(() => { if (outcome) notice.current?.focus(); }, [outcome]);
  if (!workspace.rights.manageRecurring) return null;
  return <>
    {outcome?.state === row.state_sha256 && <div className="next-step cycle-result-note" role="status" tabIndex={-1} ref={notice}>
      <strong>{t(`cycles.saved.${outcome.action}`)}</strong>
      {outcome.invoice && <Link to={salePath(workspace.live)} params={{ id: outcome.invoice }} state={{ workspaceCompany: workspace.company }}>
        {t('cycles.open')}
      </Link>}
    </div>}
    {row.next?.draft_on && <Controls key={row.state_sha256 + day} {...props} day={day} report={setOutcome} />}
  </>;
}

function Controls({ row, workspace, owner, day, report }: Props & { day: string; report: (outcome?: Outcome) => void }) {
  const { company, keys, rights } = workspace;
  const { t, date, locale } = useI18n();
  const [command, setCommand] = useState<Command>();
  const [checked, setChecked] = useState(false);
  const title = useRef<HTMLHeadingElement>(null);
  const back = useRef<Command | undefined>(undefined);
  const tools = useRef<HTMLDivElement>(null);
  const alert = useRef<HTMLDivElement>(null);
  const { run, busy, failure, clear } = useReviewedWrite();
  const cache = useQueryClient();
  const eligible = useQuery({ queryKey: [...keys.recurring(company), 'availability', owner.subject, row.id, row.state_sha256],
    enabled: command === 'enable', retry: false, gcTime: 0, refetchOnWindowFocus: false, refetchOnReconnect: false,
    queryFn: ({ signal }) => availability(workspace, owner, row, signal),
  });
  const actions = commands(row, rights, day);
  const ready = command && actions.includes(command) && (command !== 'enable' ||
    (!eligible.isFetching && eligible.isSuccess && eligible.data.available));
  const next = row.next!;
  const when = date(next.draft_on!, 'long');
  useEffect(() => {
    if (command) title.current?.focus();
    else if (back.current) tools.current?.querySelector<HTMLButtonElement>('[data-cycle="' + back.current + '"]')?.focus();
  }, [command]);
  useEffect(() => { if (failure) alert.current?.focus(); }, [failure]);
  function choose(action?: Command) {
    clear();
    setChecked(false);
    report();
    back.current = command;
    setCommand(action);
  }
  async function submit(signal: AbortSignal) {
    if (!command || !ready || !checked) return;
    const updated = await apply(workspace, owner, row, command, signal);
    const queryKey = planKey(workspace, owner, row.id);
    if (signal.aborted) return;
    await cache.cancelQueries({ queryKey });
    if (signal.aborted) return;
    report({ state: updated.state_sha256, action: command, invoice: updated.history[row.history.length]?.invoice });
    cache.setQueryData<Schedule>(queryKey, before => before?.state_sha256 === row.state_sha256 ? updated : before);
    void cache.invalidateQueries({ queryKey: [...keys.recurring(company), 'list'] });
    if (command === 'draft') void cache.invalidateQueries({ queryKey: keys.invoices(company) });
  }
  if (!command) return <>
    {next.draft_on! < day && <p className="field-warning">{t('cycles.missed')}</p>}
    <div className="trade-tools cycle-actions" ref={tools}>
      {actions.map(action => <Button key={action} type="button" data-cycle={action} size="sm" onClick={() => choose(action)}
        variant={action === 'draft' ? 'default' : action === 'cancel' ? 'ghost' : 'outline'}>
        {t(`cycles.action.${action}`)}
      </Button>)}
    </div>
  </>;
  return <form className="trade-form cycle-check" aria-label={t(`cycles.action.${command}`)} onSubmit={event => {
    event.preventDefault();
    void run(submit);
  }}>
    <h2 tabIndex={-1} ref={title}>{t(`cycles.action.${command}`)} · {row.reference}</h2>
    <p>{t('cycles.date', { date: when, cycle: next.cycle, amount: euro(row.document_total, locale) })}</p>
    <p>{t(`cycles.explain.${command}`)}</p>
    {command === 'enable' && (eligible.isFetching ? <Pending /> : eligible.error ? <Failure error={eligible.error} retry={() => void eligible.refetch()} />
      : eligible.data?.reason ? <p className="field-warning" role="status">{t(`cycles.reason.${eligible.data.reason}`)}</p> : null)}
    {ready && <CheckField checked={checked} disabled={busy} onChange={event => setChecked(event.target.checked)}>
      {t(`cycles.check.${command}`)}
    </CheckField>}
    <div className="trade-tools">
      <Button type="button" variant="outline" disabled={busy} onClick={() => choose()}>{t('cycles.back')}</Button>
      {ready && <Button type="submit" disabled={!checked || busy} variant={command === 'cancel' || command === 'skip' ? 'destructive' : 'default'}>
        {t(`cycles.action.${command}`)}
      </Button>}
    </div>
    {failure && <div tabIndex={-1} ref={alert}>
      <Failure error={failure} />
      <p className="field-hint">{t('cycles.recover')}</p>
    </div>}
  </form>;
}
