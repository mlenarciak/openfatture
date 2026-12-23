import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { todayInRome } from '@openfatture/domain/civil-date';
import { unwrap, V1ProblemError } from '@/api/v1-client';
import type { components } from '@/api/v1-schema';
import { CheckField, SelectField, TextField } from '@/components/form-fields';
import { Button } from '@/components/ui/button';
import { NativeSelectOption as Option } from '@/components/ui/native-select';
import { LocalizedError, useI18n } from '@/i18n';
import { useRights } from '../access/rights';
import { Loading, Problem, Time } from '../access/shared';
import { assertCurrent, useBilling } from './billing';
import { Pager, usePages } from './pagination';

type Route = components['schemas']['ReceivingRoute'];
type Observation = components['schemas']['ReceivingRegistrationRequest']['observation'];
const results = ['registered', 'elsewhere', 'none'] as const;
const changed = () => new LocalizedError('receiving.changed');

export default function ReceivingRoute({ company }: { company: string }) {
  const { t, date, locale } = useI18n();
  const { owner, manages } = useRights();
  const { api, mode, session, check } = useBilling(company);
  const cache = useQueryClient();
  const [saved, setSaved] = useState<Observation>();
  const [failure, setFailure] = useState<unknown>();
  const [writing, setWriting] = useState(false);
  const queryKey = ['v1', company, mode, 'receiving_route', session?.subject];
  const query = useQuery({
    queryKey, retry: false, gcTime: 0, refetchOnWindowFocus: false,
    queryFn: async ({ signal }) => {
      if (session) await assertCurrent(session, signal);
      const data = check(await unwrap(api.GET('/v1/receiving_route', { signal })));
      if (data.company !== company || (session && (data.profile_vat_number !== session.opened.fiscal.profile.identity.vat_number ||
          data.profile_version !== session.opened.fiscal.version)) ||
          (!session && (data.state !== 'simulation' || data.registration !== 'not_applicable' || data.verified_at ||
            data.activated_at || data.registration_version || data.effective_vat_number || data.recipient_code || data.checked_on)) ||
          (data.state === 'ready' && (!data.recipient_code || data.effective_vat_number !== data.profile_vat_number))) throw changed();
      return data;
    },
  });
  const task = useRef<AbortController | null>(null);
  useEffect(() => () => task.current?.abort(), []);
  async function save(row: Route, result: Observation, checked: string, digest: string) {
    if (!session || !owner || task.current || !row.recipient_code || !row.effective_vat_number || row.state !== 'ready') return;
    const { signal } = task.current = new AbortController();
    setSaved(undefined); setWriting(true); setFailure(undefined);
    try {
      await assertCurrent(session, signal);
      signal.throwIfAborted();
      const entry = check(await unwrap(api.POST('/v1/receiving_route/registrations', {
        params: { header: { 'OpenFatture-Company': company, 'OpenFatture-Mode': mode } },
        body: {
          checked_on: checked, observation: result, evidence_sha256: digest, portal_reviewed: true,
          route_token: row.route_token, vat_number: row.effective_vat_number, recipient_code: row.recipient_code,
        }, signal,
      })));
      if (entry.company !== company || entry.recorded_by !== session.subject || entry.observation !== result ||
          entry.evidence_sha256 !== digest || entry.recipient_code !== row.recipient_code || entry.checked_on !== checked ||
          entry.route_token !== row.route_token || entry.version !== row.registration_version + 1) throw changed();
      if (!signal.aborted) setSaved(result);
    } catch (issue) {
      if (!signal.aborted) setFailure(issue instanceof V1ProblemError && issue.status === 409 ? changed() : issue);
    } finally {
      await cache.invalidateQueries({ queryKey });
      task.current = null;
      if (!signal.aborted) setWriting(false);
    }
  }
  if (query.isPending) return <Loading />;
  if (query.error) return <Problem error={query.error} retry={() => void query.refetch()} />;
  const row = query.data;
  return <div className="grid min-w-0 gap-4 pt-3 [overflow-wrap:anywhere]">
    <dl>
      <dt>{t('receiving.profile')}</dt><dd>{row.profile_vat_number}</dd>
      <dt>{t('receiving.channel')}</dt><dd><strong>{t(`receiving.state.${row.state}`)}</strong></dd>
      {row.state === 'ready' && <>
        <dt>{t('receiving.buyer')}</dt><dd>{row.effective_vat_number}</dd>
        <dt>{t('receiving.code')}</dt><dd><strong><code>{row.recipient_code}</code></strong></dd>
      </>}
      {row.verified_at && <><dt>{t('receiving.verified')}</dt><dd><Time value={row.verified_at} /></dd></>}
      {row.activated_at && <><dt>{t('receiving.activated')}</dt><dd><Time value={row.activated_at} /></dd></>}
      {row.activation_evidence_recorded && session && <><dt>{t('receiving.activation')}</dt><dd>{t('receiving.evidence')}</dd></>}
      <dt>{t('receiving.portal')}</dt><dd>{t(`receiving.check.${row.registration}`)}
        {row.checked_on && <p className="field-hint">{t('receiving.last', { date: date(row.checked_on, 'numeric') })}</p>}</dd>
    </dl>
    <p>{t(session ? 'receiving.help' : 'receiving.simulation')}</p>
    <div className="flex flex-wrap items-center gap-3">
      <a className="link-button" href={`/docs/${locale}/api/sdicoop/`}>{t('receiving.guide')}</a>
      <Button type="button" variant="outline" disabled={writing || query.isFetching} onClick={() => {
        setFailure(undefined); setSaved(undefined); void query.refetch();
      }}>{t('receiving.refresh')}</Button>
    </div>
    {session && owner && row.state === 'ready' && <ObservationForm key={row.route_token} row={row}
      disabled={writing || query.isFetching} save={save} />}
    {failure != null && <Problem error={failure} />}
    {saved && <p role="status">{t('receiving.saved')} · {t(`receiving.check.${saved}`)}</p>}
    {session && manages && row.registration_version > 0 && <History key={row.registration_version} company={company} />}
  </div>;
}

function ObservationForm({ row, disabled, save }: {
  row: Route; disabled: boolean; save: (row: Route, result: Observation, checked: string, digest: string) => Promise<void>;
}) {
  const { t } = useI18n();
  const [result, setResult] = useState<Observation | ''>('');
  const [day, setDay] = useState<string>(todayInRome());
  const [digest, setDigest] = useState('');
  const [failure, setFailure] = useState(false);
  const [confirmed, setConfirmed] = useState(false);
  const [reading, setReading] = useState(false);
  const first = row.activated_at ? todayInRome(new Date(row.activated_at)) : '';
  const min = row.checked_on && row.checked_on > first ? row.checked_on : first;
  const ready = !!result && confirmed && !!digest && day >= min && day <= todayInRome();
  async function select(file?: File) {
    setDigest(''); setFailure(false); setConfirmed(false);
    if (!file) return;
    if (!file.size || file.size > 10 * 1024 * 1024) { setFailure(true); return; }
    setReading(true);
    try {
      const bytes = new Uint8Array(await crypto.subtle.digest('SHA-256', await file.arrayBuffer()));
      setDigest(Array.from(bytes, n => n.toString(16).padStart(2, '0')).join(''));
    } catch { setFailure(true); } finally { setReading(false); }
  }
  const submit = (event: FormEvent) => {
    event.preventDefault();
    if (result && ready && !disabled && !reading) void save(row, result, day, digest);
  };
  return <details>
    <summary className="cursor-pointer font-medium">{t('receiving.observe')}</summary>
    <form onSubmit={submit}>
      <fieldset className="grid min-w-0 gap-4 pt-4" disabled={disabled || reading}>
        <legend className="sr-only">{t('receiving.observe')}</legend>
        <SelectField name="observation" required value={result} label={t('receiving.result')} onChange={event => {
          setResult(results.find(value => value === event.target.value) ?? ''); setConfirmed(false);
        }}>
          <Option value="">{t('receiving.choose')}</Option>
          {results.map(value => <Option value={value} key={value}>{t(`receiving.check.${value}`)}</Option>)}
        </SelectField>
        <TextField name="checked_on" type="date" required min={min} max={todayInRome()} value={day}
          label={t('receiving.day')} onChange={event => { setDay(event.target.value); setConfirmed(false); }} />
        <TextField name="proof" type="file" label={t('receiving.proof')} hint={t('receiving.local')}
          error={failure ? t('receiving.invalid') : undefined} onChange={event => {
            const file = event.currentTarget.files?.[0];
            event.currentTarget.value = '';
            void select(file);
          }} />
        {digest && <code>{digest}</code>}
        <CheckField checked={confirmed} disabled={!digest || !result}
          onChange={event => setConfirmed(event.target.checked)}>{t('receiving.attest', { vat: row.profile_vat_number })}</CheckField>
        <Button type="submit" disabled={!ready}>{t('receiving.record')}</Button>
      </fieldset>
    </form>
  </details>;
}

function History({ company }: { company: string }) {
  const { t, date } = useI18n();
  const { api, mode, session } = useBilling(company);
  const pages = usePages(company);
  const [open, setOpen] = useState(false);
  const history = useQuery({
    queryKey: ['v1', company, mode, 'receiving_route', session?.subject, 'registrations', pages.cursor],
    retry: false, gcTime: 0, enabled: open && !!session,
    queryFn: async ({ signal }) => {
      if (!session) throw changed();
      await assertCurrent(session, signal);
      const result = await unwrap(api.GET('/v1/receiving_route/registrations', { signal, params: {
        header: { 'OpenFatture-Company': company, 'OpenFatture-Mode': mode }, query: { cursor: pages.cursor, limit: 10 },
      } }));
      if (result.data.some(item => item.company !== company || !item.livemode)) throw changed();
      return result;
    },
  });
  return <details open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="cursor-pointer font-medium">{t('receiving.history')}</summary>
    <div ref={pages.top} tabIndex={-1} className="grid gap-3 pt-3">
      {history.isPending ? <Loading /> : history.error ? <Problem error={history.error} retry={() => void history.refetch()} /> : <>
        {history.data.data.map(record => <dl key={record.version}>
          <dt>{date(record.checked_on, 'numeric')}</dt><dd>{t(`receiving.check.${record.observation}`)} · {record.recipient_code}</dd>
          <dt>{t('receiving.operator')}</dt><dd>{record.recorded_by} · <Time value={record.recorded_at} /></dd>
          <dt>{t('receiving.fingerprint')}</dt><dd><code>{record.evidence_sha256}</code></dd>
        </dl>)}
        <Pager pages={pages} next={history.data.next_cursor} />
      </>}
    </div>
  </details>;
}
