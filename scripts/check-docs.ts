// Offline documentation checks, run by the non-blocking "Docs" CI workflow (`npm run docs:check`):
//   1. every relative Markdown link and #anchor in the tracked Markdown and MDX files resolves (docs-site pages under
//      apps/docs/src/content/ link by site path and are checked by `npm run docs:site` instead);
//   2. tables keep their header's cell count (GitHub splits cells on every unescaped pipe,
//      even inside code spans, and silently drops the excess);
//   3. docs/roadmap*.md and the ADRs carry no AWS account IDs or ARNs;
//   4. the ADR index lists every ADR, ADR numbers are contiguous, and each ADR has its title,
//      status line and the sections Context, Decision (or Proposal), Consequences and Sintesi (IT);
//   5. the review response has a row for each of the 60 review findings, and each one appears
//      in the roadmap or the ADRs.
// External URLs are never fetched, so the check is deterministic and needs no network.
// `--only sensitive` runs check 3 alone; the Docs workflow runs it as a blocking job.
import { execFileSync } from 'node:child_process';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface Problem {
  file: string;
  line: number;
  message: string;
}

export interface MarkdownLink {
  target: string;
  line: number;
}

const FENCE = /^\s{0,3}(```|~~~)/;

/** Replaces fenced code blocks with empty lines, so line numbers stay valid. */
function stripFences(markdown: string): string[] {
  let open: string | undefined;
  return markdown.split('\n').map((line) => {
    const fence = FENCE.exec(line)?.[1];
    if (open) {
      if (fence === open) open = undefined;
      return '';
    }
    if (fence) {
      open = fence;
      return '';
    }
    return line;
  });
}

const stripInlineCode = (line: string) => line.replace(/(`+)[^`]*?\1/g, '');

/** The heading anchor GitHub generates (github-slugger behaviour, without the duplicate suffix). */
export function githubSlug(heading: string): string {
  const text = heading
    .replace(/!\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/<[^>]+>/g, '')
    .replace(/`([^`]*)`/g, '$1')
    .replace(/(\*\*|__)(.+?)\1/g, '$2')
    .replace(/(^|[^\p{L}\p{N}])[*_]([^*_]+)[*_](?=[^\p{L}\p{N}]|$)/gu, '$1$2');
  return text.trim().toLowerCase().replace(/[^\p{L}\p{M}\p{N}\p{Pc} -]/gu, '').replace(/ /g, '-');
}

/** All anchors a Markdown file exposes: heading slugs (with -1, -2 suffixes) and explicit HTML ids. */
export function headingAnchors(markdown: string): Set<string> {
  const anchors = new Set<string>();
  const seen = new Map<string, number>();
  const lines = stripFences(markdown);
  lines.forEach((line, index) => {
    let heading = /^\s{0,3}#{1,6}\s+(.*?)\s*#*\s*$/.exec(line)?.[1];
    const next = lines[index + 1] ?? '';
    if (heading === undefined && line.trim() && /^\s{0,3}(=+|-+)\s*$/.test(next) && !/^\s*[|>-]/.test(line)) heading = line.trim();
    if (heading !== undefined) {
      const base = githubSlug(heading);
      const count = seen.get(base) ?? 0;
      seen.set(base, count + 1);
      anchors.add(count === 0 ? base : `${base}-${count}`);
    }
    for (const match of line.matchAll(/<a\s[^>]*(?:name|id)="([^"]+)"/g)) anchors.add(match[1]!);
  });
  return anchors;
}

/** Inline links, images and reference definitions outside code. */
export function extractLinks(markdown: string): MarkdownLink[] {
  const links: MarkdownLink[] = [];
  stripFences(markdown).forEach((raw, index) => {
    const line = stripInlineCode(raw);
    for (const match of line.matchAll(/\]\(\s*(<[^>]*>|[^\s)]+)(?:\s+(?:"[^"]*"|'[^']*'))?\s*\)/g)) {
      links.push({ target: match[1]!.replace(/^<|>$/g, ''), line: index + 1 });
    }
    const definition = /^\s{0,3}\[[^\]]+\]:\s*(?:<([^>]*)>|(\S+))/.exec(line);
    if (definition) links.push({ target: (definition[1] ?? definition[2])!, line: index + 1 });
  });
  return links;
}

/** Splits a table row the way GitHub does: on every pipe not escaped with a backslash. */
function tableCells(row: string): number {
  let body = row.trim();
  if (body.startsWith('|')) body = body.slice(1);
  if (body.endsWith('|') && !body.endsWith('\\|')) body = body.slice(0, -1);
  return body.split(/(?<!\\)\|/).length;
}

/** Tables whose delimiter row or body rows have more cells than the header. */
export function checkTables(markdown: string): Array<{ line: number; message: string }> {
  const problems: Array<{ line: number; message: string }> = [];
  const lines = stripFences(markdown);
  for (let index = 0; index < lines.length; index++) {
    const header = lines[index]!;
    const delimiter = lines[index + 1] ?? '';
    if (!/^\s*\|/.test(header) || !/^\s*\|?\s*:?-{3,}/.test(delimiter)) continue;
    const width = tableCells(header);
    if (tableCells(delimiter) !== width) {
      problems.push({ line: index + 2, message: `table delimiter row has ${tableCells(delimiter)} cells, header has ${width}` });
    }
    let row = index + 2;
    for (; row < lines.length && /^\s*\|/.test(lines[row]!); row++) {
      const cells = tableCells(lines[row]!);
      if (cells > width) {
        problems.push({ line: row + 1, message: `table row has ${cells} cells, header has ${width}; escape pipes inside code spans as \\|` });
      }
    }
    index = row - 1;
  }
  return problems;
}

/** AWS account IDs (12 digits) and ARNs, which must never appear in published planning docs. */
export function findSensitive(markdown: string): Array<{ line: number; message: string }> {
  const problems: Array<{ line: number; message: string }> = [];
  markdown.split('\n').forEach((line, index) => {
    if (/(?<!\d)(?<!\d\.)\d{12}(?!\d)(?!\.\d)/.test(line)) problems.push({ line: index + 1, message: 'looks like an AWS account ID (12 digits)' });
    // Any `arn:` token, as in the acceptance grep: also catches `arn:${AWS::Partition}:` and the other partitions.
    if (/\barn:/.test(line)) problems.push({ line: index + 1, message: 'contains an AWS ARN' });
  });
  return problems;
}

const ADR_FILE = /^(\d{4})-[a-z0-9]+(?:-[a-z0-9]+)*\.md$/;

/** The sections every ADR carries (docs/adr/README.md, "Adding or changing a decision"). */
const ADR_SECTIONS: Array<[RegExp, string]> = [
  [/^## Context\s*$/m, '## Context'],
  [/^## (?:Decision|Proposal)\s*$/m, '## Decision (or ## Proposal)'],
  [/^## Consequences\s*$/m, '## Consequences'],
  [/^## Sintesi \(IT\)\s*$/m, '## Sintesi (IT)'],
];

/** ADR numbering, titles, status lines and index coverage. `adrs` maps file name to content. */
export function checkAdrs(adrs: Map<string, string>, index: string | undefined): Array<{ file: string; line: number; message: string }> {
  const problems: Array<{ file: string; line: number; message: string }> = [];
  const names = [...adrs.keys()].filter((name) => ADR_FILE.test(name)).sort();
  for (const name of adrs.keys()) {
    if (name !== 'README.md' && !ADR_FILE.test(name)) problems.push({ file: name, line: 1, message: 'ADR file names are NNNN-kebab-case-title.md' });
  }
  names.forEach((name, position) => {
    const number = name.slice(0, 4);
    const expected = String(position + 1).padStart(4, '0');
    if (number !== expected) problems.push({ file: name, line: 1, message: `ADR numbers must be contiguous: expected ${expected}` });
    const content = adrs.get(name)!;
    if (!content.startsWith(`# ADR-${number}: `)) problems.push({ file: name, line: 1, message: `the title must start with "# ADR-${number}: "` });
    if (!/^- \*\*Status:\*\* \S/m.test(content)) problems.push({ file: name, line: 1, message: 'missing a "- **Status:** ..." line' });
    const body = stripFences(content).join('\n');
    for (const [pattern, heading] of ADR_SECTIONS) {
      if (!pattern.test(body)) problems.push({ file: name, line: 1, message: `missing the "${heading}" section` });
    }
  });
  if (index === undefined) {
    problems.push({ file: 'README.md', line: 1, message: 'the ADR index is missing' });
  } else {
    const linked = new Set(extractLinks(index).map((link) => link.target.split('#')[0]!.replace(/^\.\//, '')));
    for (const name of names) {
      if (!linked.has(name)) problems.push({ file: 'README.md', line: 1, message: `the index does not link ${name}` });
    }
  }
  return problems;
}

/** Finding families and counts of the plan-v2 adversarial review: 6 blockers, 34 major and 20 minor, 60 in all. */
export const REVIEW_FINDING_FAMILIES: Readonly<Record<string, number>> = { SEC: 12, API: 10, UX: 11, FISC: 12, ARCH: 10, ROAD: 5 };

/** The canonical review finding IDs (SEC-01…SEC-12 and so on), sorted. */
export function expectedFindingIds(families: Readonly<Record<string, number>> = REVIEW_FINDING_FAMILIES): string[] {
  return Object.entries(families)
    .flatMap(([family, count]) => Array.from({ length: count }, (_, index) => `${family}-${String(index + 1).padStart(2, '0')}`))
    .sort();
}

/** Review finding IDs listed in the first column of the review-response tables. */
export function reviewFindingIds(response: string): string[] {
  const ids = new Set<string>();
  for (const match of response.matchAll(/^\|\s*\*{0,2}((?:SEC|API|UX|FISC|ARCH|ROAD)-\d{2})\*{0,2}\s*\|/gm)) ids.add(match[1]!);
  return [...ids].sort();
}

export function missingFindings(ids: string[], corpus: string): string[] {
  return ids.filter((id) => !new RegExp(`\\b${id}\\b`).test(corpus));
}

const isExternal = (target: string) => /^[a-z][a-z0-9+.-]*:/i.test(target) || target.startsWith('//');

function decode(value: string): string {
  try {
    return decodeURIComponent(value);
  } catch {
    return value;
  }
}

/** Pages of the docs site (apps/docs); only their tables are checked here. */
export const DOCS_SITE_CONTENT = 'apps/docs/src/content/';
/** The legal texts link by the web app's paths (/privacy, /status); apps/web/test/legal.test.ts checks those (PR-24). */
export const LEGAL_TEXTS = 'legal/';

const SENSITIVE_SCOPE = /^docs\/(roadmap[^/]*|adr\/[^/]+)\.md$/;

/** Check 3 alone: account IDs and ARNs in docs/roadmap*.md and the ADRs. */
export function runSensitiveChecks(root: string, files: string[]): Problem[] {
  return files
    .filter((file) => SENSITIVE_SCOPE.test(file))
    .flatMap((file) => findSensitive(readFileSync(path.join(root, file), 'utf8')).map((problem) => ({ file, ...problem })));
}

export interface CheckOptions {
  /** The review finding IDs the response must list and the corpus must cite; defaults to the canonical 60. */
  expectedFindings?: string[];
}

/** Runs every check over `files` (repo-relative *.md paths) below `root`. */
export function runChecks(root: string, files: string[], options: CheckOptions = {}): Problem[] {
  const problems: Problem[] = runSensitiveChecks(root, files);
  const contents = new Map<string, string>();
  const read = (relative: string) => {
    if (!contents.has(relative)) contents.set(relative, readFileSync(path.join(root, relative), 'utf8'));
    return contents.get(relative)!;
  };
  const anchorCache = new Map<string, Set<string>>();
  const anchorsOf = (relative: string) => {
    if (!anchorCache.has(relative)) anchorCache.set(relative, headingAnchors(read(relative)));
    return anchorCache.get(relative)!;
  };

  for (const file of files) {
    const markdown = read(file);
    // Docs-site pages link by site path (/docs/en/...): `npm run docs:site` resolves those against the build.
    const siteLinks = file.startsWith(DOCS_SITE_CONTENT) || (file.startsWith(LEGAL_TEXTS) && file !== `${LEGAL_TEXTS}README.md`);
    for (const link of siteLinks ? [] : extractLinks(markdown)) {
      if (isExternal(link.target)) continue;
      const [rawPath = '', rawFragment] = link.target.split('#', 2);
      const targetPath = decode(rawPath);
      const resolved = targetPath === '' ? file : targetPath.startsWith('/')
        ? path.posix.normalize(targetPath.slice(1))
        : path.posix.normalize(path.posix.join(path.posix.dirname(file), targetPath));
      if (resolved.startsWith('..')) {
        problems.push({ file, line: link.line, message: `link leaves the repository: ${link.target}` });
        continue;
      }
      const absolute = path.join(root, resolved);
      if (!existsSync(absolute)) {
        problems.push({ file, line: link.line, message: `broken link: ${link.target}` });
        continue;
      }
      if (rawFragment && resolved.endsWith('.md') && statSync(absolute).isFile()) {
        const fragment = decode(rawFragment).toLowerCase();
        if (!anchorsOf(resolved).has(fragment)) problems.push({ file, line: link.line, message: `missing anchor #${rawFragment} in ${resolved}` });
      }
    }
    for (const problem of checkTables(markdown)) problems.push({ file, ...problem });
  }

  const adrFiles = files.filter((file) => /^docs\/adr\/[^/]+\.md$/.test(file));
  if (adrFiles.length > 0) {
    const adrs = new Map(adrFiles.map((file) => [path.posix.basename(file), read(file)]));
    for (const problem of checkAdrs(adrs, adrs.get('README.md'))) problems.push({ ...problem, file: `docs/adr/${problem.file}` });
  }

  const response = 'docs/roadmap-review-response.md';
  if (files.includes(response)) {
    const ids = reviewFindingIds(read(response));
    const expected = options.expectedFindings ?? expectedFindingIds();
    for (const id of expected.filter((id) => !ids.includes(id))) {
      problems.push({ file: response, line: 1, message: `review finding ${id} has no row in the review response` });
    }
    for (const id of ids.filter((id) => !expected.includes(id))) {
      problems.push({ file: response, line: 1, message: `unknown review finding ${id}: not one of the ${expected.length} expected IDs` });
    }
    const corpus = [...files.filter((file) => file === 'docs/roadmap.md' || adrFiles.includes(file))].map(read).join('\n');
    for (const id of missingFindings(expected, corpus)) {
      problems.push({ file: response, line: 1, message: `review finding ${id} appears neither in docs/roadmap.md nor in an ADR` });
    }
  }
  return problems;
}

/** Tracked and untracked-but-not-ignored Markdown files, repo-relative with forward slashes. */
export function listMarkdown(root: string): string[] {
  try {
    const output = execFileSync('git', ['ls-files', '-z', '--cached', '--others', '--exclude-standard', '--', '*.md', '*.mdx'], { cwd: root, encoding: 'utf8', stdio: 'pipe' });
    return [...new Set(output.split('\0').filter(Boolean))].filter((file) => existsSync(path.join(root, file))).sort();
  } catch {
    const found: string[] = [];
    const walk = (directory: string) => {
      for (const entry of readdirSync(path.join(root, directory), { withFileTypes: true })) {
        // Match the build outputs excluded by .gitignore even in an exported tree without Git.
        if (entry.name.startsWith('.') || (entry.isDirectory() && ['node_modules', 'dist', 'cdk.out', 'playwright-report', 'test-results'].includes(entry.name))) continue;
        const relative = directory ? `${directory}/${entry.name}` : entry.name;
        if (entry.isDirectory()) walk(relative);
        else if (entry.isFile() && /\.mdx?$/.test(entry.name)) found.push(relative);
      }
    };
    walk('');
    return found.sort();
  }
}

function main(argv: string[]): number {
  const rootFlag = argv.indexOf('--root');
  const root = path.resolve(rootFlag >= 0 ? argv[rootFlag + 1] ?? '.' : path.join(path.dirname(fileURLToPath(import.meta.url)), '..'));
  const onlyFlag = argv.indexOf('--only');
  const only = onlyFlag >= 0 ? argv[onlyFlag + 1] : undefined;
  if (onlyFlag >= 0 && only !== 'sensitive') {
    process.stderr.write(`unknown --only value: ${only ?? '(none)'} (expected "sensitive")\n`);
    return 2;
  }
  const files = listMarkdown(root);
  const problems = only === 'sensitive' ? runSensitiveChecks(root, files) : runChecks(root, files);
  for (const problem of problems) process.stdout.write(`${problem.file}:${problem.line}: ${problem.message}\n`);
  process.stdout.write(`${files.length} Markdown files checked${only ? ` (${only} only)` : ''}, ${problems.length} problem(s).\n`);
  return problems.length === 0 ? 0 : 1;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) process.exitCode = main(process.argv.slice(2));
