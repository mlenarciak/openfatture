import type { APIRoute } from 'astro';
import { getCollection } from 'astro:content';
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
    return [`## ${heading[locale]}`, '', ...pages, ...codes].join('\n');
  });
  const body = [
    '# OpenFatture',
    '',
    '> Open-source, API-first Italian e-invoicing (FatturaPA and SdI). Documentation in Italian (/docs/it/) and English (/docs/en/).',
    '',
    ...sections.flatMap(section => [section, '']),
  ].join('\n');
  return new Response(body, { headers: { 'Content-Type': 'text/plain; charset=utf-8' } });
};
