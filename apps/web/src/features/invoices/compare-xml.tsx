import { useEffect, useRef, useState } from 'react';
import { unwrap } from '@/api/v1-client';
import type { components } from '@/api/v1-schema';
import { useI18n } from '@/i18n';
import { CheckField, TextField } from '@/components/form-fields';
import { Button } from '@/components/ui/button';
import { Problem } from '../access/shared';
import { useBilling } from './billing';
import { base64File, MAX_SOURCE_BYTES } from './read-file';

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
  const { t } = useI18n();
  const reasons = [...new Set(report.findings.map(reason => explain[reason] ?? 'xml'))];
  return <div className="grid min-w-0 gap-3 [overflow-wrap:anywhere]">
    <strong role="status">{t(report.matches ? 'files.match' : 'files.review')}</strong>
    <ul className="list-disc ps-5">{reasons.map(reason => <li key={reason}>{t(`files.reasons.${reason}`)}</li>)}</ul>
    <dl className="grid gap-1">
      <dt>{t('files.supplier')}</dt><dd>{report.supplier?.name} {report.supplier?.vat_number}</dd>
      <dt>{t('files.customer')}</dt><dd>{report.buyer?.name} {report.buyer?.vat_number}</dd>
      {report.series && <><dt>{t('erp.label')}</dt><dd>{t(report.numbering_authority === 'erp' ? 'erp.external' : 'erp.internal')}</dd></>}
      <dt>{t('files.next')}</dt><dd>{report.series ?? '—'} · {report.next_number ?? '—'}</dd>
      <dt>{t('files.documents')}</dt>{report.documents.map(doc => <dd key={doc.index}>
        {doc.number ?? '—'} · {doc.date ?? '—'} · {doc.document_total ?? '—'} {doc.currency}
      </dd>)}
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
  const { api, check } = useBilling(company);
  const [file, setFile] = useState<File>();
  const [series, setSeries] = useState('');
  const [verified, setVerified] = useState(false);
  const [busy, setBusy] = useState(false);
  const [report, setReport] = useState<Preview>();
  const [error, setError] = useState<unknown>();
  const request = useRef<AbortController | null>(null);
  useEffect(() => () => request.current?.abort(), []);
  function clear() { setError(undefined); setReport(undefined); }
  async function submit() {
    if (!file || request.current) return;
    const { signal } = request.current = new AbortController();
    setBusy(true);
    clear();
    try {
      const xml_base64 = await base64File(file, signal);
      const result = check(await unwrap(api.POST('/v1/invoice_submissions/preview', { signal, body: {
        xml_base64, ...(series && { series }), filing_status: verified ? 'not_submitted' : 'unverified',
        ...(report && { expected: { source_sha256: report.source_sha256, review_sha256: report.review_sha256 } }),
      } })));
      if (result.company !== company) throw new Error('wrong_company');
      if (!signal.aborted) setReport(result);
    } catch (issue) { if (!signal.aborted) setError(issue); }
    finally { request.current = null; if (!signal.aborted) setBusy(false); }
  }
  const invalid = !!file && (!file.size || file.size > MAX_SOURCE_BYTES);
  return <section className="access-page min-w-0 border p-4" aria-labelledby="compare-heading">
    <h2 id="compare-heading">{t('files.heading')}</h2>
    <p>{t('files.lead')}</p>
    <form className="grid min-w-0 gap-3" onSubmit={event => { event.preventDefault(); void submit(); }}>
      <TextField type="file" className="min-w-0" label={t('files.sourceLabel')} required accept=".xml,application/xml,text/xml"
        disabled={busy} onChange={event => { clear(); setVerified(false); setFile(event.target.files?.[0]); }}
        {...(invalid && { error: t('files.limit') })} />
      <TextField label={t('files.series')} value={series} pattern="[A-Z0-9][A-Z0-9_\x2D]{0,9}" maxLength={10} disabled={busy}
        onChange={event => { clear(); setSeries(event.target.value.toUpperCase()); }} />
      <CheckField checked={verified} disabled={busy} onChange={event => { clear(); setVerified(event.target.checked); }}>{t('files.check')}</CheckField>
      <Button className="justify-self-start" disabled={busy || invalid || !file} type="submit">
        {t(busy ? 'files.wait' : report ? 'files.repeat' : 'files.submit')}
      </Button>
    </form>
    {error !== undefined && <Problem error={error} />}
    {report && <Comparison report={report} />}
  </section>;
}
