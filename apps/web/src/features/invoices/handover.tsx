import { useEffect, useRef, useState, type FormEvent } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { todayInRome } from '@openfatture/domain/civil-date';
import { boundV1, unwrap, V1ProblemError } from '@/api/v1-client';
import type { components } from '@/api/v1-schema';
import { CheckField, SelectField, TextField } from '@/components/form-fields';
import { Button } from '@/components/ui/button';
import { NativeSelectOption as Option } from '@/components/ui/native-select';
import { LocalizedError, useI18n } from '@/i18n';
import { saveBlob } from '@/lib/download';
import { Loading, Problem, Time } from '../access/shared';
import { privileged, useRights } from '../access/rights';
import { assertCurrent, useBilling } from './billing';
import { firstNumber, inspectReport, matchesReport, verifyOpening, type Opening, type Report } from './handover-model';
import type { Profile } from './model';

const changed = () => new LocalizedError('handover.changed');

async function operator(company: string, signal: AbortSignal) {
  const me = await unwrap(boundV1().GET('/v1/me', { signal }));
  const member = me.memberships?.companies.find(item => item.id === company);
  if (me.credential.type !== 'session' || !me.user?.subject || !member || !privileged(member.role)) throw changed();
  return { subject: me.user.subject, role: member.role, account: member.account };
}

export default function Handover({ profile }: { profile: Profile }) {
  const { t, locale, date } = useI18n();
  const { company, livemode, version } = profile;
  const { api, mode, session, keys } = useBilling(company);
  const { owner } = useRights();
  const scope = { company, livemode, vat: profile.profile.identity.vat_number };
  const header = { 'OpenFatture-Company': company, 'OpenFatture-Mode': mode };
  const cache = useQueryClient();
  const queryKey = ['v1', company, mode, 'numbering_openings', version, session?.subject];
  const query = useQuery({
    queryKey, gcTime: 0, retry: false, refetchOnWindowFocus: false,
    queryFn: async ({ signal }) => {
      const who = await operator(company, signal);
      if (owner !== (who.role === 'owner') || (session && session.subject !== who.subject)) throw changed();
      const rows: Opening[] = [];
      let cursor: string | null = null;
      do {
        const result: components['schemas']['NumberingOpeningList'] = await unwrap(api.GET('/v1/numbering_openings', {
          params: { header, query: { limit: 100, ...(cursor ? { cursor } : {}) } }, signal,
        }));
        rows.push(...await Promise.all(result.data.map(row => verifyOpening(row, scope))));
        if (result.has_more !== !!result.next_cursor || result.next_cursor && (cursor === result.next_cursor || rows.length >= 10000)) throw changed();
        cursor = result.next_cursor;
      } while (cursor);
      return { rows, who };
    },
  });
  const [report, setReport] = useState<Report>();
  const [code, setCode] = useState('');
  const [notice, setNotice] = useState<Opening>();
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState<unknown>();
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  const reset = () => { setReport(undefined); setCode(''); setNotice(undefined); };
  async function run(job: (signal: AbortSignal) => Promise<void>) {
    if (request.current) return;
    const { signal } = request.current = new AbortController();
    setBusy(true); setError(undefined); setNotice(undefined);
    try { await job(signal); }
    catch (issue) {
      if (!signal.aborted) setError(issue instanceof V1ProblemError && issue.status === 409 ? changed() : issue);
    } finally { request.current = null; if (!signal.aborted) setBusy(false); }
  }
  function select(file?: File) {
    reset(); setError(undefined);
    if (file) void run(async signal => {
      const data = await inspectReport(file, scope);
      signal.throwIfAborted();
      setReport(data);
      setCode(data.numbering_series[0]!.code);
    });
  }
  const book = report?.numbering_series.find(item => item.code === code);
  const current = book && query.data?.rows.find(row => row.code === code && row.year === book.year && row.status !== 'superseded');
  async function decide(action: { start: string; separate: boolean } | { number: string }) {
    if (!report || !book || !query.data || query.isFetching) return;
    const { who } = query.data;
    await run(async signal => {
      if (current) {
        const fresh = await verifyOpening(await unwrap(api.GET('/v1/numbering_openings/{id}', {
          params: { header, path: { id: current.id } }, signal,
        })), scope, current.id);
        if (fresh.status !== 'pending' || fresh.review_sha256 !== current.review_sha256) throw changed();
      }
      if (session) await assertCurrent(session, signal);
      else {
        const [actor, latest] = await Promise.all([
          operator(company, signal), unwrap(api.GET('/v1/company/profile', { params: { query: { mode } }, signal })),
        ]);
        if (actor.subject !== who.subject || actor.role !== who.role || actor.account !== who.account || latest.company !== company ||
            latest.livemode !== livemode || latest.version !== version || latest.profile.identity.vat_number !== scope.vat) throw changed();
      }
      signal.throwIfAborted();
      let saved: Opening;
      try {
        if ('start' in action) {
          saved = await verifyOpening(await unwrap(api.POST('/v1/numbering_openings', { params: { header }, body: {
            report, code, not_before: action.start, separate_reviewer: action.separate, ...(current ? { supersedes: current.id } : {}),
          }, signal })), scope);
          if (!matchesReport(saved, report) || saved.not_before !== action.start || saved.separate_reviewer !== action.separate ||
              saved.supersedes !== (current?.id ?? null) || saved.status !== 'pending' || saved.profile_version !== version) throw changed();
        } else {
          if (!owner || !current || current.profile_version !== version || action.number !== current.next_number ||
              (current.separate_reviewer && current.created_by === who.subject) || !matchesReport(current, report)) throw changed();
          saved = await verifyOpening(await unwrap(api.POST('/v1/numbering_openings/{id}/approve', {
            params: { header, path: { id: current.id } }, body: {
              review_sha256: current.review_sha256, expected_next_number: action.number, previous_writer_stopped: true,
              register_reconciled: true, exclusive_writer: 'openfatture',
            }, signal,
          })), scope, current.id);
          if (saved.review_sha256 !== current.review_sha256 || saved.status !== 'approved' || saved.approved_by !== who.subject) throw changed();
        }
      } finally {
        // Even a lost response may have put the register on hold or released it.
        await Promise.all([queryKey, keys.series(company), keys.previews(company)].map(key => cache.invalidateQueries({ queryKey: key })));
      }
      signal.throwIfAborted();
      reset(); setNotice(saved);
    });
  }
  return <div className="grid min-w-0 gap-4 pt-3 [overflow-wrap:anywhere]">
    <p>{t(livemode ? 'handover.live' : 'handover.test')} · {company} · {scope.vat}</p>
    <p>{t('handover.intro')} <a className="link-button" href={`/docs/${locale}/api/numbering-openings/`}>{t('handover.guide')}</a></p>
    {query.isPending ? <Loading /> : query.error ? <Problem error={query.error} retry={() => void query.refetch()} /> : <>
      <TextField type="file" name="report" accept="application/json,.json" label={t('handover.file')} hint={t('handover.privacy')}
        disabled={busy || query.isFetching} className="min-w-0" onChange={event => {
          const selected = event.currentTarget.files?.[0];
          event.currentTarget.value = '';
          select(selected);
        }} />
      {book && report && <>
        <SelectField name="register" label={t('handover.register')} value={code} disabled={busy} onChange={event => {
          setCode(event.target.value); setError(undefined);
        }}>
          {report.numbering_series.map(item => <Option key={item.code} value={item.code}>{item.code} · {String(item.year)}</Option>)}
        </SelectField>
        <dl>
          <dt>{t('handover.checked')}</dt><dd>{String(report.counts.xml_verified)}</dd>
          <dt>{t('srl.series.last')}</dt><dd>{date(book.last_date, 'numeric')}</dd>
          <dt>{t('handover.first')}</dt><dd><strong>{firstNumber(book)}</strong></dd>
          <dt>{t('handover.report')}</dt><dd><code>{report.report_sha256}</code></dd>
        </dl>
        {current && <RecordDetails record={current} />}
        {current?.status === 'approved' ? <p>{t('handover.closed')}</p> : <Decision
          key={[report.report_sha256, code, current?.review_sha256, query.data.who.subject].join('.')}
          current={current} book={book} matching={!!current && matchesReport(current, report) && version === current.profile_version}
          owner={owner} subject={query.data.who.subject} live={livemode} busy={busy || query.isFetching} submit={decide} />}
        <Button type="button" variant="outline" disabled={busy} onClick={() => { reset(); setError(undefined); }}>{t('handover.clear')}</Button>
      </>}
      <p role="status">{notice && t(notice.status === 'approved' ? 'handover.released' : 'handover.held', { number: notice.next_number })}</p>
      {error != null && <Problem error={error} />}
      <div className="summary-heading">
        <h3>{t('handover.decisions')}</h3>
        <Button type="button" variant="outline" disabled={busy || query.isFetching} onClick={() => {
          reset(); setError(undefined); void query.refetch();
        }}>{t('handover.refresh')}</Button>
      </div>
      {!query.data.rows.length && <p>{t('handover.empty')}</p>}
      {query.data.rows.map(row => <details key={row.id}>
        <summary className="cursor-pointer">{row.code} · {String(row.year)} · {row.next_number} · {t(`handover.${row.status}`)}</summary>
        <RecordDetails record={row} />
      </details>)}
    </>}
  </div>;
}

function Decision({ current, book, matching, owner, subject, live, busy, submit }: {
  current?: Opening; book: Report['numbering_series'][number]; matching: boolean; owner: boolean; subject: string;
  live: boolean; busy: boolean; submit: (action: { start: string; separate: boolean } | { number: string }) => Promise<void>;
}) {
  const { t } = useI18n();
  const [replace, setReplace] = useState(false);
  const [start, setStart] = useState(todayInRome() as string);
  const [separate, setSeparate] = useState(!!current?.separate_reviewer);
  const [lock, setLock] = useState(false);
  const [number, setNumber] = useState('');
  const [stopped, setStopped] = useState(false);
  const [reviewed, setReviewed] = useState(false);
  const [exclusive, setExclusive] = useState(false);
  const separateNeeded = current?.separate_reviewer && current.created_by === subject;
  const propose = !current || replace;
  const ready = propose ? lock && start >= book.last_date && start.startsWith(book.year + '-')
    : owner && matching && !separateNeeded && stopped && reviewed && exclusive && number === current.next_number;
  const confirm = (event: FormEvent) => {
    event.preventDefault();
    if (busy || !ready) return;
    void submit(propose ? { start, separate } : { number });
  };
  return <form onSubmit={confirm}>
    <fieldset disabled={busy} className="grid min-w-0 gap-4">
      <legend className="sr-only">{t('handover.title')}</legend>
      {current && <CheckField checked={replace} onChange={event => {
        setReplace(event.target.checked); setNumber(''); setReviewed(false); setStopped(false); setExclusive(false); setLock(false);
      }}>{t('handover.replace')}</CheckField>}
      {propose ? <>
        <TextField type="date" name="not_before" label={t('srl.series.start')} value={start}
          min={book.last_date} max={`${book.year}-12-31`} required onChange={event => { setStart(event.target.value); setLock(false); }} />
        <CheckField disabled={current?.separate_reviewer} checked={separate} onChange={event => {
          setSeparate(event.target.checked); setLock(false);
        }}>{t('handover.separate')}</CheckField>
        {separate && <p className="field-hint">{t('handover.permanent')}</p>}
        <CheckField checked={lock} onChange={event => setLock(event.target.checked)}>{t('handover.lock')}</CheckField>
        <Button type="submit" disabled={!ready || busy}>{t('handover.propose')}</Button>
      </> : !matching ? <p role="alert">{t('handover.different')}</p> : !owner || separateNeeded ?
        <p>{t(separateNeeded ? 'handover.another' : 'handover.owner')}</p> : <>
          <TextField label={t('handover.type')} name="expected_next_number" value={number} maxLength={20} autoComplete="off" required
            onChange={event => setNumber(event.target.value)} />
          <CheckField checked={reviewed} onChange={event => setReviewed(event.target.checked)}>{t('handover.reconciled')}</CheckField>
          <CheckField checked={stopped} onChange={event => setStopped(event.target.checked)}>{t('handover.stopped')}</CheckField>
          <CheckField checked={exclusive} onChange={event => setExclusive(event.target.checked)}>{t('handover.exclusive')}</CheckField>
          <p>{t('handover.final')}</p>
          <Button type="submit" disabled={!ready || busy}>{t(live ? 'handover.approve' : 'handover.simulate')}</Button>
        </>}
    </fieldset>
  </form>;
}

function RecordDetails({ record: row }: { record: Opening }) {
  const { t, date } = useI18n();
  return <div className="grid min-w-0 gap-3 pt-2">
    <dl>
      <dt>{t(`handover.${row.status}`)}</dt><dd>{row.id}</dd>
      <dt>{t('handover.first')}</dt><dd><strong>{row.next_number}</strong></dd>
      <dt>{t('handover.previous')}</dt><dd>{row.previous_next === null ? '—' : String(row.previous_next)}</dd>
      <dt>{t('srl.series.last')}</dt><dd>{date(row.last_date, 'numeric')}</dd>
      <dt>{t('srl.series.start')}</dt><dd>{date(row.not_before, 'numeric')}</dd>
      <dt>{t('handover.author')}</dt><dd>{row.created_by} · <Time value={row.created} /></dd>
      <dt>{t('handover.reviewer')}</dt><dd>{t(row.separate_reviewer ? 'handover.separateRule' : 'handover.ownerRule')}</dd>
      {row.approved_at && <><dt>{t('handover.by')}</dt><dd>{row.approved_by} · <Time value={row.approved_at} /></dd></>}
      <dt>{t('handover.version')}</dt><dd>{String(row.profile_version)}</dd>
      <dt>{t('handover.history')}</dt><dd>{String(row.history_entries)} · <code>{row.history_sha256}</code></dd>
      <dt>{t('handover.manifest')}</dt><dd><code>{row.manifest_sha256}</code></dd>
      <dt>{t('handover.report')}</dt><dd><code>{row.report_sha256}</code></dd>
      <dt>{t('handover.review')}</dt><dd><code>{row.review_sha256}</code></dd>
    </dl>
    <Button type="button" variant="outline" onClick={() => saveBlob(new Blob([JSON.stringify(row, null, 2)], {
      type: 'application/json',
    }), `${row.id}-${row.status}.json`)}>{t('handover.download')}</Button>
  </div>;
}
