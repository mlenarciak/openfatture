/**
 * A small Markdown reader for the legal texts (legal/*.md, PR-24). It knows exactly what those texts use: `#`–`###`
 * headings, paragraphs, one-level `-` and `1.` lists, pipe tables, `**bold**`, links to site paths, `https:` or
 * `mailto:`, and `{{controller.*}}` placeholders. It builds React elements, never HTML strings, so a text cannot inject
 * markup; a link to any other scheme stays plain text. `strict` turns every construct outside that set into an error:
 * the tests read every legal text that way, so a new text cannot silently render wrong.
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

export class MarkdownError extends Error { override name = 'MarkdownError'; }

const HEADING = /^(#{1,3}) (\S.*)$/;
const BULLET = /^- (\S.*)$/;
const ORDERED = /^\d{1,3}\. (\S.*)$/;
const TABLE_RULE = /^\|(?:\s*:?-{3,}:?\s*\|)+\s*$/;
const TOKEN = /\*\*(.+?)\*\*|\[([^\]]+)\]\(([^)\s]+)\)|\{\{\s*([a-z_.]+)\s*\}\}/g;
/** Constructs the legal texts must not use: HTML, code, images, quotes, rules, deeper headings, nesting, italics. */
const UNSUPPORTED_BLOCK = /^(?:\s+\S|>|```|~~~|<|!\[|#{4,}|\* |\+ |---+\s*$|\*\*\*+\s*$)/;
const UNSUPPORTED_INLINE = /`|<[a-z/!]|!\[|\*|(?<![\p{L}\p{N}_])_[^_\s][^_]*_(?![\p{L}\p{N}_])/iu;

/** Site paths (`/privacy`, never `//host`), `https:` and `mailto:` only. */
export function safeHref(href: string): string | undefined {
  return /^\/(?!\/)/.test(href) || /^https:\/\/[^\s/]/.test(href) || /^mailto:[^\s@]+@[^\s@]+$/.test(href) ? href : undefined;
}

export function plainText(inlines: readonly Inline[]): string {
  return inlines.map(node => node.kind === 'text' ? node.text : node.kind === 'placeholder' ? `{{${node.name}}}` : plainText(node.children)).join('');
}

export function parseMarkdown(source: string, { strict = false }: { strict?: boolean } = {}): Block[] {
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  const blocks: Block[] = [];
  const ids = new Map<string, number>();
  let index = 0;
  const fail = (why: string) => { if (strict) throw new MarkdownError(`line ${index + 1}: ${why}`); };
  const inline = (text: string): Inline[] => {
    const nodes: Inline[] = [];
    const plain = (value: string) => {
      if (!value) return;
      if (UNSUPPORTED_INLINE.test(value)) fail(`unsupported inline markup in "${value.slice(0, 60)}"`);
      nodes.push({ kind: 'text', text: value });
    };
    let last = 0;
    for (const match of text.matchAll(TOKEN)) {
      plain(text.slice(last, match.index));
      const [whole, strong, label, href, placeholder] = match;
      if (strong !== undefined) nodes.push({ kind: 'strong', children: inline(strong) });
      else if (label !== undefined) {
        const safe = safeHref(href!);
        if (safe) nodes.push({ kind: 'link', href: safe, children: inline(label) });
        else { fail(`link target not allowed: ${href}`); nodes.push({ kind: 'text', text: whole }); }
      } else nodes.push({ kind: 'placeholder', name: placeholder! });
      last = match.index + whole.length;
    }
    plain(text.slice(last));
    return nodes;
  };
  const cells = (line: string) => line.trim().replace(/^\|/, '').replace(/\|$/, '').split('|').map(cell => inline(cell.trim()));
  const startsBlock = (line: string, next = '') => HEADING.test(line) || BULLET.test(line) || ORDERED.test(line) || (line.startsWith('|') && TABLE_RULE.test(next));

  while (index < lines.length) {
    const line = lines[index]!;
    if (!line.trim()) { index++; continue; }
    if (UNSUPPORTED_BLOCK.test(line)) fail(`unsupported block "${line.slice(0, 40)}"`);
    const heading = HEADING.exec(line);
    if (heading) {
      const level = heading[1]!.length as 1 | 2 | 3;
      if (strict && (level === 1) !== (blocks.length === 0)) fail('the text starts with its only # heading');
      const text = inline(heading[2]!.trim());
      const slug = plainText(text).toLowerCase().normalize('NFD').replace(/[\u0300-\u036f]/g, '').replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'section';
      const seen = ids.get(slug) ?? 0;
      ids.set(slug, seen + 1);
      blocks.push({ kind: 'heading', level, id: seen ? `${slug}-${seen + 1}` : slug, text });
      index++;
      continue;
    }
    if (line.startsWith('|') && TABLE_RULE.test(lines[index + 1] ?? '')) {
      const head = cells(line);
      const rows: Inline[][][] = [];
      index += 2;
      while (index < lines.length && lines[index]!.startsWith('|')) {
        const row = cells(lines[index]!);
        if (row.length !== head.length) fail(`a table row has ${row.length} cells, its header ${head.length}`);
        rows.push(row);
        index++;
      }
      blocks.push({ kind: 'table', head, rows });
      continue;
    }
    const pattern = BULLET.test(line) ? BULLET : ORDERED.test(line) ? ORDERED : undefined;
    if (pattern) {
      const items: Inline[][] = [];
      while (index < lines.length && pattern.test(lines[index]!)) items.push(inline(pattern.exec(lines[index++]!)![1]!));
      blocks.push({ kind: 'list', ordered: pattern === ORDERED, items });
      continue;
    }
    if (strict && blocks.length === 0) fail('the text starts with its # heading');
    const parts: string[] = [];
    while (index < lines.length && lines[index]!.trim() && !(parts.length && startsBlock(lines[index]!, lines[index + 1]))) {
      if (parts.length && UNSUPPORTED_BLOCK.test(lines[index]!)) fail(`unsupported block "${lines[index]!.slice(0, 40)}"`);
      parts.push(lines[index++]!.trim());
    }
    blocks.push({ kind: 'paragraph', text: inline(parts.join(' ')) });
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
  return <>{blocks.map((block, index) => {
    const text = (nodes: readonly Inline[]) => <Inlines nodes={nodes} placeholder={placeholder} />;
    switch (block.kind) {
      case 'heading': {
        section = plainText(block.text);
        const Tag = (['h1', 'h2', 'h3'] as const)[block.level - 1]!;
        return <Tag key={index} id={block.id}>{text(block.text)}</Tag>;
      }
      case 'paragraph': return <p key={index}>{text(block.text)}</p>;
      case 'list': {
        const List = block.ordered ? 'ol' : 'ul';
        return <List key={index}>{block.items.map((item, position) => <li key={position}>{text(item)}</li>)}</List>;
      }
      case 'table': return <div key={index} className="legal-table" role="region" tabIndex={0} aria-label={tableLabel(section)}>
        <table><thead><tr>{block.head.map((cell, position) => <th key={position} scope="col">{text(cell)}</th>)}</tr></thead>
          <tbody>{block.rows.map((row, position) => <tr key={position}>{row.map((cell, column) => <td key={column}>{text(cell)}</td>)}</tr>)}</tbody></table>
      </div>;
    }
  })}</>;
}
