import { useEffect, useId, useRef, useState } from 'react';
import { useQueryClient } from '@tanstack/react-query';
import { byteDigest } from '@/lib/checksum';
import { unwrap } from '@/api/v1-client';
import type { components } from '@/api/v1-schema';
import { LocalizedError, useI18n } from '@/i18n';
import { CheckField, TextField } from '@/components/form-fields';
import { Button } from '@/components/ui/button';
import { Problem } from '../access/shared';
import { useCommercial, useReviewedWrite } from './commercial-workspace';
import { rehearse, type Choice, type Selection, type Trial } from './erp-model';
import { Receipt, TrialHistory, TryERP } from './erp-trials';
import { base64File, MAX_SOURCE_BYTES } from './read-file';
import './erp-trials.css';

type Preview = components['schemas']['InvoiceSubmissionPreview'];
const explain = {
  signed_envelope: 'signed', zip: 'signed', xml_signature: 'signed', invalid_xml: 'xml', validation_failed: 'xml',
  multiple_bodies: 'format', inspection_limit: 'format', unsupported_format: 'format', test_marker: 'test',
  unsupported_issuer_role: 'issuer', issuer_mismatch: 'issuer', tax_regime_mismatch: 'regime', unsupported_tax_rows: 'regime',
  unsupported_document_type: 'format', unsupported_currency: 'format', unsupported_buyer: 'buyer', expected_buyer_mismatch: 'buyer',
  missing_totals: 'totals', totals_require_review: 'totals', expected_total_mismatch: 'totals', invalid_date: 'date',
  future_date: 'date', date_rollback: 'date', expected_date_mismatch: 'date', series_not_found: 'register',
  year_not_open: 'register', number_mismatch: 'number', number_taken: 'number', expected_number_mismatch: 'number',
  source_changed: 'changed', review_changed: 'changed', filing_unverified: 'filing', already_submitted: 'filing',
} as const satisfies Record<Preview['findings'][number], string>;

function Comparison({ report }: { report: Preview }) {
  const { t, date } = useI18n();
  const reasons = [...new Set(report.findings.map(reason => explain[reason] ?? 'xml'))];
  return <div className="erp-result grid min-w-0 gap-3 [overflow-wrap:anywhere]">
    <strong role="status">{t(report.matches ? 'files.match' : 'files.review')}</strong>
    {!!reasons.length && <ul className="list-disc ps-5">{reasons.map(reason => <li key={reason}>{t(`files.reasons.${reason}`)}</li>)}</ul>}
    <dl className="erp-terms">
      <div><dt>{t('files.supplier')}</dt><dd>{report.supplier?.name} {report.supplier?.vat_number}</dd></div>
      <div><dt>{t('files.customer')}</dt><dd>{report.buyer?.name} {report.buyer?.vat_number}</dd></div>
      {report.series && <div><dt>{t('erp.label')}</dt><dd>{t(report.numbering_authority === 'erp' ? 'erp.external' : 'erp.internal')}</dd></div>}
      <div><dt>{t(report.corrects ? 'erpTrial.previous' : 'files.next')}</dt>
      <dd>{report.corrects ?? [report.series ?? '—', report.next_number ?? '—'].join(' · ')}</dd></div>
      <div><dt>{t('files.documents')}</dt>{report.documents.map(doc => <dd key={doc.index}>
        {doc.number ?? '—'} · {doc.date ? date(doc.date, 'numeric') || doc.date : '—'} · {doc.document_total ?? '—'} {doc.currency}
      </dd>)}{!report.documents.length && <dd>—</dd>}</div>
    </dl>
    <details>
      <summary>{t('files.details')}</summary>
      <p>{[...report.findings, ...report.issue_codes].join(' · ')}</p>
      <dl>
        <dt>{t('files.source')}</dt><dd><code>{report.source_sha256}</code></dd>
        <dt>{t('files.digest')}</dt><dd><code>{report.review_sha256}</code></dd>
      </dl>
    </details>
  </div>;
}

export default function CompareXml({ company }: { company: string }) {
  const { t } = useI18n();
  const workspace = useCommercial(company, 'compare');
  const { api, check, rights, live, keys } = workspace;
  const [previous, setPrevious] = useState<Trial>();
  const [selection, setSelection] = useState<Selection>();
  const [receipt, setReceipt] = useState<Trial>();
  const [history, setHistory] = useState(false);
  const [version, setVersion] = useState(0);
  const entry = useRef<HTMLDivElement>(null);
  const fileInfo = useId();
  const write = useReviewedWrite();
  const cache = useQueryClient();
  const [file, setFile] = useState<File>();
  const [series, setSeries] = useState('');
  const [verified, setVerified] = useState(false);
  const [checking, setBusy] = useState(false);
  const busy = checking || write.busy;
  const [report, setReport] = useState<Preview>();
  const [error, setError] = useState<unknown>();
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  function clear() {
    setError(undefined); setReport(undefined); setSelection(undefined); setReceipt(undefined); write.clear();
  }
  function change(row?: Trial) {
    if (busy) return;
    clear(); setFile(undefined); setVerified(false); setSeries(row?.series ?? ''); setPrevious(row);
    setHistory(false); setVersion(value => value + 1);
    entry.current?.focus();
  }
  function record(reference: string, outcome: Choice) {
    if (!selection || live || busy || receipt) return;
    void write.run(async signal => {
      const row = await rehearse(workspace, selection, reference, outcome, signal);
      signal.throwIfAborted();
      setReceipt(row); setHistory(false);
      void cache.invalidateQueries({ queryKey: keys.series(company) });
    });
  }
  async function submit() {
    if (!file || busy || request.current || (previous && (live || !rights.issue))) return;
    const { signal } = request.current = new AbortController();
    setBusy(true);
    clear();
    try {
      const xml_base64 = await base64File(file, signal);
      const result = check(await unwrap(api.POST('/v1/invoice_submissions/preview', { signal, body: {
        xml_base64, ...(series && { series }), ...(previous && { corrects: previous.id }), filing_status: verified ? 'not_submitted' : 'unverified',
        ...(report && { expected: { source_sha256: report.source_sha256, review_sha256: report.review_sha256 } }),
      } })));
      if (result.company !== company || (result.corrects ?? null) !== (previous?.id ?? null) || result.bytes !== file.size ||
          result.source_sha256 !== await byteDigest(await file.arrayBuffer())) throw new LocalizedError('erpTrial.changed');
      if (!live && rights.issue && verified && result.matches && result.numbering_authority === 'erp') {
        const owner = await workspace.operator(signal);
        if (!signal.aborted) setSelection({ file, review: result, owner, previous });
      }
      if (!signal.aborted) setReport(result);
    } catch (issue) { if (!signal.aborted) setError(issue); }
    finally { request.current = null; if (!signal.aborted) setBusy(false); }
  }
  const invalid = !!file && (!file.size || file.size > MAX_SOURCE_BYTES);
  return <section className="erp-files min-w-0 border p-4" aria-labelledby="compare-heading">
    <header className="grid gap-2">
      <h2 id="compare-heading">{t('files.heading')}</h2>
      <p>{t('files.lead')}</p>
    </header>
    <div ref={entry} tabIndex={-1} className="grid min-w-0 gap-3">
      {previous && <div className="grid min-w-0 gap-2">
        <strong>{t('erpTrial.correcting', { number: previous.number })}</strong>
        <p>{t('erpTrial.replacement')}</p>
        <Button type="button" className="justify-self-start" variant="outline" disabled={busy} onClick={() => change()}>{t('common.cancel')}</Button>
      </div>}
      <form key={version} className="grid min-w-0 gap-3" onSubmit={event => { event.preventDefault(); void submit(); }}>
        <div className="erp-grid">
          <div className="text-field">
            <label className="erp-picker">
              {t('files.sourceLabel')}
              <input className="sr-only" name="erp_xml" type="file" required accept=".xml,application/xml,text/xml"
                aria-describedby={fileInfo} aria-invalid={invalid || undefined} disabled={busy}
                onChange={event => { clear(); setVerified(false); setFile(event.currentTarget.files?.[0]); }} />
              <span>{t(file ? 'foreignEntry.replace' : 'foreignEntry.select')}</span>
            </label>
            <div id={fileInfo} role="status">
              {file && <bdi>{file.name}</bdi>}
              {invalid && <p className="field-error">{t('files.limit')}</p>}
            </div>
          </div>
          <TextField name="erp_series" readOnly={!!previous} label={t('files.series')} value={series} pattern="[A-Z0-9][A-Z0-9_\x2D]{0,9}" maxLength={10} disabled={busy}
            onChange={event => { clear(); setSeries(event.target.value.toUpperCase()); }} />
        </div>
        <CheckField checked={verified} disabled={busy} onChange={event => { clear(); setVerified(event.target.checked); }}>{t('files.check')}</CheckField>
        <div className="flex flex-wrap gap-2">
          <Button disabled={busy || invalid || !file} type="submit">
            {t(busy ? 'files.wait' : report ? 'files.repeat' : 'files.submit')}
          </Button>
          {file && !receipt && <Button variant="outline" type="button" disabled={busy} onClick={() => change(previous)}>{t('erpTrial.remove')}</Button>}
        </div>
      </form>
      {error !== undefined && <Problem error={error} />}
      {report && <Comparison report={report} />}
      {!live && selection && rights.issue && (!receipt
        ? <TryERP key={selection.review.review_sha256} selection={selection} busy={busy} onRun={record} />
        : <div className="grid min-w-0 gap-3">
          <p role="status">{t('erpTrial.saved')}</p>
          {!history && <Receipt workspace={workspace} owner={selection.owner} row={receipt} correct={change} busy={busy} />}
          <Button type="button" variant="outline" className="justify-self-start" onClick={() => change()}>{t('erpTrial.again')}</Button>
        </div>)}
      {write.failure && <div>
        <Problem error={write.failure} />
        <p>{t('erpTrial.recover')}</p>
      </div>}
    </div>
    {!live && <div className="grid min-w-0 gap-3 border-t pt-4">
      <Button type="button" variant="outline" className="justify-self-start" aria-expanded={history} disabled={busy}
        onClick={() => setHistory(!history)}>{t('erpTrial.history')}</Button>
      {history && <TrialHistory key={company} workspace={workspace} correct={change} busy={busy} />}
    </div>}
  </section>;
}
