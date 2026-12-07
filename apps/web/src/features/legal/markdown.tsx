/**
 * A small Markdown reader for the legal texts (legal/*.md, PR-24). It knows exactly what those texts use: `#`–`###`
 * headings, paragraphs, one-level `-` and `1.` lists, pipe tables, `**bold**`, links to site paths, `https:` or
 * `mailto:`, and `{{controller.*}}` placeholders. It builds React elements, never HTML strings, so a text cannot inject
 * markup; a link to any other scheme stays plain text. `./markdown-check.ts` reads every legal text in the tests and
 * refuses any other construct, so a new text cannot silently render wrong (the check stays out of the bundle).
 */
import { Fragment, type ReactNode } from 'react';

export type Inline =
  | { kind: 'text'; text: string }
  | { kind: 'strong'; children: Inline[] }
  | { kind: 'link'; href: string; children: Inline[] }
  | { kind: 'placeholder'; name: string };
export type Block =
  | { kind: 'heading'; level: 1 | 2 | 3; id: string; text: Inline[] }
  | { kind: 'paragraph'; text: Inline[] }
  | { kind: 'list'; ordered: boolean; items: Inline[][] }
  | { kind: 'table'; head: Inline[][]; rows: Inline[][][] };

/** Called by the parser on what it reads, so that a checker can refuse constructs the renderer does not know. */
export interface MarkdownCheck {
  /** A line that starts a block or continues a paragraph; `blocks` is how many blocks precede it. */
  line(line: string, blocks: number): void;
  /** Plain text between inline tokens. */
  text(text: string): void;
  /** Something the parser itself refused: a link target, a table row of the wrong width. */
  problem(message: string): void;
}

const HEADING = /^(#{1,3}) (\S.*)$/;
const BULLET = /^- (\S.*)$/;
const ORDERED = /^\d{1,3}\. (\S.*)$/;
const TABLE_RULE = /^\|(?:\s*:?-{3,}:?\s*\|)+\s*$/;
const TOKEN = /\*\*(.+?)\*\*|\[([^\]]+)\]\(([^)\s]+)\)|\{\{\s*([a-z_.]+)\s*\}\}/g;

/** Site paths (`/privacy`, never `//host`), `https:` and `mailto:` only. */
export function safeHref(href: string): string | undefined {
  return /^\/(?!\/)/.test(href) || /^https:\/\/[^\s/]/.test(href) || /^mailto:[^\s@]+@[^\s@]+$/.test(href) ? href : undefined;
}

export function plainText(inlines: readonly Inline[]): string {
  return inlines.map(node => node.kind === 'text' ? node.text : node.kind === 'placeholder' ? `{{${node.name}}}` : plainText(node.children)).join('');
}

export function parseMarkdown(source: string, check?: MarkdownCheck): Block[] {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const blocks: Block[] = [];
  const ids = new Map<string, number>();
  let index = 0;
  const inline = (text: string): Inline[] => {
    const nodes: Inline[] = [];
    const plain = (value: string) => { if (value) { check?.text(value); nodes.push({ kind: 'text', text: value }); } };
    let last = 0;
    for (const match of text.matchAll(TOKEN)) {
      plain(text.slice(last, match.index));
      const [whole, strong, label, href, placeholder] = match;
      const safe = href === undefined ? undefined : safeHref(href);
      if (strong !== undefined) nodes.push({ kind: 'strong', children: inline(strong) });
      else if (placeholder !== undefined) nodes.push({ kind: 'placeholder', name: placeholder });
      else if (safe) nodes.push({ kind: 'link', href: safe, children: inline(label!) });
      else { check?.problem(`link target not allowed: ${href}`); nodes.push({ kind: 'text', text: whole }); }
      last = match.index + whole.length;
    }
    plain(text.slice(last));
    return nodes;
  };
  const cells = (line: string) => line.trim().replace(/^\||\|$/g, '').split('|').map(cell => inline(cell.trim()));
  const startsBlock = (line: string, next = '') => HEADING.test(line) || BULLET.test(line) || ORDERED.test(line) || (line.startsWith('|') && TABLE_RULE.test(next));

  while (index < lines.length) {
    const line = lines[index]!;
    if (!line.trim()) { index++; continue; }
    check?.line(line, blocks.length);
    const heading = HEADING.exec(line);
    const list = BULLET.test(line) ? BULLET : ORDERED.test(line) ? ORDERED : undefined;
    if (heading) {
      const text = inline(heading[2]!.trim());
      const slug = plainText(text).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'section';
      const seen = (ids.get(slug) ?? 0) + 1;
      ids.set(slug, seen);
      blocks.push({ kind: 'heading', level: heading[1]!.length as 1 | 2 | 3, id: seen > 1 ? `${slug}-${seen}` : slug, text });
      index++;
    } else if (line.startsWith('|') && TABLE_RULE.test(lines[index + 1] ?? '')) {
      const head = cells(line);
      const rows: Inline[][][] = [];
      for (index += 2; lines[index]?.startsWith('|'); index++) {
        const row = cells(lines[index]!);
        if (row.length !== head.length) check?.problem(`a table row has ${row.length} cells, its header ${head.length}`);
        rows.push(row);
      }
      blocks.push({ kind: 'table', head, rows });
    } else if (list) {
      const items: Inline[][] = [];
      while (index < lines.length && list.test(lines[index]!)) items.push(inline(list.exec(lines[index++]!)![1]!));
      blocks.push({ kind: 'list', ordered: list === ORDERED, items });
    } else {
      const parts = [line.trim()];
      for (index++; lines[index]?.trim() && !startsBlock(lines[index]!, lines[index + 1]); index++) {
        check?.line(lines[index]!, blocks.length);
        parts.push(lines[index]!.trim());
      }
      blocks.push({ kind: 'paragraph', text: inline(parts.join(' ')) });
    }
  }
  return blocks;
}

/** Renders inline nodes; `placeholder` renders a `{{controller.*}}` (a value, or a visible marker while it is missing). */
export function Inlines({ nodes, placeholder }: { nodes: readonly Inline[]; placeholder: (name: string) => ReactNode }) {
  return <>{nodes.map((node, index) => <Fragment key={index}>{
    node.kind === 'text' ? node.text
      : node.kind === 'strong' ? <strong><Inlines nodes={node.children} placeholder={placeholder} /></strong>
      : node.kind === 'link' ? <a href={node.href} {...(node.href.startsWith('https:') ? { rel: 'noopener noreferrer' } : {})}><Inlines nodes={node.children} placeholder={placeholder} /></a>
      : placeholder(node.name)
  }</Fragment>)}</>;
}

/** Renders blocks; wide tables scroll inside a focusable, labelled region (WCAG 1.4.10, 2.1.1). */
export function MarkdownBlocks({ blocks, placeholder, tableLabel }: { blocks: readonly Block[]; placeholder: (name: string) => ReactNode; tableLabel: (heading: string) => string }) {
  let section = '';
  const text = (nodes: readonly Inline[]) => <Inlines nodes={nodes} placeholder={placeholder} />;
  return <>{blocks.map((block, index) => {
    if (block.kind === 'heading') {
      section = plainText(block.text);
      const Tag = (['h1', 'h2', 'h3'] as const)[block.level - 1]!;
      return <Tag key={index} id={block.id}>{text(block.text)}</Tag>;
    }
    if (block.kind === 'paragraph') return <p key={index}>{text(block.text)}</p>;
    if (block.kind === 'list') {
      const List = block.ordered ? 'ol' : 'ul';
      return <List key={index}>{block.items.map((item, position) => <li key={position}>{text(item)}</li>)}</List>;
    }
    return <div key={index} className="legal-table" role="region" tabIndex={0} aria-label={tableLabel(section)}>
      <table><thead><tr>{block.head.map((cell, position) => <th key={position} scope="col">{text(cell)}</th>)}</tr></thead>
        <tbody>{block.rows.map((row, position) => <tr key={position}>{row.map((cell, column) => <td key={column}>{text(cell)}</td>)}</tr>)}</tbody></table>
    </div>;
  })}</>;
}
