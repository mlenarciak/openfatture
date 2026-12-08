/**
 * "Vedi come API" (plan §2.1.4, PR-40): the same request as a `curl` command, so a developer can script what the
 * screen did. The key is a placeholder: the session's token is never shown, copied or stored.
 */
import { API_VERSION, getConfig } from '@/config';
import { useI18n } from '@/i18n';
import { Why } from '@/components/form-fields';

/** The public API origin: `config.json`'s, or this page's when the API is on the same origin (local runs). */
const apiOrigin = () => { const base = getConfig().apiV1BaseUrl ?? '/v1'; return (base.startsWith('/') ? `${location.origin}${base}` : base).replace(/\/+$/, '').replace(/\/v1$/, ''); };
const quote = (text: string) => `'${text.replace(/'/g, `'\\''`)}'`;

/** The command, one option per line: the method, the URL, the headers with the key as `$OPENFATTURE_API_KEY`, the body. */
type Request = { method: 'GET' | 'POST' | 'PATCH'; path: string; body?: unknown; company: string; headers?: Record<string, string> };
export function curlOf({ method, path, body, company, headers = {} }: Request): string {
  const lines = [
    `curl -X ${method} ${quote(`${apiOrigin()}${path}`)}`,
    '-H "Authorization: Bearer $OPENFATTURE_API_KEY"',
    ...[`OpenFatture-Version: ${API_VERSION}`, `OpenFatture-Company: ${company}`, ...Object.entries(headers).map(([name, value]) => `${name}: ${value}`)].map(header => `-H ${quote(header)}`),
    ...(body === undefined ? [] : [`-H 'Content-Type: application/json'`, `-d ${quote(JSON.stringify(body, null, 2))}`]),
  ];
  return lines.join(' \\\n  ');
}

export function ApiSnippet(props: Request) {
  const { t } = useI18n();
  return <Why summary={t('invoices.api.summary')}><p>{t('invoices.api.lead')}</p><pre className="api-snippet" tabIndex={0} role="region" aria-label={t('invoices.api.summary')}><code>{curlOf(props)}</code></pre></Why>;
}
