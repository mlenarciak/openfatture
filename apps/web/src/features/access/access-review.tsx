import { useEffect, useRef, useState, type ReactNode } from 'react';
import { Download, RefreshCw } from 'lucide-react';
import { useI18n, type MessageKey } from '@/i18n';
import { Button } from '@/components/ui/button';
import { Badge } from '@/components/ui/badge';
import { NativeSelectOption } from '@/components/ui/native-select';
import { SelectField } from '@/components/form-fields';
import { saveBlob } from '@/lib/download';
import { GrantLabel, Loading, Problem, Time } from './shared';
import { changed, linked, readReview, subjects, type Report } from './access-review-model';
import type { Me, Membership } from './rights';
import './access-review.css';

type Snapshot = Awaited<ReturnType<typeof readReview>>;
type Source = Report['webhooks'][number]['owner'];

export default function AccessReview({ me, company }: { me: Me; company: Membership }) {
  const { t } = useI18n();
  const controller = useRef<AbortController | null>(null);
  const [snapshot, setSnapshot] = useState<Snapshot>();
  const [filter, setFilter] = useState('');
  const [notice, setNotice] = useState<MessageKey>();
  const [failure, setFailure] = useState<unknown>();
  const [busy, setBusy] = useState(false);
  useEffect(() => () => controller.current?.abort(), []);
  async function load(download: boolean) {
    if (controller.current) return;
    const run = controller.current = new AbortController();
    setNotice(undefined);
    setFailure(undefined);
    setBusy(true);
    try {
      const current = await readReview(company, me.user?.subject ?? '', run.signal);
      if (run.signal.aborted) return;
      if (filter && !subjects(current.report).includes(filter)) setFilter('');
      setSnapshot(current);
      if (download && snapshot) {
        if (changed(snapshot.report, current.report)) {
          setNotice('accessReview.replaced');
          return;
        }
        // Exactly the reviewed snapshot. Directory labels and filters stay local.
        const { report } = snapshot;
        saveBlob(new Blob([JSON.stringify(report)], { type: 'application/json' }),
          `openfatture-${report.company}-access-${report.as_of.slice(0, 10)}.json`);
        setNotice('accessReview.saved');
        setSnapshot(snapshot);
      } else setNotice('accessReview.ready');
    } catch (error) {
      if (!run.signal.aborted) {
        setSnapshot(undefined);
        setFailure(error);
      }
    } finally {
      if (!run.signal.aborted) {
        controller.current = null;
        setBusy(false);
      }
    }
  }

  return <section className="access-review" aria-labelledby="access-review-title">
    <div>
      <h2 id="access-review-title">{t('accessReview.title')}</h2>
      <p>{t('accessReview.lead')}</p>
      <p className="field-hint"><strong>{company.display_name}</strong> · <code>{company.id}</code> · {t(company.sandbox_only ? 'accessReview.test' : 'accessReview.both')}</p>
    </div>
    <div className="access-actions">
      <Button variant={snapshot ? 'outline' : 'default'} disabled={busy} onClick={() => void load(false)}>
        {snapshot && <RefreshCw data-icon="inline-start" aria-hidden="true" />}{t(snapshot ? 'accessReview.refresh' : 'accessReview.start')}
      </Button>
      {snapshot && <Button disabled={busy} onClick={() => void load(true)}>
        <Download data-icon="inline-start" aria-hidden="true" />{t('accessReview.export')}
      </Button>}
    </div>
    {busy && <Loading />}
    {failure != null && <Problem error={failure} />}
    {notice && <p className={notice === 'accessReview.replaced' ? 'field-warning' : 'access-notice'} role="status">{t(notice)}</p>}
    {snapshot && !busy && <Inventory snapshot={snapshot} filter={filter} setFilter={setFilter} />}
  </section>;
}

function Inventory({ snapshot, filter, setFilter }: { snapshot: Snapshot; filter: string; setFilter: (value: string) => void }) {
  const { t } = useI18n();
  const { report, names } = snapshot;
  const rows = linked(report, filter);
  const label = (id: string) => names.has(id) ? `${names.get(id)} · ${id}` : id;
  const source = (actor: Source) => <span>{t(actor.type === 'user' ? 'accessReview.person' : 'accessReview.key')} <code>{actor.type === 'user' ? label(actor.id) : actor.id}</code></span>;
  const until = (value: string | null) => value && <span> · {t('accessReview.until')} <Time value={value} /></span>;
  const active = (value: boolean) => <Badge variant={value ? 'secondary' : 'outline'}>{t(value ? 'accessReview.valid' : 'accessReview.inactive')}</Badge>;
  const mode = (value: 'test' | 'live') => t(`accessReview.mode.${value}`);
  const schedule = (value: string | null) => value && Date.parse(value) > Date.parse(report.as_of) &&
    <p className="field-warning">{t('accessReview.overlap')} <Time value={value} /></p>;
  const present = new Set(report.people.map(row => row.subject));

  return <>
    <div>
      <p>{t('accessReview.at')} <Time value={report.as_of} /> · {t('teamTerm.zone')}</p>
      <p className="field-hint">{t('accessReview.private')}</p>
      <p className={report.coverage.account_keys === 'included' ? 'field-hint' : 'field-warning'}>{t(`accessReview.coverage.${report.coverage.account_keys}`)}</p>
      <details><summary>{t('accessReview.proof')}</summary><code>{report.sha256}</code></details>
    </div>
    <SelectField label={t('accessReview.focus')} value={filter} hint={t('accessReview.links')} onChange={event => setFilter(event.target.value)}>
      <NativeSelectOption value="">{t('accessReview.everyone')}</NativeSelectOption>
      {subjects(report).map(id => <NativeSelectOption key={id} value={id}>{label(id)}{!present.has(id) && ' · ' + t('accessReview.former')}</NativeSelectOption>)}
    </SelectField>
    <div key={filter} className="review-groups">
      <p className="field-hint">{t('accessReview.advice')}</p>
      <Group title={t('access.tabs.members')} rows={rows.people} identity={row => row.subject} render={row => <>
        <strong>{label(row.subject)}</strong>
        {row.company_role && <GrantLabel grant={{ role: row.company_role, ...(row.scopes ? { scopes: row.scopes } : {}) }} />}
        {row.company_role && <p>{t(`accessReview.state.${row.company_status}`)}{until(row.access_expires_at)}</p>}
        {row.account_role && <p className="field-warning">{t('accessReview.inherited')} · {t(`access.roles.${row.account_role}`)}</p>}
      </>} />
      <Group title={t('accessReview.apps')} rows={rows.installations} identity={row => row.id} render={row => <>
        <strong>{mode(row.mode)} · {t(`accessReview.state.${row.status}`)}</strong>{until(row.expires_at)}
        <p><code>{row.id}</code> · {t('accessReview.author')} {label(row.created_by)}</p>
        <Scopes names={row.scopes} />
      </>} />
      <Group title={t('accessReview.keys')} rows={rows.keys} identity={row => row.id} render={row => <>
        <strong>{t(`accessReview.owner.${row.owner}`)} · {row.mode ? mode(row.mode) : t('accessReview.management')} · {t(`accessReview.state.${row.status}`)}</strong>
        {row.agent && <Badge variant="outline">{t('accessReview.agent')}</Badge>}{until(row.expires_at)}
        <p><code>{row.id}</code> · {t('accessReview.author')} {source(row.created_by)}</p>
        {row.installation && <p>{t('accessReview.app')} <code>{row.installation}</code></p>}
        {row.status === 'active' && schedule(row.previous_expires_at)}
        <Scopes names={row.scopes} />
        {row.grantable_scopes.length > 0 && <p>{t('accessReview.mayGrant')} {row.grantable_modes.map(mode).join(' · ')} <Scopes names={row.grantable_scopes} /></p>}
      </>} />
      <Group title={t('accessReview.hooks')} rows={rows.webhooks} identity={row => row.id} render={row => <>
        <strong>{mode(row.mode)} · {t(`accessReview.state.${row.status}`)}</strong> {active(row.grant_active)}
        <p><code>{row.id}</code> · {t('accessReview.ownerLabel')} {source(row.owner)}</p>
        {row.grant_active && schedule(row.previous_until)}
        <Scopes names={row.enabled_events} />
      </>} />
      <Group title={t('access.tabs.pending')} rows={rows.invitations} identity={row => row.id} render={row => <>
        <GrantLabel grant={{ role: row.role, ...(row.scopes ? { scopes: row.scopes } : {}) }} />
        <p>{active(row.grant_active)} · {t('accessReview.join')} <Time value={row.expires_at} />{until(row.access_expires_at)}</p>
        <p><code>{row.id}</code> · {t('accessReview.author')} {source(row.grantor)}</p>
      </>} />
    </div>
  </>;
}

function Scopes({ names }: { names: string[] }) {
  return <span className="review-scopes">{names.map(name => <code key={name}>{name}</code>)}</span>;
}
function Group<T>({ title, rows, identity, render }: { title: string; rows: T[]; identity: (row: T) => string; render: (row: T) => ReactNode }) {
  const { t } = useI18n();
  const [limit, setLimit] = useState(10);
  return <section aria-label={title}>
    <h3>{title} <Badge variant="secondary">{rows.length}</Badge></h3>
    {rows.length > 0 && <ul className="access-list">{rows.slice(0, limit).map(row =>
      <li className="access-row" key={identity(row)}><div>{render(row)}</div></li>)}</ul>}
    {rows.length > limit && <Button variant="outline" onClick={() => setLimit(limit + 20)}>{t('accessReview.more', { group: title })}</Button>}
  </section>;
}
