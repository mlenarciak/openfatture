/**
 * A Sätteri hast plugin for the docs content pages (astro.config.mjs):
 * - a Markdown link from a page of one locale to a page of the other gets `hreflang`, so browsers and assistive
 *   technology know the target is in another language (the link text itself says "(in inglese)" / "(in Italian)");
 * - on private deployments, repository links render as plain text so visitors never follow inaccessible links;
 * - every table sits in a named, focusable region that scrolls sideways when the table is wider than the page, so
 *   words and codes never break inside (axe "scrollable-region-focusable", WCAG 2.1.1; src/styles/docs.css).
 * Links written as inline HTML are left as they are: they carry their own `lang` and `hreflang`.
 */
import { fileURLToPath } from 'node:url';

interface HastNode { type: string; tagName?: string; properties?: Record<string, unknown>; children?: HastNode[] }
interface VisitContext {
  setProperty(node: HastNode, key: string, value: unknown): void;
  replaceNode(node: HastNode, replacement: HastNode | HastNode[]): void;
  wrapNode(node: HastNode, parent: HastNode): void;
  textContent(node: HastNode): string;
}

export const REPOSITORY_URL = 'https://github.com/mlenarciak/openfatture';
const LOCALES = ['it', 'en'] as const;
type Locale = (typeof LOCALES)[number];

/** The locale of a content page from its source path (`src/content/docs/<locale>/...`). */
export function pageLocale(fileURL: URL | string | undefined): Locale | undefined {
  if (!fileURL) return undefined;
  const source = (typeof fileURL === 'string' ? fileURL : fileURLToPath(fileURL)).split('\\').join('/');
  return LOCALES.find(locale => source.includes(`/content/docs/${locale}/`));
}

export const isRepositoryLink = (href: string) => href === REPOSITORY_URL || href.startsWith(`${REPOSITORY_URL}/`) || href.startsWith(`${REPOSITORY_URL}#`);

/** What the plugin does to one link: nothing, mark the target language, or drop the link and keep its text. */
export function linkAction(href: string, locale: Locale | undefined, repositoryPublic: boolean): { unlink: true } | { hreflang: Locale } | undefined {
  if (!repositoryPublic && isRepositoryLink(href)) return { unlink: true };
  const target = /^\/docs\/(it|en)\//.exec(href)?.[1] as Locale | undefined;
  return target && locale && target !== locale ? { hreflang: target } : undefined;
}

const isElement = (node: HastNode, ...tags: string[]) => node.type === 'element' && tags.includes(node.tagName ?? '');

/** The header cells of a table's first row, which name its scrolling region. */
export function tableHeaders(table: HastNode, textContent: (node: HastNode) => string): string[] {
  const firstRow = (node: HastNode): HastNode | undefined => {
    for (const child of node.children ?? []) {
      if (isElement(child, 'tr')) return child;
      if (isElement(child, 'thead', 'tbody')) {
        const row = firstRow(child);
        if (row) return row;
      }
    }
    return undefined;
  };
  return (firstRow(table)?.children ?? []).filter(cell => isElement(cell, 'th')).map(cell => textContent(cell).trim()).filter(Boolean);
}

export const tableLabel = (locale: Locale | undefined, headers: string[]) => `${locale === 'en' ? 'Table' : 'Tabella'}${headers.length ? `: ${headers.join(', ')}` : ''}`;

export default function docsMarkdown(options: { repositoryPublic: boolean }) {
  return ({ fileURL }: { fileURL?: URL }) => {
    const locale = pageLocale(fileURL);
    return {
      name: 'openfatture-docs-markdown',
      element: [{
        filter: ['a'],
        visit(node: HastNode, ctx: VisitContext) {
          const href = node.properties?.href;
          if (typeof href !== 'string') return;
          const action = linkAction(href, locale, options.repositoryPublic);
          if (!action) return;
          if ('unlink' in action) ctx.replaceNode(node, { type: 'element', tagName: 'span', properties: {}, children: node.children ?? [] });
          else if (node.properties?.hrefLang === undefined && node.properties?.hreflang === undefined) ctx.setProperty(node, 'hrefLang', action.hreflang);
        },
      }, {
        filter: ['table'],
        visit(node: HastNode, ctx: VisitContext) {
          const label = tableLabel(locale, tableHeaders(node, child => ctx.textContent(child)));
          ctx.wrapNode(node, { type: 'element', tagName: 'div', properties: { class: 'table-scroll', role: 'region', tabindex: '0', 'aria-label': label }, children: [] });
        },
      }],
    };
  };
}
