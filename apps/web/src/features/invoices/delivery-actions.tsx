import { useEffect, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { unwrap } from '@/api/v1-client';
import { CheckField, SelectField } from '@/components/form-fields';
import { Button } from '@/components/ui/button';
import { NativeSelectOption } from '@/components/ui/native-select';
import { useI18n } from '@/i18n';
import { useReviewedWrite, type Commercial, type Operator } from './commercial-workspace';
import { changed, inspectNote, invalid, reviewed, type Note } from './delivery-model';
import { LocalFile } from './local-file';
import { Failure } from './routes';
import { today } from './series-query';

export type Selected = { row: Note; workspace: Commercial; owner: Operator };
type Action = 'issue' | 'discard' | 'dispatched' | 'cancel_unused';
export async function currentNote(workspace: Commercial, id: string, signal: AbortSignal) {
  const value = await unwrap(workspace.api.GET('/v1/delivery_notes/{id}', { params: { path: { id } }, signal }));
  return inspectNote(value, workspace, id);
}

function allowedTime(row: Note, action: Action) {
  const instant = row.details.shipping.starts_at;
  const started = instant ? Date.parse(instant) <= Date.now() : undefined;
  if (action === 'issue') return !!row.next_number && row.details.date === today() && !started;
  if (action === 'dispatched') return started !== false;
  return true;
}

async function apply({ row, workspace, owner }: Selected, action: Action, evidence: string, signal: AbortSignal) {
  const { api } = workspace;
  const params = { path: { id: row.id } };
  const old = reviewed(row);
  const fresh = await currentNote(workspace, row.id, signal);
  if (changed(row, fresh, action === 'issue')) throw invalid();
  await workspace.operator(signal, owner);
  if (signal.aborted || !allowedTime(row, action)) throw invalid();
  const response = action === 'issue' && row.next_number
    ? await unwrap(api.POST('/v1/delivery_notes/{id}/issue', { params, signal, body: {
      ...old, reviewed: true, before_departure: true, dedicated_series_checked: true, expected_number: row.next_number,
    } }))
    : action === 'discard'
      ? await unwrap(api.POST('/v1/delivery_notes/{id}/cancel', { params, signal, body: { ...old, discard_unissued: true } }))
      : action !== 'issue' && evidence
        ? await unwrap(api.POST('/v1/delivery_notes/{id}/dispatch', { params, signal, body: {
          ...old, action, evidence_sha256: evidence, evidence_checked: true,
        } })) : undefined;
  if (!response) throw invalid();
  const result = await inspectNote(response, workspace, row.id);
  if (result.version !== row.version + 1 || result.terms_sha256 !== row.terms_sha256 ||
      result.number !== (action === 'issue' ? row.next_number : row.number) ||
      result.status !== ({ issue: 'issued', discard: 'cancelled', dispatched: 'dispatched', cancel_unused: 'cancelled' } as const)[action] ||
      (evidence && (result.dispatch ?? result.cancellation)?.evidence_sha256 !== evidence)) throw invalid();
  return result;
}

function ActionForm(props: Selected & { options: Action[] }) {
  const { row, workspace: { company, keys, live }, options } = props;
  const { t } = useI18n();
  const { run, busy, failure } = useReviewedWrite();
  const cache = useQueryClient();
  const [action, setAction] = useState<Action | ''>('');
  const [evidence, setEvidence] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const [exclusive, setExclusive] = useState(false);
  const [before, setBefore] = useState(false);
  const [, refreshClock] = useState(0);
  useEffect(() => {
    const timer = window.setInterval(() => refreshClock(value => value + 1), 15000);
    return () => window.clearInterval(timer);
  }, []);
  const clear = () => { setConfirmed(false); setExclusive(false); setBefore(false); };
  const timely = !action || allowedTime(row, action);
  const proof = action === 'dispatched' || action === 'cancel_unused';
  const ready = timely && action && options.includes(action) && (action !== 'issue' || (before && exclusive)) && (!proof || evidence) && confirmed;
  async function submit(signal: AbortSignal) {
    if (!ready || !action) return;
    clear();
    const result = await apply(props, action, evidence, signal);
    if (signal.aborted) return;
    cache.setQueryData([...keys.deliveries(company), 'detail', props.owner.subject, row.id], result);
    await cache.invalidateQueries({ queryKey: keys.deliveries(company) });
  }
  return <form className="trade-form" aria-label={t('ddt.actions')} onSubmit={event => {
    event.preventDefault();
    void run(submit);
  }}>
    <h2>{t('ddt.actions')}</h2>
    <fieldset disabled={busy}>
      <SelectField label={t('ddt.choose')} value={action} onChange={event => {
        setAction(event.target.value as Action | ''); clear(); setEvidence('');
      }}>
        <NativeSelectOption value="">{t('ddt.select')}</NativeSelectOption>
        {options.map(value => <NativeSelectOption key={value} value={value}>{t(`ddt.action.${value}`)}</NativeSelectOption>)}
      </SelectField>
      {action && <>
        <p>{t(`ddt.help.${action}`)}</p>
        {!timely && <p role="status" className="field-warning">{t(action === 'issue' ? 'ddt.issueLater' : 'ddt.shipLater')}</p>}
        {action === 'issue' && row.next_number && <>
          <div className="ddt-next"><span>{t('ddt.next')}</span><strong>{row.next_number}</strong></div>
          {live && <p className="field-warning">{t('ddt.permanent')}</p>}
          <CheckField disabled={!timely} checked={exclusive} onChange={event => setExclusive(event.target.checked)}>{t('ddt.exclusive')}</CheckField>
          <CheckField disabled={!timely} checked={before} onChange={event => setBefore(event.target.checked)}>{t('ddt.before')}</CheckField>
        </>}
        {proof && <LocalFile key={action} label={t('ddt.proof')} name="deliveryEvidence" value={evidence}
          change={value => { setEvidence(value); setConfirmed(false); }} />}
        <CheckField disabled={!timely || (proof && !evidence)} checked={confirmed} onChange={event => setConfirmed(event.target.checked)}>
          {t(`ddt.confirm.${action}`, { reference: row.number ?? (action === 'issue' ? row.next_number : null) ?? row.reference })}
        </CheckField>
      </>}
    </fieldset>
    {failure && <Failure error={failure} />}
    {action && <Button type="submit" disabled={!ready || busy}>{busy ? t('ddt.pending') : t(`ddt.action.${action}`)}</Button>}
  </form>;
}

export function DeliveryActions(props: Selected) {
  const { row, workspace: { rights } } = props;
  const options: Action[] = [];
  if (row.status === 'draft') {
    if (rights.issueDelivery) options.push('issue');
    if (rights.writeDelivery) options.push('discard');
  }
  if (row.status === 'issued' && rights.dispatchDelivery) options.push('dispatched', 'cancel_unused');
  if (!options.length) return null;
  return <ActionForm {...props} options={options} key={row.state_sha256 + '/' + row.next_number} />;
}
