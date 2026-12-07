/**
 * The strict reading of a legal text (PR-24), for the tests: every construct the reader in `./markdown.tsx` does not
 * render is an error, as is a text that does not start with its only `#` heading. Never imported by the app.
 */
import { parseMarkdown, type Block } from './markdown';

export class MarkdownError extends Error { override name = 'MarkdownError'; }

/** HTML, code, images, quotes, rules, deeper headings, other list markers and indented (nested) lines. */
const UNSUPPORTED_LINE = /^(?:\s+\S|>|```|~~~|<|!\[|#{4,}|\* |\+ |---+\s*$|\*\*\*+\s*$)/;
/** Code spans, HTML, images, a stray `*` (italics or unbalanced bold), `_italics_` and a brace outside a placeholder. */
const UNSUPPORTED_TEXT = /`|<[a-z/!]|!\[|\*|[{}]|(?<![\p{L}\p{N}_])_[^_\s][^_]*_(?![\p{L}\p{N}_])/iu;
const LIST_ITEM = /^(?:- |\d{1,3}\. )\S/;

export function strictMarkdown(source: string): Block[] {
  const fail = (why: string): never => { throw new MarkdownError(why); };
  // A line right after a list item or a table row continues it in GitHub's preview but not here: it must be blank or
  // another item (row), so that what reviewers read on GitHub is what the page shows.
  const lines = source.replace(/\r\n?/g, '\n').split('\n');
  lines.forEach((line, index) => {
    const previous = lines[index - 1] ?? '';
    if (!line.trim()) return;
    if (LIST_ITEM.test(previous) && !LIST_ITEM.test(line)) fail(`a blank line must follow a list: "${line.slice(0, 40)}"`);
    if (previous.startsWith('|') && !line.startsWith('|')) fail(`a blank line must follow a table: "${line.slice(0, 40)}"`);
  });
  const blocks = parseMarkdown(source, {
    line(line, before) {
      if (UNSUPPORTED_LINE.test(line)) fail(`unsupported block "${line.slice(0, 40)}"`);
      if (/^# /.test(line) !== (before === 0)) fail(`the text starts with its only # heading: "${line.slice(0, 40)}"`);
    },
    text(text) { if (UNSUPPORTED_TEXT.test(text)) fail(`unsupported inline markup in "${text.slice(0, 60)}"`); },
    problem: fail,
  });
  return blocks;
}
