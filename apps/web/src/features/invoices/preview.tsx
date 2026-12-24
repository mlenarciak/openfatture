/**
 * What the invoice says, as derived by the API (plan §2.1.4 "Invoice editor", §3.3, API-02): the lines, the lines and
 * blocks OpenFatture adds (the stamp-duty recharge, the INPS surcharge) greyed with their reason, the totals with the
 * stamp duty, the wording the regime requires, and the advisories. The editor shows it live (`POST /v1/invoices/preview`),
 * the invoice page as stored. "Controlla il file" renders and validates the FatturaPA file (`POST /v1/invoices/validate`).
 */
import { deliveryRefs } from './delivery-links';
import type { Schedule } from './recurrence-model';
import type { Quote } from './quote-model';
import { Fragment, useEffect, useRef, useState } from 'react';
import { useMutation, useQuery } from '@tanstack/react-query';
import { CheckCircle2, CircleDashed, FileCode2, LoaderCircle, XCircle } from 'lucide-react';
import { useBilling } from './billing';
import { unwrap, V1ProblemError, type Problem } from '@/api/v1-client';
import { errorMessage, useI18n, type MessageKey } from '@/i18n';
import { Button } from '@/components/ui/button';
import { Why } from '@/components/form-fields';
import { docLabel, regimeLabel } from './vat-model';
import { formatAmount, euro } from './money';
import { METHODS, type Invoice, type Preview, type Validation } from './model';

type Document = Preview | Invoice | Quote['offer'] | Schedule['template'];
/** The VAT natures of a forfettario's invoices (Italy, EU), named in words. */
const NATURES: Record<string, 'n21' | 'n22'> = { 'N2.1': 'n21', 'N2.2': 'n22' };
const natureKey = (nature: string, regime: string) => (nature === 'N2.2' && regime === 'RF19' ? 'invoices.document.nature.n22rf19' : `invoices.document.nature.${NATURES[nature]!}` as const);
const zero = (value: string) => /^-?0+(\.0+)?$/.test(value);
const partyName = (party: Document['customer_details']) => ('name' in party ? party.name : `${party.first_name} ${party.last_name}`);

/** The reasons the derivation gave for a value (its `defaults_applied` at `pointer`), in the page's language. */
function Reasons({ document, pointers, context }: { document: Document; pointers: string[]; context: string }) {
  const { t } = useI18n();
  if (!('defaults_applied' in document)) return null;
  const reasons = document.defaults_applied.filter(entry => pointers.some(pointer => entry.pointer === pointer || entry.pointer.startsWith(`${pointer}/`)));
  if (!reasons.length) return null;
  return <Why summary={t('invoices.document.why')} context={context}><ul>{reasons.map((entry, index) => <li key={index}>{entry.explanation}</li>)}</ul></Why>;
}

export function DocumentView({ document, quote }: { document: Document; quote?: boolean }) {
  const { t, locale, date } = useI18n();
  const forfettario = document.tax_regime === 'RF19';
  const { totals, stamp_duty: stamp, payment } = document;
  const method = METHODS.find(code => code === payment?.method);
  const rate = (value: string) => formatAmount(value, locale, 'quantity');
  const total = (key: MessageKey, value: string, strong = false) => <><dt>{t(key)}</dt><dd className="money">{strong ? <strong>{euro(value, locale)}</strong> : euro(value, locale)}</dd></>;
  return <div className="invoice-document">
    <dl className="document-head">
      {!quote && (!forfettario || document.document_type !== 'TD01') && <>
        <dt>{t('invoices.document.type')}</dt><dd>{t(docLabel(document.document_type))}</dd>
        <dt>{t('invoices.document.regime')}</dt><dd>{t(regimeLabel(document.tax_regime))}</dd>
        {document.series && <><dt>{t('srl.series.current')}</dt><dd>{document.series}</dd></>}
      </>}
      {document.related_document && <><dt>{t('srl.doc.original')}</dt><dd>{document.related_document.number} · {date(document.related_document.date, 'numeric')}</dd></>}
      <dt>{t('invoices.document.customer')}</dt><dd>{partyName(document.customer_details)}</dd>
      <dt>{t(quote ? 'quote.date' : 'invoices.document.date')}</dt><dd>{!quote && document.date_source === 'today' ? t('invoices.document.dateToday', { date: date(document.date, 'long') }) : date(document.date, 'long')}</dd>
      {document.document_type === 'TD24' && deliveryRefs(document.references?.delivery_notes).map((ddt, index) =>
        <Fragment key={index}><dt>{t('assignments.reference')}</dt>
          <dd className="delivery-reference">{ddt.number} · {date(ddt.date, 'numeric')} · {t('assignments.lines', { list: ddt.lines.join(', ') })}</dd>
        </Fragment>)}
    </dl>
    <h3>{t('invoices.document.lines')}</h3>
    <ul className="document-lines">
      {document.lines.map((line, index) => <li key={index} data-derived={line.derived || undefined}>
        <span className="line-description"><span lang={line.derived ? 'it' : undefined}>{line.description}</span> {line.derived && <em className="derived-tag">{t('invoices.document.automatic')}</em>}</span>
        <span className="line-figures">{t('invoices.document.figures', { quantity: rate(line.quantity ?? '1'), price: euro(line.unit_price.replace(/(\.\d\d)0+$/, '$1'), locale) })}</span>
        <strong className="money">{euro(line.amount, locale)}</strong>
        {!forfettario && <span className="line-description field-hint">{[t('srl.vat.line', { rate: rate(line.vat.rate) }), line.vat.nature, line.vat.legal_reference].filter(Boolean).join(' · ')}</span>}
        {line.derived && <Reasons document={document} pointers={[`/lines/${index}`, '/stamp_duty']} context={line.description} />}
      </li>)}
      {document.social_security.map((block, index) => <li key={`cassa-${index}`} data-derived>
        <span className="line-description">{t(block.type === 'TC22' ? 'invoices.document.inps' : 'invoices.document.cassa', { rate: rate(block.rate) })} <em className="derived-tag">{t('invoices.document.automatic')}</em></span>
        <span className="line-figures">{t('invoices.document.base', { base: euro(block.base, locale) })}</span>
        <strong className="money">{euro(block.amount, locale)}</strong>
        <Reasons document={document} pointers={[`/social_security/${index}`]} context={t(block.type === 'TC22' ? 'invoices.document.inps' : 'invoices.document.cassa', { rate: rate(block.rate) })} />
      </li>)}
    </ul>
    {!forfettario && <><h3>{t('srl.vat.summary')}</h3>
      <dl className="document-vat">{document.vat_summary.map((row, index) => <Fragment key={index}>
        <dt>{[t('srl.vat.line', { rate: rate(row.rate) }), row.nature, row.legal_reference].filter(Boolean).join(' · ')}
          <p className="field-hint">{t('srl.vat.base')} · {euro(row.taxable_amount, locale)}</p></dt>
        <dd className="money">{euro(row.vat_amount, locale)}</dd>
      </Fragment>)}</dl>
    </>}
    <dl className="document-totals">
      {total('invoices.totals.lines', totals.lines)}
      {!zero(totals.social_security) && total('invoices.totals.socialSecurity', totals.social_security)}
      {!zero(totals.stamp_duty_recharge) && total('invoices.totals.stampRecharge', totals.stamp_duty_recharge)}
      {forfettario ? <><dt>{t('invoices.totals.vat')}</dt><dd>{t('invoices.totals.noVat')}</dd></> : total('invoices.totals.vat', totals.vat)}
      {total('invoices.totals.document', totals.document_total)}
      {!zero(totals.withholding) && total('invoices.totals.withholding', `-${totals.withholding}`)}
      {total(quote ? 'quote.net' : 'invoices.totals.payable', totals.amount_payable, true)}
    </dl>
    {payment && <dl className="document-head payment-details">
      {payment.method && <><dt>{t('invoices.tools.method')}</dt><dd>{method ? t(`invoices.editor.payment.methods.${method}`) : payment.method}</dd></>}
      {!quote && payment.iban && <><dt>{t('onboarding.f.invoicing.iban.label')}</dt><dd>{payment.iban}</dd></>}
      {payment.due_date && <><dt>{t('invoices.editor.payment.due')}</dt><dd>{date(payment.due_date, 'long')}</dd></>}
    </dl>}
    {document.sdi_blocked && <p className="form-failure">{t('invoices.document.sdiBlocked')}</p>}
    {stamp.applies && <div className="document-note"><p>{t(!stamp.virtual ? 'invoices.document.stampPaper' : stamp.charged_to_customer ? 'invoices.document.stampCharged' : 'invoices.document.stampAbsorbed', { amount: euro(stamp.amount, locale) })}</p><Reasons document={document} pointers={['/stamp_duty']} context={t('invoices.totals.stamp')} /></div>}
    {document.notes.length > 0 && <><h3>{t('invoices.document.notes')}</h3><ul className="document-notes">{document.notes.map((note, index) => <li key={index} data-derived={note.derived || undefined}><span lang={note.derived ? 'it' : undefined}>{note.text}</span> {note.derived && <em className="derived-tag">{t('invoices.document.automatic')}</em>}</li>)}</ul></>}
    {'warnings' in document && document.warnings.length > 0 && <div className="document-warnings"><h3>{t('invoices.document.warnings')}</h3><ul>{document.warnings.map((warning, index) => <li key={index}>{warning.message}</li>)}</ul></div>}
    {!quote && <Why summary={t('invoices.document.technical')}>
      <dl className="technical">
        <dt>{t('invoices.document.regime')}</dt><dd>{t(regimeLabel(document.tax_regime))}</dd>
        <dt>{t('invoices.document.type')}</dt><dd>{document.document_type === 'TD01' ? t('invoices.document.td01') : document.document_type}</dd>
        {document.vat_summary.map((row, index) => <Fragment key={index}><dt>{t('invoices.document.vatSummary', { rate: rate(row.rate) })}</dt><dd>{[row.nature && (NATURES[row.nature] ? t(natureKey(row.nature, document.tax_regime)) : row.nature), row.legal_reference].filter(Boolean).join(' · ') || euro(row.vat_amount, locale)}</dd></Fragment>)}
        <dt>{t('invoices.document.channel')}</dt><dd>{document.delivery.pec ?? document.delivery.recipient_code}</dd>
        <dt>{t('invoices.document.rules')}</dt><dd>{document.rules_version}</dd>
      </dl>
    </Why>}
  </div>;
}

/** The form's body, `delay` ms after it last changed: the preview follows typing without a request per key. */
function useSettled<T>(value: T, delay = 400): T {
  const [settled, setSettled] = useState(value);
  const key = JSON.stringify(value);
  useEffect(() => { const timer = setTimeout(() => setSettled(value), delay); return () => clearTimeout(timer); }, [key]);
  return settled;
}

/** The live preview of the form, with the editor's checks (customer, totals, numbering, SdI format). */
export function LivePreview({ company, body, ready, validation, onPreview, quote }: { quote?: boolean; company: string; body: unknown; ready: boolean; validation?: Validation; onPreview: (preview?: Preview, problem?: Problem) => void }) {
  const { api, keys, check: checkMode } = useBilling(company);
  const i18n = useI18n();
  const { t, locale } = i18n;
  const input = JSON.stringify(body);
  const settled = useSettled(input);
  // The form may just have become valid. Never send its previous (possibly incomplete) value.
  const current = ready && settled === input;
  const preview = useQuery({
    queryKey: [...keys.preview(company, settled), locale], enabled: current, retry: false,
    queryFn: async () => checkMode(await unwrap(api.POST('/v1/invoices/preview', { body: JSON.parse(settled) }))),
  });
  const loading = ready && (!current || preview.isFetching);
  const shown = current && !loading && !preview.error ? preview.data : undefined;
  const problem = current && !loading && preview.error instanceof V1ProblemError ? preview.error.problem : undefined;
  useEffect(() => { onPreview(shown, problem); }, [shown, problem, onPreview]);
  // Said once per change of the amount due (or of its failure), not at every pause in typing.
  const said = useRef('');
  const settledText = loading || !ready ? undefined : shown ? t(quote ? 'quote.announce' : 'invoices.preview.announce', { total: euro(shown.totals.amount_payable, locale) }) : preview.error ? t('invoices.preview.failed') : undefined;
  if (settledText !== undefined && settledText !== said.current) said.current = settledText;
  const check = (ok: boolean | undefined, label: MessageKey, text: string) => <li data-ok={ok === undefined ? undefined : ok}>{ok === undefined ? <CircleDashed size={16} aria-hidden="true" /> : ok ? <CheckCircle2 size={16} aria-hidden="true" /> : <XCircle size={16} aria-hidden="true" />}<span><strong>{t(label)}</strong> {text}</span></li>;
  return <div className="live-preview" aria-busy={loading || undefined}>
    <ul className="checks" aria-label={t('invoices.checks.title')}>
      {check(ready ? true : false, 'invoices.checks.data', t(ready ? 'invoices.checks.dataOk' : 'invoices.checks.dataMissing'))}
      {check(shown ? true : current && preview.error ? false : undefined, 'invoices.checks.totals', t(shown ? 'invoices.checks.totalsOk' : current && preview.error ? 'invoices.checks.totalsError' : 'invoices.checks.pending'))}
      {!quote && check(undefined, 'invoices.checks.numbering', t('invoices.checks.numberingAtFinalize'))}
      {!quote && check(validation ? validation.valid : undefined, 'invoices.checks.format', validation ? validation.valid ? t('invoices.checks.formatOk', { version: validation.xsd_version ?? '' }) : t('invoices.checks.formatErrors', { count: validation.errors.length }) : t('invoices.checks.formatPending'))}
    </ul>
    {!ready ? <p className="field-hint">{t('invoices.preview.incomplete')}</p>
      : current && preview.error ? <div className="form-failure"><p>{t(preview.error instanceof V1ProblemError && preview.error.status === 422 ? (quote ? 'quote.failed' : 'invoices.preview.failed') : 'invoices.preview.unavailable')}</p><ul>{((preview.error instanceof V1ProblemError ? preview.error.problem.errors : undefined) ?? [{ detail: errorMessage(preview.error, i18n) }]).map((item, index) => <li key={index}>{item.detail}</li>)}</ul>
        <Button type="button" variant="outline" size="sm" onClick={() => void preview.refetch()} disabled={loading}>{t('common.retry')}</Button></div>
        : shown ? <DocumentView document={shown} quote={quote} /> : <p className="signed-in-status"><LoaderCircle className="spin" aria-hidden="true" /> {t('invoices.preview.loading')}</p>}
    {/* One polite announcement once the preview settles: the amount due, or that it cannot be computed. */}
    <p role="status" className="sr-only">{said.current}</p>
  </div>;
}

/**
 * The FatturaPA file of the stored draft, rendered and checked as finalize would (with a placeholder number). In test
 * mode the API returns the test file, whose first Causale marks it as a test.
 */
export function FileCheck({ company, body, onChecked }: { company: string; body: unknown; onChecked: (validation: Validation) => void }) {
  const i18n = useI18n();
  const { t } = i18n;
  const { api, live, check } = useBilling(company);
  const validate = useMutation({ mutationFn: async () => check(await unwrap(api.POST('/v1/invoices/validate', { body: body as never }))) });
  const result = validate.data;
  return <section className="file-check" aria-labelledby="file-check-title">
    <h3 id="file-check-title"><FileCode2 size={16} aria-hidden="true" /> {t('invoices.file.title')}</h3>
    <p className="field-hint">{t('invoices.file.lead')}</p>
    <Button type="button" variant="outline" onClick={() => validate.mutate(undefined, { onSuccess: onChecked })} disabled={validate.isPending}>{validate.isPending && <LoaderCircle className="spin" data-icon="inline-start" aria-hidden="true" />}{t(validate.isPending ? 'invoices.file.checking' : result ? 'invoices.file.again' : 'invoices.file.check')}</Button>
    <div role="status">
      {validate.isPending && <p className="field-hint">{t('invoices.file.wait')}</p>}
      {validate.error && <p className="form-failure">{errorMessage(validate.error, i18n)}</p>}
      {result && (result.valid ? <p className="file-ok"><CheckCircle2 size={16} aria-hidden="true" /> {t('invoices.file.valid', { version: result.xsd_version ?? '', rules: result.rule_set ?? '' })}</p>
        : <div className="form-failure"><p>{t('invoices.file.invalid', { count: result.errors.length })}</p><ul>{result.errors.map((error, index) => <li key={index}>{error.sdi_code ? `${error.sdi_code}: ` : ''}{error.detail}</li>)}</ul></div>)}
    </div>
    {!live && result?.xml && <details className="xml-preview"><summary>{t('invoices.file.show')}</summary><p className="field-hint">{t('invoices.file.testFile')}</p><pre tabIndex={0} role="region" aria-label={t('invoices.file.title')}><code>{result.xml}</code></pre></details>}
  </section>;
}
