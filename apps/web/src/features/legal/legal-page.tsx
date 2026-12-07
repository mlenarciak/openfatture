// A legal page (PR-24): the text of legal/<document>.<locale>.md in the page's language, its version and date, a
// banner while a lawyer has not reviewed it, and the controller's identity (or a visible marker while it is missing).
// It imports only what the public entry already loads, so its chunk splits nothing out of the workspace.
import { useEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { FileWarning } from 'lucide-react';
import { useI18n, type MessageKey } from '@/i18n';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';
import { Button } from '@/components/ui/button';
import { controllerValue, LEGAL_DOCUMENTS, LEGAL_PATHS, legalInfo, legalTextUrl, type LegalDocument } from './documents';
import { MarkdownBlocks, parseMarkdown, plainText } from './markdown';

const FIELD_LABELS: Record<string, MessageKey> = {
  'controller.name': 'legal.fields.name', 'controller.address': 'legal.fields.address', 'controller.vat_number': 'legal.fields.vatNumber',
  'controller.email': 'legal.fields.email', 'controller.dpo': 'legal.fields.dpo',
};

interface Text { url: string; attempt: number; source?: string; failed?: boolean; gone?: boolean }

/**
 * The text at `url`: undefined source while it loads; fetched again when the language changes or `attempt` grows.
 * `gone`: the version is no longer served (a deploy published a newer one), so only a reload can show a text.
 */
function useText(url: string, attempt: number): Text {
  const [text, setText] = useState<Text>({ url, attempt });
  useEffect(() => {
    let current = true;
    fetch(url, { cache: 'no-cache' })
      .then(response => { if (!response.ok) throw response.status; return response.text(); })
      .then(source => { if (current) setText({ url, attempt, source }); }, (status: unknown) => { if (current) setText({ url, attempt, failed: true, gone: status === 403 || status === 404 }); });
    return () => { current = false; };
  }, [url, attempt]);
  return text.url === url && text.attempt === attempt ? text : { url, attempt };
}

export function LegalDocumentPage({ document }: { document: LegalDocument }) {
  const { t, locale, date } = useI18n();
  const info = legalInfo(document);
  const [attempt, setAttempt] = useState(0);
  const title = useRef<HTMLHeadingElement>(null);
  const text = useText(legalTextUrl(document, locale), attempt);
  const blocks = useMemo(() => text.source === undefined ? [] : parseMarkdown(text.source), [text.source]);
  const [first, ...body] = blocks;
  const heading = first?.kind === 'heading' ? plainText(first.text) : t(`legal.documents.${document}`);
  useEffect(() => { window.document.title = `${heading} · OpenFatture`; }, [heading]);

  const placeholder = (name: string): ReactNode => {
    const field = name.replace(/^controller\./, '');
    const value = name.startsWith('controller.') ? controllerValue(field, locale) : undefined;
    if (value === undefined) return <mark className="legal-placeholder">{t('legal.missing', { field: FIELD_LABELS[name] ? t(FIELD_LABELS[name]) : name })}</mark>;
    return field === 'email' && /^[^\s@]+@[^\s@]+$/.test(value) ? <a href={`mailto:${value}`}>{value}</a> : value;
  };

  return <main id="public-content" className="legal-page">
    <article className="legal-document" aria-busy={text.source === undefined && !text.failed}>
      <h1 ref={title} tabIndex={-1}>{heading}</h1>
      <p className="legal-version">{t('legal.version', { date: date(info.version, 'long') })}</p>
      {!info.reviewed && <Alert className="legal-draft" role="note"><FileWarning /><AlertTitle>{t('legal.draft.title')}</AlertTitle><AlertDescription>{t('legal.draft.detail')}</AlertDescription></Alert>}
      {text.failed ? <><Alert variant="destructive" className="legal-unavailable"><AlertTitle>{t('legal.unavailable')}</AlertTitle></Alert><Button variant="outline" onClick={() => { if (text.gone) { window.location.reload(); return; } setAttempt(attempt + 1); title.current?.focus(); }}>{t('common.retry')}</Button></>
        : text.source === undefined ? <p role="status">{t('legal.loading')}</p>
        : <MarkdownBlocks blocks={body} placeholder={placeholder} tableLabel={section => t('legal.table', { section: section || heading })} />}
    </article>
    <nav className="legal-nav" aria-label={t('legal.nav')}>
      <ul>{LEGAL_DOCUMENTS.map(other => <li key={other}><a href={LEGAL_PATHS[other]} aria-current={other === document ? 'page' : undefined}>{t(`legal.documents.${other}`)}</a></li>)}</ul>
    </nav>
  </main>;
}
