import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { createElement } from 'react';
import { renderToStaticMarkup } from 'react-dom/server';
import { beforeAll, describe, expect, it } from 'vitest';
import legal from '../../../legal/legal.json';
import { useItalian } from './italian';
import { controllerValue, LEGAL_DOCUMENTS, LEGAL_PATHS, legalDocumentAt, legalTextUrl, onerousClausesApproval, signUpConsentMetadata } from '../src/features/legal/documents';
import { MarkdownBlocks, parseMarkdown, safeHref, type Block } from '../src/features/legal/markdown';
import { MarkdownError, strictMarkdown } from '../src/features/legal/markdown-check';

const LEGAL = path.resolve(__dirname, '../../../legal');
const text = (document: string, locale: string) => readFileSync(path.join(LEGAL, `${document}.${locale}.md`), 'utf8');
/** The shape of a text: block kinds, heading levels, list and table sizes; Italian and English must match. */
const shape = (blocks: Block[]) => blocks.map(block => block.kind === 'heading' ? `h${block.level}` : block.kind === 'list' ? `${block.ordered ? 'ol' : 'ul'}${block.items.length}` : block.kind === 'table' ? `table${block.head.length}x${block.rows.length}` : 'p');
const placeholders = (source: string) => [...source.matchAll(/\{\{\s*([^}]*?)\s*\}\}/g)].map(match => match[1]).sort();
const links = (source: string) => [...source.matchAll(/\]\(([^)\s]+)\)/g)].map(match => match[1]!);
/** Links with the docs language made neutral: each text links the docs in its own language. */
const neutral = (hrefs: string[]) => hrefs.map(href => href.replace(/^\/docs\/(?:it|en)\//, '/docs/<locale>/')).sort();
const render = (blocks: Block[]) => renderToStaticMarkup(createElement(MarkdownBlocks, { blocks, placeholder: name => `[${name}]`, tableLabel: section => `table ${section}` }));

beforeAll(useItalian);

describe('the legal texts (legal/*.md)', () => {
  it('are the four documents in Italian and English, nothing else', () => {
    expect(readdirSync(LEGAL).filter(name => name.endsWith('.md') && name !== 'README.md').sort()).toEqual(LEGAL_DOCUMENTS.flatMap(document => [`${document}.en.md`, `${document}.it.md`]).sort());
  });
  it('use only what the reader renders, start with their title, and say the same in both languages', () => {
    for (const document of LEGAL_DOCUMENTS) {
      const [it_, en] = (['it', 'en'] as const).map(locale => strictMarkdown(text(document, locale)));
      expect(it_![0], document).toMatchObject({ kind: 'heading', level: 1 });
      expect(shape(en!), `${document}: same sections, lists and tables in Italian and English`).toEqual(shape(it_!));
      expect(placeholders(text(document, 'en')), document).toEqual(placeholders(text(document, 'it')));
      expect(neutral(links(text(document, 'en'))), document).toEqual(neutral(links(text(document, 'it'))));
    }
  });
  it('carry no review note or draft marker: the page shows the draft banner, the version and the date', () => {
    for (const document of LEGAL_DOCUMENTS) for (const locale of ['it', 'en']) {
      expect(text(document, locale), `${document}.${locale}`).not.toMatch(/\b(?:bozza|draft|revisione legale|legal review|todo|tbd)\b/i);
      // The page shows the version from legal.json: a date or version number in the text would contradict it one day.
      expect(text(document, locale), `${document}.${locale}`).not.toMatch(/\b\d{4}-\d{2}-\d{2}\b|(?<![\w.-])v(?:ersione?|\.)?\s*\d/i);
    }
  });
  it('the cookie notice lists every key the app keeps in the browser, in its storage, and every cookie the API sets, and nothing else of ours', () => {
    const sources = (directory: string) => (readdirSync(directory, { recursive: true }) as string[]).filter(file => /\.tsx?$/.test(file)).map(file => readFileSync(path.join(directory, file), 'utf8')).join('\n');
    const web = sources(path.resolve(__dirname, '../src')), api = sources(path.resolve(__dirname, '../../api/src'));
    // Every openfatture.* string of the web app is a key it keeps, except these, which keep nothing.
    const NOT_KEPT: Record<string, string> = { 'openfatture.session': 'the access-token key of builds before PR-19, only removed at start-up; also the name of the cross-tab Web Lock' };
    const literals = [...web.matchAll(/['"`](openfatture\.(?!com\b)[^'"`\s]+)['"`]/g)].map(match => match[1]!);
    const keys = new Set([...[...web.matchAll(/Storage\??\.(?:get|set)Item\(\s*'([^']+)'/g)].map(match => match[1]!), ...literals].filter(name => !(name in NOT_KEPT)));
    const cookies = new Set([...api.matchAll(/\b__(?:Host|Secure)-[A-Za-z0-9_-]+/g)].map(match => match[0]));
    expect(keys.size, 'the scan finds the keys').toBeGreaterThanOrEqual(7);
    expect(cookies.has('__Host-of_rt'), 'the scan finds the session cookie (PR-19)').toBe(true);
    // Where each key lives: localStorage or sessionStorage, by literal or by constant (demo.ts reaches sessionStorage through a helper).
    const constants = new Map([...web.matchAll(/\b(\w+)\s*=\s*'(openfatture\.[^']+)'/g)].map(match => [match[1]!, match[2]!]));
    const stored = [...web.matchAll(/\b(local|session)Storage\??\.(?:get|set)Item\(\s*(?:'([^']+)'|(\w+))/g)]
      .map(match => ({ area: `${match[1]}Storage`, key: match[2] ?? constants.get(match[3]!) }))
      .filter((item): item is { area: string; key: string } => item.key !== undefined && !(item.key in NOT_KEPT));
    expect(new Set(stored.map(item => `${item.area} ${item.key}`)).size, 'the scan finds where the keys live').toBeGreaterThanOrEqual(7);
    for (const locale of ['it', 'en']) {
      const notice = text('cookie', locale);
      const rows = notice.split('\n').filter(line => line.startsWith('| '));
      const type = (row: string) => { const cells = row.replace(/\s*\|\s*$/, '').split('|'); return cells[cells.length - 1]!.trim(); };
      for (const name of [...keys, ...cookies]) expect(notice, `cookie.${locale}.md lists ${name}`).toContain(`| ${name} |`);
      for (const { area, key } of stored) expect(rows.some(row => row.startsWith(`| ${key} |`) && type(row).startsWith(area)), `cookie.${locale}.md lists ${key} in ${area}`).toBe(true);
      // The other way round: no key or cookie of ours that the code no longer keeps, anywhere in the notice.
      const named = new Set([...notice.matchAll(/openfatture\.(?!com\b)[a-z0-9.-]*[a-z0-9]|__(?:Host|Secure)-[\w-]+/g)].map(match => match[0]));
      expect([...named].sort(), `cookie.${locale}.md names only what the code keeps`).toEqual([...keys, ...cookies].filter(name => /^(?:openfatture\.|__)/.test(name)).sort());
    }
  });
  it('link only to pages that exist, over https or mailto', () => {
    const pages = new Set<string>([...Object.values(LEGAL_PATHS), '/status', '/.well-known/security.txt', '/']);
    for (const document of LEGAL_DOCUMENTS) for (const locale of ['it', 'en']) for (const href of links(text(document, locale))) {
      const target = href.split('#')[0]!;
      expect(safeHref(href), `${document}.${locale}: ${href}`).toBe(href);
      if (target.startsWith('/') && !target.startsWith('/docs/')) expect(pages.has(target), `${document}.${locale}: ${href}`).toBe(true);
    }
  });
});

describe('the Markdown reader', () => {
  it('reads headings, paragraphs, lists, tables, bold, links and placeholders', () => {
    const blocks = strictMarkdown('# Titolo\n\nUna riga\ne la seguente.\n\n## Sezione\n\n- uno **due**\n- [tre](/privacy)\n\n1. primo\n2. secondo\n\n| A | B |\n| --- | --- |\n| {{controller.name}} | [x](mailto:a@example.invalid) |\n');
    expect(shape(blocks)).toEqual(['h1', 'p', 'h2', 'ul2', 'ol2', 'table2x1']);
    expect(render(blocks)).toBe('<h1 id="titolo">Titolo</h1><p>Una riga e la seguente.</p><h2 id="sezione">Sezione</h2><ul><li>uno <strong>due</strong></li><li><a href="/privacy">tre</a></li></ul><ol><li>primo</li><li>secondo</li></ol>'
      + '<div class="legal-table" role="region" tabindex="0" aria-label="table Sezione"><table><thead><tr><th scope="col">A</th><th scope="col">B</th></tr></thead><tbody><tr><td>[controller.name]</td><td><a href="mailto:a@example.invalid">x</a></td></tr></tbody></table></div>');
  });
  it('never renders markup from a text, and keeps an unsafe link as plain text', () => {
    const html = render(parseMarkdown('# T\n\n<script>alert(1)</script> [x](javascript:alert(1)) [y](//evil.example) [z](http://plain.example)'));
    expect(html).not.toMatch(/<script|href="(?:javascript|\/\/|http:)/);
    expect(html).toContain('&lt;script&gt;');
    expect(render(parseMarkdown('# T\n\n[out](https://www.garanteprivacy.it)'))).toContain('<a href="https://www.garanteprivacy.it" rel="noopener noreferrer">out</a>');
  });
  it('refuses, in strict mode, every construct the legal texts must not use', () => {
    for (const source of ['# A\n\n- uno\ncontinua', '# A\n\n| a |\n| --- |\n| b |\ncontinua', '# A\n\n{{controller.name}', '# A\n\nTesto con } graffa', 'Testo senza titolo', '# A\n\n# B', '# A\n\n#### quattro', '# A\n\n> citazione', '# A\n\n```\ncodice\n```', '# A\n\nun `codice`', '# A\n\n*corsivo*', '# A\n\nun _corsivo_', '# A\n\n- uno\n  - annidato', '# A\n\n<b>html</b>', '# A\n\n![img](/x.png)', '# A\n\n[x](ftp://x)', '# A\n\n| a | b |\n| --- | --- |\n| solo uno |']) {
      expect(() => strictMarkdown(source), source).toThrow(MarkdownError);
    }
    expect(strictMarkdown('# A\n\nIl cookie __Host-of_rt e la chiave openfatture.browser-demo.v1.')).toHaveLength(2);
  });
});

describe('the legal pages', () => {
  it('live at /privacy, /termini, /dpa and /cookie, and fetch the text of the page language', () => {
    expect(LEGAL_PATHS).toEqual({ privacy: '/privacy', terms: '/termini', dpa: '/dpa', cookie: '/cookie' });
    for (const [document, at] of Object.entries(LEGAL_PATHS)) { expect(legalDocumentAt(at)).toBe(document); expect(legalDocumentAt(`${at}/`)).toBe(document); }
    for (const other of ['/', '/terms', '/privacy/x', '/login']) expect(legalDocumentAt(other)).toBeUndefined();
    expect(legalTextUrl('terms', 'en')).toBe(`/legal/${legal.documents.terms.version}/terms.en.md`);
  });
  it('show the controller once legal.json names it, per language, and a marker until then', () => {
    expect(controllerValue('name', 'it')).toBeUndefined();
    const controller = { name: 'Esempio S.r.l.', dpo: { it: 'non designato', en: 'not designated' }, email: '  ' };
    expect(controllerValue('name', 'en', controller)).toBe('Esempio S.r.l.');
    expect([controllerValue('dpo', 'it', controller), controllerValue('dpo', 'en', controller)]).toEqual(['non designato', 'not designated']);
    expect(controllerValue('email', 'it', controller)).toBeUndefined();
    expect(controllerValue('toString', 'it', controller)).toBeUndefined();
  });
  it('give the sign-up page the versions the pre-sign-up trigger records', () => {
    expect(signUpConsentMetadata()).toEqual({ terms_version: legal.documents.terms.version, privacy_version: legal.documents.privacy.version });
    expect(onerousClausesApproval(), 'a separate control, same version as the terms').toEqual({ onerous_clauses_version: legal.documents.terms.version });
  });
});

describe('the static pages', () => {
  const publicDir = path.resolve(__dirname, '../public');
  it('security.txt (RFC 9116): a working contact, the canonical URL, and an expiry within a year that has not passed', () => {
    const fields = new Map(readFileSync(path.join(publicDir, '.well-known/security.txt'), 'utf8').split('\n').filter(line => line && !line.startsWith('#')).map(line => [line.split(':')[0]!, line.slice(line.indexOf(':') + 1).trim()]));
    // The repository is private, so a GitHub security-advisory URL would not reach anyone: the mailbox (PR-45).
    expect(fields.get('Contact')).toBe('mailto:security@openfatture.com');
    expect(fields.get('Canonical')).toBe('https://openfatture.com/.well-known/security.txt');
    const expires = Date.parse(fields.get('Expires')!);
    // Renew it before this fails: an expired security.txt tells researchers to ignore it.
    expect(expires - Date.now(), 'Expires is at least 30 days away').toBeGreaterThan(30 * 86_400_000);
    expect(expires - Date.parse('2026-12-07'), 'Expires is less than a year after publication (RFC 9116 §2.5.5)').toBeLessThan(366 * 86_400_000);
  });
  it('the status page works without the app: static, no script, both languages', () => {
    const html = readFileSync(path.join(publicDir, 'status.html'), 'utf8');
    expect(html).not.toMatch(/<script/i);
    expect(html).toMatch(/<html lang="it">/);
    expect(html).toMatch(/<section lang="it"/);
    expect(html).toMatch(/<section lang="en"/);
  });
});
