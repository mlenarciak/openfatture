import { Fragment, cloneElement, type ReactElement, type ReactNode } from 'react';
import { interpolate, template, useI18n, type Locale, type MessageKey, type MessageParams } from './index';

type Node = string | { tag: string; children: Node[] };
const TOKEN = /<(\w+)\s*\/>|<(\w+)>|<\/(\w+)>/g;

/**
 * Parses the inline markup of a message: `<name>…</name>` (nestable) and `<name/>`. Anything else, including a
 * tag that is not closed, stays text, so a translation mistake shows up as visible markup instead of breaking.
 */
export function parseMarkup(text: string): Node[] {
  const root: Node[] = [];
  const stack: { tag: string; children: Node[]; raw: string }[] = [];
  const target = () => stack.at(-1)?.children ?? root;
  let last = 0;
  for (const match of text.matchAll(TOKEN)) {
    if (match.index > last) target().push(text.slice(last, match.index));
    last = match.index + match[0].length;
    const [raw, selfClosing, open, close] = match;
    if (selfClosing) target().push({ tag: selfClosing, children: [] });
    else if (open) stack.push({ tag: open, children: [], raw });
    else if (close && stack.at(-1)?.tag === close) { const node = stack.pop()!; target().push({ tag: node.tag, children: node.children }); }
    else target().push(raw);
  }
  if (last < text.length) target().push(text.slice(last));
  // Unclosed tags: keep their opening text and content.
  while (stack.length) { const node = stack.pop()!; target().push(node.raw, ...node.children); }
  return root;
}

function render(nodes: Node[], locale: Locale, params: MessageParams | undefined, components: Record<string, ReactElement>, prefix = ''): ReactNode[] {
  return nodes.map((node, index) => {
    const key = `${prefix}${index}`;
    if (typeof node === 'string') return <Fragment key={key}>{interpolate(locale, node, params)}</Fragment>;
    const component = components[node.tag];
    if (!component) return <Fragment key={key}>{render(node.children, locale, params, components, `${key}.`)}</Fragment>;
    return node.children.length ? cloneElement(component, { key }, ...render(node.children, locale, params, components, `${key}.`)) : cloneElement(component, { key });
  });
}

/**
 * A message with inline markup: `<Trans k="landing.title" components={{ br: <br />, accent: <span className="…" /> }} />`.
 * Placeholders are filled inside the text only, so a value can never become markup.
 */
export function Trans({ k, params, components = {} }: { k: MessageKey; params?: MessageParams; components?: Record<string, ReactElement> }) {
  const { locale } = useI18n();
  return <>{render(parseMarkup(template(locale, k, params)), locale, params, components)}</>;
}
