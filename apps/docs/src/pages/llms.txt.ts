import type { APIRoute } from 'astro';
import { getCollection } from 'astro:content';
import { problems } from '../problems';
import { rejections, rejectionHref } from '../sdi-rejections';
import { operations, operationHref } from '../api-contract';
import { LOCALES, codeListHref, codeListPages } from '../code-lists';

const SITE = 'https://openfatture.com';
const heading = { it: 'Documentazione in italiano', en: 'Documentation in English' } as const;

/** `/docs/llms.txt` (llmstxt.org): every page of both locales, with its description. */
export const GET: APIRoute = async () => {
  const entries = await getCollection('docs');
  const sections = LOCALES.map(locale => {
    const pages = entries
      .filter(entry => entry.id === locale || entry.id.startsWith(`${locale}/`))
      .sort((a, b) => a.id.localeCompare(b.id))
      .map(entry => `- [${entry.data.title}](${SITE}/docs/${entry.id === locale ? locale : entry.id}/)${entry.data.description ? `: ${entry.data.description}` : ''}`);
    const codes = codeListPages.map(({ slug, list }) => `- [${list.title[locale]}](${SITE}${codeListHref(locale, slug)}): ${list.fatturapa_element}`);
    const api = operations.map(op => `- [${op.method} ${op.path}](${SITE}${operationHref(locale, op)}) · ${op.title[locale]}`);
    const errors = rejections.map(entry => `- [${entry.code}](${SITE}${rejectionHref(locale, entry.code)}) · ${entry.summary[locale]}`);
    return [`## ${heading[locale]}`, '', ...pages, ...codes, '', '### API', '', ...api, '',
      locale === 'it' ? '### Scarti SdI' : '### SdI rejections', '', ...errors].join('\n');
  });
  const body = [
    '# OpenFatture',
    '',
    '> Open-source, API-first Italian e-invoicing (FatturaPA and SdI). Documentation in Italian (/docs/it/) and English (/docs/en/).',
    '',
    `- [OpenAPI](${SITE}/docs/openapi.v1.yaml)`,
    `- [API changes and contract digests (JSON)](${SITE}/docs/api-changelog.json)`,
    `- [Invoice support by document, regime, role and mode (JSON)](${SITE}/docs/invoice-support.json)`,
    `- [Recover reordered and late events offline (Node.js)](${SITE}/docs/examples/event-recovery.mjs)`,
    `- [Offline bank consent expiry exercise (Node.js)](${SITE}/docs/examples/bank-consent.mts)`,
    `- [Synthetic statement source and consent steps (JSON)](${SITE}/docs/examples/bank-consent.json)`,
    `- [Statement parser (TypeScript)](${SITE}/docs/examples/statement-file.mts)`,
    `- [Example public events and invoice reads (JSON)](${SITE}/docs/examples/event-recovery.json)`,
    `- [Synthetic incoming errors and export problems (JSON)](${SITE}/docs/examples/sandbox-failures.json)`,
    `- [Operation testability and side effects (JSON)](${SITE}/docs/api-testing.json)`,
    `- [First sandbox sale (TypeScript)](${SITE}/docs/examples/first-sale.mts)`,
    `- [First sandbox sale (PHP)](${SITE}/docs/examples/first-sale.php.txt)`,
    `- [First sandbox sale (curl)](${SITE}/docs/examples/first-sale.sh)`,
    `- [Verify preservation evidence](${SITE}/docs/examples/preservation.mjs)`,
    `- [Prepare an external preservation handoff locally](${SITE}/docs/examples/preservation-handoff.mjs)`,
    `- [Verify a period export offline](${SITE}/docs/examples/period-close.mjs)`,
    `- [Import and verify historical evidence](${SITE}/docs/examples/history.mjs)`,
    `- [Node.js](${SITE}/docs/examples/forfettario.mjs)`,
    `- [Scoped keys and invoice workflow (Node.js)](${SITE}/docs/examples/team-keys.mjs)`,
    `- [JavaScript](${SITE}/docs/examples/http.mjs)`,
    `- [Bash](${SITE}/docs/examples/forfettario.sh)`, '',
    ...sections.flatMap(section => [section, '']),
    '## Errori API · API problems', '',
    ...problems.map(problem => `- [HTTP ${problem.status} ${problem.code}](${SITE}${problem.path})`), '',
  ].join('\n');
  return new Response(body, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
};
