import { useEffect, useId, useRef, useState } from 'react';
import { maxStatementBytes, prepareStatement, statementAccount, StatementFileError, verifyImport,
  type FileProblem, type PreparedStatement } from '@openfatture/domain/statement-file';
import { unwrap, V1ProblemError } from '@/api/v1-client';
import { CheckField, TextField } from '@/components/form-fields';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/i18n';
import { euro } from './money';
import type { Operator, StatementContext } from './statement-context';
import { changed } from './statement-model';

type Progress = { inserted: number; existing: number; prior: number; expected: number; state: 'running' | 'done' | 'stopped' | 'conflict' | 'failed' };
type Problem = { code: FileProblem; line: number };

export function StatementImport({ ctx, who, refresh }: { ctx: StatementContext; who: Operator; refresh: () => void }) {
  const { company, live, api, operator } = ctx;
  const { t, locale } = useI18n();
  const [account, setAccount] = useState('');
  const [prepared, review] = useState<PreparedStatement>();
  const [problem, error] = useState<Problem>();
  const [progress, update] = useState<Progress>();
  const [reading, read] = useState(false);
  const [checked, check] = useState(false);
  const fileInput = useRef<HTMLInputElement>(null);
  const hint = useId();
  const version = useRef(0);
  const request = useRef<AbortController | null>(null);
  const stop = useRef(false);
  const busy = progress?.state === 'running';
  const summary = prepared?.summary;
  useEffect(() => () => { version.current++; request.current?.abort(); }, []);

  function clear() {
    version.current++;
    review(undefined); check(false); error(undefined); update(undefined); read(false);
  }
  async function inspect(file?: File) {
    clear();
    if (!file) return;
    const current = version.current;
    read(true);
    try {
      if (!file.size || file.size > maxStatementBytes) throw new StatementFileError('size');
      const data = await prepareStatement(new Uint8Array(await file.arrayBuffer()), { account, company, livemode: live });
      if (current === version.current) review(data);
    } catch (issue) {
      if (current === version.current) error(issue instanceof StatementFileError ? issue : { code: 'format', line: 0 });
    } finally { if (current === version.current) read(false); }
  }
  async function send() {
    if (!prepared || !checked || !ctx.importStatements || !summary || request.current || company !== summary.company ||
        summary.account !== account || summary.livemode !== live) return;
    const { signal } = request.current = new AbortController();
    const counts: Progress = { inserted: 0, existing: 0, prior: 0, state: 'running', expected: prepared.entries.length };
    update({ ...counts }); check(false); stop.current = false;
    try {
      const confirmed = new Set<string>();
      for (const body of prepared.entries) {
        if (stop.current || signal.aborted) break;
        await operator(signal, who);
        if (stop.current || signal.aborted) break;
        const call = api.POST('/v1/statement_movements', { body, signal });
        const row = await unwrap(call);
        const status = (await call).response.status;
        if (status !== 200 && status !== 201) throw changed();
        const match = await verifyImport(row, body, summary, status === 201);
        if (confirmed.has(match.id) || (status === 201 && (row.actor.type !== 'user' || row.actor.id !== who.subject))) throw changed();
        confirmed.add(match.id);
        if (status === 201) counts.inserted++;
        else counts.existing++;
        if (!match.sameEvidence) counts.prior++;
        if (!signal.aborted) update({ ...counts });
      }
      counts.state = confirmed.size === counts.expected ? 'done' : 'stopped';
    } catch (issue) {
      counts.state = issue instanceof V1ProblemError && issue.problem.code === 'statement_conflict' ? 'conflict' : 'failed';
    } finally {
      request.current = null;
      if (!signal.aborted) {
        update({ ...counts }); review(undefined); refresh();
      }
    }
  }

  return <section className="bank-import" aria-label={t('bank.file.name')}>
    <h3>{t('bank.file.name')}</h3>
    <p>{t('bank.file.intro')}</p>
    {!live && <a href="/docs/examples/statement-example.csv" download>{t('bank.file.example')}</a>}
    <fieldset disabled={busy} className="bank-inputs">
      <TextField name="account" value={account} onChange={event => { clear(); setAccount(event.target.value); }}
        autoComplete="off" maxLength={12} label={t('bank.account')} hint={t('bank.file.alias')}
        error={account && !statementAccount.test(account) ? t('bank.problems.account') : undefined} />
      <div className="bank-picker">
        <input ref={fileInput} hidden type="file" name="statement" aria-label={t('bank.file.select')} accept=".csv,text/csv"
          disabled={!statementAccount.test(account) || reading} onChange={event => {
            const file = event.target.files?.[0];
            event.target.value = '';
            void inspect(file);
          }} />
        <Button type="button" variant="outline" aria-describedby={hint} disabled={!statementAccount.test(account) || reading}
          onClick={() => fileInput.current?.click()}>{t(prepared ? 'bank.file.replace' : 'bank.file.select')}</Button>
        <p className="field-hint" id={hint}>{t('bank.file.limits')}</p>
      </div>
    </fieldset>
    {reading && <p role="status">{t('bank.file.reading')}</p>}
    {problem && <p role="alert" className="form-failure">
      {problem.line > 0 && t('bank.file.line', { line: problem.line })} {t(`bank.problems.${problem.code}`)}
    </p>}
    {summary && prepared && <div className="bank-preview">
      <strong>{t(live ? 'bank.file.live' : 'bank.file.test', { count: summary.rows, account })}</strong>
      <code>{company}</code>
      <dl className="cash-sums">{(['credit', 'debit'] as const).map(key =>
        <div key={key}><dt>{t(`bank.direction.${key}`)}</dt><dd>{euro(summary[key], locale)}</dd></div>)}</dl>
      <details>
        <summary>{t('bank.file.review')}</summary>
        <code>{summary.evidence_sha256}</code>
        <ol className="bank-lines">{prepared.entries.map((entry, i) => <li key={entry.reference_sha256}>
          <span>{t('bank.file.line', { line: i + 2 })} · {entry.date} · {t(`bank.direction.${entry.direction}`)} · {euro(entry.amount, locale)}</span>
          <code>{entry.reference_sha256.slice(0, 12)}</code>
        </li>)}</ol>
      </details>
      <p className="field-hint">{t('bank.file.replay')}</p>
      {!busy && <>
        <CheckField checked={checked} onChange={event => check(event.target.checked)}>{t('bank.file.confirm')}</CheckField>
        <div className="flex flex-wrap gap-2">
          <Button type="button" disabled={!checked} onClick={() => void send()}>{t(live ? 'bank.file.importLive' : 'bank.file.importTest')}</Button>
          <Button type="button" variant="outline" onClick={clear}>{t('cash.cancel')}</Button>
        </div>
      </>}
    </div>}
    {progress && <div className="bank-result" role={progress.state === 'failed' || progress.state === 'conflict' ? 'alert' : 'status'}>
      <strong>{t(`bank.progress.${progress.state}`, { line: progress.inserted + progress.existing + 2 })}</strong>
      <p>{t('bank.progress.count', { rows: progress.expected, added: progress.inserted, known: progress.existing, prior: progress.prior })}</p>
      {busy && <Button type="button" variant="outline" onClick={() => { stop.current = true; }}>{t('bank.progress.stop')}</Button>}
    </div>}
  </section>;
}
