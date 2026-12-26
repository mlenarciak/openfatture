import { byteDigest } from '@/lib/checksum';
import { useArchiveOperator } from './archive-operator';
import { HistoricalPanel } from './historical-credit-panel';
import { positive } from './historical-credit-model';
import { PreservationPanel } from './preservation-panel';
import { useEffect, useRef, useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { unwrap } from '@/api/v1-client';
import type { components } from '@/api/v1-schema';
import { LocalizedError, useI18n } from '@/i18n';
import { Button } from '@/components/ui/button';
import { CheckField, SelectField, TextField } from '@/components/form-fields';
import { saveBlob } from '@/lib/download';
import { Loading, Problem, Time } from '../access/shared';
import { useRights } from '../access/rights';
import { useBilling } from './billing';
import { Pager, usePages } from './pagination';
import { base64File, MAX_SOURCE_BYTES } from './read-file';

type Row = components['schemas']['InvoiceImport'];
type Phase = 'import' | 'export' | 'file';
function useTask() {
  const request = useRef<AbortController | null>(null);
  const [busy, setBusy] = useState<Phase>();
  const [error, setError] = useState<unknown>();
  useEffect(() => () => request.current?.abort(), []);
  async function run(phase: Phase, job: (signal: AbortSignal) => Promise<void>) {
    if (request.current) return;
    const { signal } = request.current = new AbortController();
    setBusy(phase);
    setError(undefined);
    try { await job(signal); }
    catch (issue) { if (!signal.aborted) setError(issue); }
    finally { request.current = null; if (!signal.aborted) setBusy(undefined); }
  }
  return { busy, run, error };
}

function Upload({ company, refresh }: { company: string; refresh: () => void }) {
  const { t, locale } = useI18n();
  const operator = useArchiveOperator(company);
  const [outcome, setOutcome] = useState<'' | 'delivered' | 'not_delivered'>('');
  const [number, setNumber] = useState('');
  const [date, setDate] = useState('');
  const [amount, setAmount] = useState('');
  const total = positive(amount, locale);
  const { api, keys, mode, check, session } = useBilling(company);
  const task = useTask();
  const [direction, setDirection] = useState<Row['direction']>('outbound');
  const [file, setFile] = useState<File>();
  const [proof, setProof] = useState<File>();
  const [reference, setReference] = useState('');
  const [sdi, setSdi] = useState('');
  const [confirm, setConfirm] = useState(false);
  const profile = useQuery({ queryKey: keys.profile(company), enabled: !session,
    queryFn: async () => check(await unwrap(api.GET('/v1/company/profile', { params: { query: { mode } } }))) });
  const vat = (session?.opened.fiscal ?? profile.data)?.profile.identity.vat_number;
  const invalid = !!file && (!file.size || proof?.size === 0 || file.size + (proof?.size ?? 0) > MAX_SOURCE_BYTES);
  const ready = !outcome || (proof && sdi && date && number.trim() && total && direction === 'outbound');
  async function upload(signal: AbortSignal) {
    if (!file || !vat || !confirm || invalid || !ready) return;
    if (outcome && (await operator(signal)).vat !== vat) throw new LocalizedError('direct.changed');
    const content_base64 = await base64File(file, signal);
    const evidence = proof && await base64File(proof, signal);
    const sha256 = outcome ? await byteDigest(await file.arrayBuffer()) : undefined;
    const result = check(await unwrap(api.POST('/v1/invoice_imports', { signal, body: {
      direction, reference, source: 'aruba', company_vat_number: vat, file_name: file.name, content_base64,
      ...(sdi && { sdi_id: sdi }),
      ...(outcome && total && sha256 && {
        sha256, attempts: [{ reference: '1', status: outcome, file_sha256: sha256, sdi_id: sdi }],
        expected: [{ body_index: 1, date, number: number.trim(), document_total: total }],
      }),
      ...(proof && evidence && { evidence: [{ kind: direction === 'outbound' ? 'notice' : 'metadata',
        file_name: proof.name, content_base64: evidence, ...(outcome && { attempt: '1' }) }] }),
    } })));
    if (result.company !== company) throw new LocalizedError('direct.changed');
    if (!signal.aborted) refresh();
  }
  return <form className="grid min-w-0 gap-3 border p-3" onSubmit={event => { event.preventDefault(); void task.run('import', upload); }}>
    <p>{t('archive.info')}</p>
    {profile.error && <Problem error={profile.error} />}
    <fieldset className="grid min-w-0 gap-3" disabled={!!task.busy} onChange={event => {
      if (!(event.target instanceof HTMLInputElement && event.target.type === 'checkbox')) setConfirm(false);
    }}>
      <SelectField value={direction} label={t('archive.direction')} onChange={event => { setDirection(event.target.value as Row['direction']); setProof(undefined); setOutcome(''); }}>
        <option value="outbound">{t('archive.outbound')}</option>
        <option value="inbound">{t('archive.inbound')}</option>
      </SelectField>
      <TextField required label={t('archive.reference')} value={reference} maxLength={128}
        pattern="[A-Za-z0-9][A-Za-z0-9_:.+\/=\x2D]{0,127}" onChange={event => setReference(event.target.value)} />
      {direction === 'outbound' && <SelectField label={t('historical.register')} value={outcome}
        onChange={event => setOutcome(event.target.value as typeof outcome)}>
        <option value="">{t('historical.filesOnly')}</option>
        <option value="delivered">{t('historical.delivery')}</option>
        <option value="not_delivered">{t('historical.missed')}</option>
      </SelectField>}
      {outcome && <>
        <p>{t('historical.registerHelp')}</p>
        <TextField label={t('historical.number')} required maxLength={20} value={number} onChange={e => setNumber(e.target.value)} />
        <TextField label={t('historical.saleDate')} type="date" required value={date} onChange={e => setDate(e.target.value)} />
        <TextField label={t('historical.gross')} required inputMode="decimal" value={amount} onChange={e => setAmount(e.target.value)}
          error={amount && !total ? t('historical.amountError') : undefined} />
      </>}
      <TextField required={!!outcome} label={t(outcome ? 'historical.sdi' : 'archive.sdi')} value={sdi} inputMode="numeric" pattern="[1-9][0-9]{0,19}" onChange={event => setSdi(event.target.value)} />
      <TextField required type="file" accept=".xml" label={t('files.sourceLabel')} onChange={event => setFile(event.target.files?.[0])}
        {...(invalid && { error: t('files.limit') })} />
      <TextField key={direction} required={!!outcome} type="file" accept=".xml,.p7m" label={t(outcome ? 'historical.receipt' : direction === 'outbound' ? 'archive.notice' : 'archive.metadata')}
        onChange={event => setProof(event.target.files?.[0])} />
      <CheckField checked={confirm} onChange={event => setConfirm(event.target.checked)}>{t('archive.confirm', { vat: vat ?? '—' })}</CheckField>
      <Button className="justify-self-start" type="submit" disabled={!confirm || !file || !vat || invalid || !ready}>{t(task.busy ? 'archive.wait' : 'archive.record')}</Button>
    </fieldset>
    {task.error !== undefined && <Problem error={task.error} />}
  </form>;
}

export default function History({ company }: { company: string }) {
  const { t } = useI18n();
  const { api, mode, check } = useBilling(company);
  const task = useTask();
  const { manages } = useRights();
  const cache = useQueryClient();
  const pages = usePages(company + mode);
  const [open, setOpen] = useState(false);
  const [saved, setSaved] = useState(false);
  const [missing, setMissing] = useState<number>();
  const key = ['v1', company, mode, 'import-history'];
  const list = useQuery({
    queryKey: [...key, pages.cursor], gcTime: 0,
    queryFn: async ({ signal }) => {
      const result = await unwrap(api.GET('/v1/invoice_imports', { signal, params: { query: { ...(pages.cursor && { before: Number(pages.cursor) }) } } }));
      if (result.data.some(row => check(row).company !== company)) throw new LocalizedError('direct.changed');
      return result;
    },
  });
  async function download(row: Row, file: Row['files'][number], signal: AbortSignal) {
    const { id } = row;
    const result = await unwrap(api.GET('/v1/invoice_imports/{id}/files/{index}', { signal, params: { path: { id, index: file.index } } }));
    const bytes = Uint8Array.from(atob(result.content_base64), character => character.charCodeAt(0));
    const hash = Array.from(new Uint8Array(await crypto.subtle.digest('SHA-256', bytes)), n => n.toString(16).padStart(2, '0')).join('');
    if (result.id !== id || file.index !== result.file.index || file.bytes !== bytes.length || hash !== file.sha256) throw new LocalizedError('archive.mismatch');
    if (!signal.aborted) saveBlob(new Blob([bytes], { type: 'application/octet-stream' }), id + '-' + file.index + '.bin');
  }
  async function exportManifest(signal: AbortSignal) {
    setMissing(undefined);
    const snapshot = check(await unwrap(api.POST('/v1/exports', { signal, body: { kind: 'invoice_imports' } })));
    if (snapshot.company !== company) throw new LocalizedError('direct.changed');
    if (snapshot.entries > 1000) throw new LocalizedError('archive.large');
    const parts = [JSON.stringify(snapshot) + '\n'];
    let after = 0, size = 0, unavailable = 0, previous = '0'.repeat(64);
    while (after < snapshot.entries) {
      const page = await unwrap(api.GET('/v1/exports/{id}', { signal, params: { path: { id: snapshot.id }, query: { after, limit: 10 } } }));
      if (page.snapshot.id !== snapshot.id || page.snapshot.root_sha256 !== snapshot.root_sha256 || !page.data.length) throw new LocalizedError('archive.mismatch');
      for (const row of page.data) {
        if (check(row).company !== company || row.sequence !== ++after || row.previous_sha256 !== previous) throw new LocalizedError('archive.mismatch');
        previous = row.record_sha256;
      }
      unavailable += page.unavailable.length;
      const line = JSON.stringify(page) + '\n';
      size += line.length;
      if (size > 8_000_000) throw new LocalizedError('archive.large');
      parts.push(line);
    }
    if (previous !== snapshot.root_sha256 || after !== snapshot.entries) throw new LocalizedError('archive.mismatch');
    if (signal.aborted) return;
    saveBlob(new Blob(parts, { type: 'application/x-ndjson' }), snapshot.id + '.ndjson');
    setMissing(unavailable);
  }
  return <section className="access-page min-w-0 border p-4 [overflow-wrap:anywhere]" aria-labelledby="archive-heading" ref={pages.top} tabIndex={-1}>
    <h2 id="archive-heading">{t('archive.heading')}</h2>
    <p>{t('archive.lead')}</p>
    <div className="flex flex-wrap gap-2">
      {manages && <Button variant="outline" aria-expanded={open} onClick={() => { setSaved(false); setOpen(!open); }}>{t('archive.add')}</Button>}
      <Button variant="outline" disabled={!!task.busy} onClick={() => void task.run('export', exportManifest)}>{t(task.busy === 'export' ? 'archive.wait' : 'archive.export')}</Button>
      <a className="add-company" href={t('archive.url')} target="_blank" rel="noopener noreferrer">{t('archive.guide')}</a>
    </div>
    {open && manages && <Upload company={company} refresh={() => {
      setOpen(false); setSaved(true); setMissing(undefined); pages.reset(); void cache.invalidateQueries({ queryKey: key });
    }} />}
    {saved && <p role="status">{t('archive.saved')}</p>}
    {missing !== undefined && <p role="status">{t('archive.exported', { count: missing })}</p>}
    {task.error !== undefined && <Problem error={task.error} />}
    {list.isPending ? <Loading /> : list.error ? <Problem error={list.error} /> : <>
      {!list.data.data.length && <p>{t('archive.empty')}</p>}
      <ul className="access-list">{list.data.data.map(row => <li className="access-row" key={row.id}>
        <div className="grid min-w-0 gap-2">
          <strong>{t(`archive.${row.direction}`)} · {row.source} · {row.reference}</strong>
          <div>{t('archive.revision', { number: row.revision })} · <Time value={row.created} /></div>
          <div>{row.direction === 'outbound' ? row.buyer?.name : row.supplier?.name}</div>
          {row.documents.map(doc => <span key={doc.index}>{doc.document_type} · {doc.number} · {doc.date} · {doc.document_total} {doc.currency}</span>)}
          <details>
            <summary>{t('archive.details', { count: row.findings.length })}</summary>
            {row.findings.length > 0 && <p>{t('archive.review')}</p>}
            <p>{row.findings.join(' · ')}</p>
            <code>{row.id}</code>
            {row.files.map(file => <div key={file.index} className="my-2 grid gap-1">
              <span>{file.file_name}</span><code>{file.sha256}</code>
              <Button className="justify-self-start" disabled={!!task.busy} size="sm" variant="outline"
                onClick={() => void task.run('file', signal => download(row, file, signal))}>{t('archive.get', { index: file.index })}</Button>
            </div>)}
          </details>
          {row.direction === 'outbound' && row.documents[0]?.document_type === 'TD01' && row.files[0] &&
            <HistoricalPanel company={company} source={row.id} digest={row.files[0].sha256} />}
          {row.valid && !!row.sdi_id && !row.findings.length && row.documents.length === 1 && row.files[0]?.kind === 'original' &&
            <PreservationPanel company={company} source={row.id} digest={row.files[0]?.sha256} />}
        </div>
      </li>)}</ul>
      <Pager pages={pages} next={list.data.next_before?.toString()} />
    </>}
  </section>;
}
