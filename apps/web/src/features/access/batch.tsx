import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { EMPLOYEE_SCOPES, READ_SCOPES, type EmployeeScope } from '@openfatture/domain/access';
import { sessionEmail } from '@/auth';
import { useI18n, type MessageKey } from '@/i18n';
import { CheckField, SelectField, TextField } from '@/components/form-fields';
import { Button } from '@/components/ui/button';
import { NativeSelectOption } from '@/components/ui/native-select';
import { Textarea } from '@/components/ui/textarea';
import { ScopeEditor } from './scopes';
import { GrantLabel, Problem } from './shared';
import { useDeadline } from './access-clock';
import { TermField, useTerm } from './term-field';
import type { Me, Membership } from './rights';
import { authorized, batchRoles, manages, propose, type BatchRole, type Item, type Plan } from './batch-model';
import { inspect, runBatch, SelectionChanged } from './batch-data';
import './batch.css';

type Review = { plan: Plan; items: Item[]; finished?: boolean };
export default function Batch({ me, company }: { me: Me; company: Membership }) {
  const { t, locale } = useI18n();
  const cache = useQueryClient();
  const [selected, setSelected] = useState([company.id]);
  const [filter, setFilter] = useState('');
  const [raw, setRaw] = useState('');
  const [mail, setMail] = useState(false);
  const [role, setRole] = useState<BatchRole>('member');
  const [scopes, setScopes] = useState<EmployeeScope[]>([...READ_SCOPES]);
  const duration = useTerm(false);
  const [review, setReview] = useState<Review>();
  const [stopping, setStopping] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [busy, setBusy] = useState(false);
  const [message, setMessage] = useState<MessageKey>();
  const [failure, setFailure] = useState<unknown>();
  const request = useRef<AbortController | null>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  useEffect(() => () => { request.current?.abort(); }, []);
  const managed = me.memberships?.companies.filter(manages) ?? [];
  const chosen = managed.filter(item => selected.includes(item.id));
  const shown = managed.filter(item => selected.includes(item.id) ||
    `${item.display_name} ${item.id}`.toLowerCase().includes(filter.trim().toLowerCase()));
  const cutoff = useDeadline([review?.plan.grant.access_expires_at]);
  const changed = review && (!authorized(me, review.plan) ||
    (review.plan.grant.access_expires_at && Date.parse(review.plan.grant.access_expires_at) <= cutoff));
  const count = review?.items.filter(row => row.status === 'ready').length ?? 0;
  const focus = () => heading.current?.focus();

  async function preview(event: FormEvent) {
    event.preventDefault();
    if (busy || request.current || duration.decision.refused || review) return;
    setFailure(undefined); setMessage(undefined); setConfirmed(false);
    const plan = propose(me, { selected: chosen, raw, mail, locale, grant: {
      role, ...(role === 'member' ? { scopes } : {}),
      ...(duration.decision.end ? { access_expires_at: duration.decision.end } : {}),
    } }, sessionEmail());
    if (chosen.length !== selected.length) { setMessage('batch.error.business'); return; }
    if (typeof plan === 'string') { setMessage(`batch.error.${plan}`); return; }
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    try {
      const items = await inspect(plan, controller.signal);
      if (!controller.signal.aborted) { setReview({ plan, items }); focus(); }
    } catch (error) {
      if (error instanceof SelectionChanged) setMessage('batch.error.changed');
      else if (!controller.signal.aborted) setFailure(error);
    } finally { request.current = null; setBusy(false); }
  }

  async function create() {
    if (!review || !confirmed || changed || busy || request.current || !count || review.finished) return;
    const controller = new AbortController();
    request.current = controller;
    setBusy(true);
    const items = await runBatch(review.plan, review.items, controller.signal, rows => setReview({ ...review, items: rows }));
    for (const item of review.plan.selected) void cache.invalidateQueries({ queryKey: ['v1', item.id, 'team'] });
    request.current = null;
    setBusy(false); setStopping(false); setConfirmed(false); setReview({ ...review, items, finished: true }); focus();
  }

  return <section className="teams-batch" aria-labelledby="invites-heading">
    <h2 id="invites-heading" tabIndex={-1} ref={heading}>{t(review ? review.finished ? 'batch.result' : 'batch.review' : 'batch.title')}</h2>
    {!review ? <form onSubmit={event => void preview(event)}>
      <p className="field-hint">{t('batch.lead')}</p>
      <fieldset disabled={busy}>
        <div className="text-field">
          <label htmlFor="batch-emails">{t('batch.addresses')}</label>
          <Textarea id="batch-emails" rows={4} maxLength={5200} required autoComplete="off" autoCapitalize="off" spellCheck={false}
            aria-describedby="batch-format" value={raw} onChange={event => setRaw(event.target.value)} />
          <p id="batch-format" className="field-hint">{t('batch.format')}</p>
        </div>
        <fieldset className="batch-companies">
          <legend>{t('batch.businesses')}</legend>
          {managed.length > 5 && <TextField type="search" label={t('batch.search')} value={filter} onChange={event => setFilter(event.target.value)} />}
          <div>{shown.map(item => <CheckField key={item.id} checked={selected.includes(item.id)} disabled={busy}
            onChange={event => setSelected(event.target.checked ? [...selected, item.id] : selected.filter(id => id !== item.id))}>
            <strong>{item.display_name}</strong> · {item.sandbox_only ? t('home.sandbox') : t('batch.both')} <code>{item.id}</code>
          </CheckField>)}</div>
        </fieldset>
        <SelectField label={t('access.role')} value={role} hint={t(`access.help.${role}`)}
          onChange={event => setRole(event.target.value as BatchRole)}>
          {batchRoles.map(value => <NativeSelectOption value={value} key={value}>{t(`access.roles.${value}`)}</NativeSelectOption>)}
        </SelectField>
        {role === 'member' && <ScopeEditor value={scopes}
          onChange={value => setScopes(value.filter((scope): scope is EmployeeScope => EMPLOYEE_SCOPES.some(item => item === scope)))} />}
        <TermField {...duration} />
        <CheckField checked={mail} onChange={event => setMail(event.target.checked)}>{t('access.sendMail')}</CheckField>
      </fieldset>
      {message && <p className="field-error" role="alert">{t(message)}</p>}
      {!!failure && <Problem error={failure} />}
      <div><Button type="submit" disabled={busy || duration.decision.refused}>{t(busy ? 'batch.loading' : 'batch.preview')}</Button></div>
    </form> : <>
      <p className="field-hint">{t(review.plan.mail ? 'batch.mail' : 'batch.inbox')}</p>
      <GrantLabel grant={review.plan.grant} />
      {!review.plan.grant.access_expires_at && <span>{t('teamTerm.ongoing')}</span>}
      <p className="field-hint">{t('batch.caution')}</p>
      <p role="status">{t('batch.summary', { remaining: count, total: review.items.length })}</p>
      {review.plan.selected.map(item => <section key={item.id} className="batch-summary">
        <h3>{item.display_name}</h3>
        <p className="field-hint">{item.sandbox_only ? t('home.sandbox') : t('batch.both')} · <code>{item.id}</code></p>
        <ul>{review.items.filter(entry => entry.company === item.id).map(entry => <li key={entry.email} data-outcome={entry.status}>
          <div>{entry.email}{entry.id && <code>{entry.id}</code>}</div>
          <span>{t(`batch.status.${entry.status}`)}</span>
        </li>)}</ul>
      </section>)}
      {!review.finished && !busy && (changed ? <p role="alert" className="field-error">{t('batch.error.changed')}</p> : count > 0 &&
        <CheckField checked={confirmed} onChange={event => setConfirmed(event.target.checked)}>{t('batch.confirm')}</CheckField>)}
      {review.finished && <p className="field-hint">{t('batch.done')}</p>}
      <div className="access-actions">
        {busy ? <Button variant="outline" type="button" disabled={stopping} onClick={() => { setStopping(true); request.current?.abort(); }}>{t('batch.stop')}</Button> : <>
          <Button type="button" variant="outline" onClick={() => {
            if (review.finished) {
              setRaw(''); setFilter(''); setSelected([company.id]); setMail(false); setRole('member');
              setScopes([...READ_SCOPES]); duration.setTerm({ kind: 'ongoing', wall: '', confirmed: false });
            }
            setReview(undefined); setConfirmed(false); focus();
          }}>{t(review.finished ? 'batch.reset' : 'batch.back')}</Button>
          {!review.finished && <Button type="button" disabled={!confirmed || !!changed || !count}
            onClick={() => void create()}>{t('batch.create', { number: count })}</Button>}
        </>}
      </div>
    </>}
  </section>;
}
