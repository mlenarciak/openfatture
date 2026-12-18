/**
 * Generates `packages/domain/src/codes/*.ts` from the checksum-pinned FatturaPA XSD and the label
 * sources in `code-lists.source.ts` (plan §3.2, PR-03).
 *
 *   npm run codes:gen     write the files
 *   npm run codes:check   exit 1 if the committed files differ from a fresh generation
 *
 * Both XSDs must match their respective `sources.json` checksums, every
 * enumeration value must have labels, and labels for unknown codes are refused, so the lists are
 * always a 1:1 image of the schema (plus explicitly declared additions of newer schemas).
 */
import { createHash } from 'node:crypto';
import { readFileSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { XMLParser } from 'fast-xml-parser';
import { LISTS, XSD_FILE, XSD_URL, XSD_VERSION, XSD_1_2_4, type ListSource } from './code-lists.source.js';

export const REPO_ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '../../..');
export const CODES_DIR = 'packages/domain/src/codes';

export interface XsdEnumValue { value: string; documentation?: string }

const collapse = (text: string) => text.replace(/\s+/g, ' ').trim();
const textOf = (node: unknown): string | undefined => {
  if (typeof node === 'string') return node;
  if (node && typeof node === 'object' && '#text' in node) return String((node as { '#text': unknown })['#text']);
  return undefined;
};
const asArray = <T>(value: T | T[] | undefined): T[] => (value === undefined ? [] : Array.isArray(value) ? value : [value]);

/** Reads the pinned XSD, verifies its checksum and returns every named enumeration in document order. */
export function readXsdEnumerations(repoRoot = REPO_ROOT, file = XSD_FILE): { sha256: string; enums: Map<string, XsdEnumValue[]> } {
  const bytes = readFileSync(path.join(repoRoot, file));
  const sha256 = createHash('sha256').update(bytes).digest('hex');
  const manifest = JSON.parse(readFileSync(path.join(repoRoot, path.dirname(file), 'sources.json'), 'utf8')) as { sources: { file: string; sha256: string; url: string; reception?: { from: string } }[] };
  const pinned = manifest.sources.find(source => source.file === path.basename(file));
  if (!pinned || pinned.sha256 !== sha256) throw new Error(`${file}: sha256 ${sha256} does not match sources.json`);
  if (file === XSD_1_2_4.file && (pinned.reception?.from !== XSD_1_2_4.effective_from ||
    pinned.url !== XSD_1_2_4.url || sha256 !== XSD_1_2_4.sha256)) throw new Error('XSD 1.2.4 source or date mismatch');
  const parser = new XMLParser({ ignoreAttributes: false, attributeNamePrefix: '@_', trimValues: true, processEntities: true, parseTagValue: false });
  const document = parser.parse(bytes.toString('utf8'));
  const enums = new Map<string, XsdEnumValue[]>();
  const visit = (node: unknown) => {
    if (!node || typeof node !== 'object') return;
    for (const [key, child] of Object.entries(node)) {
      if (key === 'xs:simpleType') {
        for (const type of asArray(child as Record<string, unknown> | Record<string, unknown>[])) {
          const name = type['@_name'];
          const values = asArray((type['xs:restriction'] as Record<string, unknown> | undefined)?.['xs:enumeration'] as Record<string, unknown> | Record<string, unknown>[] | undefined)
            .map(entry => {
              const doc = textOf((entry['xs:annotation'] as Record<string, unknown> | undefined)?.['xs:documentation']);
              return { value: String(entry['@_value']), ...(doc ? { documentation: collapse(doc) } : {}) };
            });
          if (typeof name === 'string' && values.length) enums.set(name, values);
        }
      } else if (typeof child === 'object') asArray(child as object | object[]).forEach(visit);
    }
  };
  visit(document);
  return { sha256, enums };
}

interface Entry { code: string; label: readonly [string, string]; xsd_documentation?: string; updatedText?: string; retired?: NonNullable<ListSource['retired']>[string]; addition?: NonNullable<ListSource['additions']>[number]; note?: readonly [string, string] }

function entriesFor(list: ListSource, enums: Map<string, XsdEnumValue[]>, next: Map<string, XsdEnumValue[]>): Entry[] {
  const fail = (message: string): never => { throw new Error(`${list.id}: ${message}`); };
  let base: XsdEnumValue[];
  if (list.xsdType) {
    base = enums.get(list.xsdType) ?? fail(`XSD has no enumeration ${list.xsdType}`);
  } else {
    if (!list.codePattern) fail('a specification-only list needs codePattern');
    base = Object.keys(list.labels).map(value => ({ value }));
    for (const { value } of base) if (!list.codePattern!.pattern.test(value)) fail(`${value} does not fit ${list.codePattern!.xsdType}`);
  }
  const xsdCodes = new Set(base.map(entry => entry.value));
  const additions = list.additions ?? [];
  for (const addition of additions) if (xsdCodes.has(addition.code)) fail(`${addition.code} is now in the vendored XSD: remove it from additions`);
  const known = new Set([...xsdCodes, ...additions.map(addition => addition.code)]);
  for (const code of Object.keys(list.labels)) if (!known.has(code)) fail(`label for unknown code ${code}`);
  for (const code of Object.keys(list.retired ?? {})) if (!xsdCodes.has(code)) fail(`retired code ${code} is not in the XSD`);
  for (const code of Object.keys(list.notes ?? {})) if (!known.has(code)) fail(`note for unknown code ${code}`);
  const updated = new Map<string, string>();
  if (list.xsdType) {
    const current = next.get(list.xsdType) ?? fail(`XSD 1.2.4 has no enumeration ${list.xsdType}`);
    const byCode = new Map(current.map(item => [item.value, item.documentation]));
    if (known.size !== byCode.size || [...known].some(code => !byCode.has(code))) fail('XSD 1.2.4 codes differ from the declared list');
    for (const addition of additions) {
      if (addition.xsd_documentation !== byCode.get(addition.code) || addition.available_from !== XSD_1_2_4.effective_from ||
        addition.xsd_version_added !== XSD_1_2_4.version || addition.source_url !== XSD_1_2_4.url || addition.sha256 !== XSD_1_2_4.sha256)
        fail(`unverified XSD addition ${addition.code}`);
    }
    for (const { value, documentation } of base) {
      const newer = byCode.get(value);
      if (newer && newer !== documentation) updated.set(value, newer);
    }
  }
  const fromXsd = base.map(({ value, documentation }) => ({
    code: value,
    label: list.labels[value] ?? fail(`missing labels for ${value}`),
    ...(documentation ? { xsd_documentation: documentation } : {}),
    ...(updated.has(value) ? { updatedText: updated.get(value)! } : {}),
    ...(list.retired?.[value] ? { retired: list.retired[value] } : {}),
    ...(list.notes?.[value] ? { note: list.notes[value] } : {}),
  }));
  const added = additions.map(addition => ({ code: addition.code, label: addition.label, xsd_documentation: addition.xsd_documentation, addition, ...(addition.note ? { note: addition.note } : {}) }));
  return [...fromXsd, ...added];
}

const q = (value: string) => JSON.stringify(value);
const text = ([it, en]: readonly [string, string]) => `{ it: ${q(it)}, en: ${q(en)} }`;

function renderEntry(entry: Entry): string {
  const fields = [`code: ${q(entry.code)}`, `label: ${text(entry.label)}`];
  if (entry.xsd_documentation) fields.push(`xsd_documentation: ${q(entry.xsd_documentation)}`);
  if (entry.updatedText) fields.push(`xsd_updates: [{ version: ${q(XSD_1_2_4.version)}, effective_from: ${q(XSD_1_2_4.effective_from)}, documentation: ${q(entry.updatedText)} }]`);
  fields.push(`status: ${q(entry.retired ? 'retired' : 'active')}`);
  if (entry.retired) {
    const r = entry.retired;
    fields.push(`retired: { since: ${q(r.since)}, reason: ${text(r.reason)}${r.sdi_error ? `, sdi_error: ${q(r.sdi_error)}` : ''}, source_url: ${q(r.source_url)} }`);
  }
  if (entry.addition) {
    const a = entry.addition;
    fields.push(`available_from: ${q(a.available_from)}`, `xsd_version_added: ${q(a.xsd_version_added)}`);
    if (a.restricted_to) fields.push(`restricted_to: ${q(a.restricted_to)}`);
  }
  if (entry.note) fields.push(`note: ${text(entry.note)}`);
  return `    { ${fields.join(', ')} },`;
}

function renderList(list: ListSource, entries: Entry[], sha256: string): string {
  const all = entries.map(entry => entry.code);
  // The default issuable set needs no context: retired codes and the declared additions of newer
  // schemas (date-gated, possibly restricted to one kind of issuer, such as RF21) are left out.
  const issuable = entries.filter(entry => !entry.retired && !entry.addition).map(entry => entry.code);
  const gated = entries.filter(entry => entry.addition).map(entry => entry.code);
  const sources: string[] = [];
  if (list.xsdType) sources.push(`{ kind: "xsd", document: ${q(`FatturaPA XSD ${XSD_VERSION} (FPR12/FPA12)`)}, source_url: ${q(XSD_URL)}, file: ${q(XSD_FILE)}, sha256: ${q(sha256)}, xsd_type: ${q(list.xsdType)} }`);
  if (list.xsdType && entries.some(e => e.updatedText || e.addition)) {
    const xsd = XSD_1_2_4;
    sources.push(`{ kind: "xsd", document: ${q(`FatturaPA XSD ${xsd.version} (FPR12/FPA12)`)}, source_url: ${q(xsd.url)}, file: ${q(xsd.file)}, sha256: ${q(xsd.sha256)}, xsd_type: ${q(list.xsdType)} }`);
  }
  for (const spec of list.specification ?? []) sources.push(`{ kind: "specification", document: ${q(spec.document)}, source_url: ${q(spec.source_url)} }`);
  const origin = list.xsdType ? `${XSD_FILE} (sha256 ${sha256.slice(0, 12)}…), simpleType ${list.xsdType}` : (list.specification ?? []).map(spec => spec.document).join('; ');
  const lines = [
    '// Generated by packages/domain/scripts/gen-codes.ts. Do not edit by hand:',
    '// change packages/domain/scripts/code-lists.source.ts and run `npm run codes:gen`.',
    `// Source: ${origin}.`,
    list.xsdType ? "import { codeEnumSchema, type CodeList } from './code-list.js';" : "import type { CodeList } from './code-list.js';",
    '',
    `/** Every known ${list.typeName} code, retired ones included: use it to read existing documents. */`,
    `export const ${list.name}AllCodes = [${all.map(q).join(', ')}] as const;`,
    `export type ${list.typeName}AnyCode = (typeof ${list.name}AllCodes)[number];`,
    `/**`,
    ` * The ${list.typeName} codes any issuer may use with no further context. Retired codes are left out${gated.length ? ',' : '.'}`,
    ...(gated.length ? [
      ` * and so are the date-gated or restricted codes (${gated.join(', ')}): use \`issuableCodes\` or`,
      ` * \`issuableCodeSchema\` with an \`IssueContext\` for those.`,
    ] : []),
    ...(list.xsdType ? [] : [
      ` * \`TipoDato\` is free text in the XSD: these are the values with a legal meaning, other values stay`,
      ` * valid, so this list has no Zod enum.`,
    ]),
    ` */`,
    `export const ${list.name}Codes = [${issuable.map(q).join(', ')}] as const;`,
    `export type ${list.typeName} = (typeof ${list.name}Codes)[number];`,
    '',
    `export const ${list.name}List: CodeList<${list.typeName}AnyCode> = {`,
    `  id: ${q(list.id)},`,
    `  fatturapa_element: ${q(list.fatturapa_element)},`,
    `  title: ${text(list.title)},`,
    `  sources: [`,
    ...sources.map(source => `    ${source},`),
    `  ],`,
    `  label_confidence: ${q(list.label_confidence)},`,
    ...(list.label_note ? [`  label_note: ${text(list.label_note)},`] : []),
    `  entries: [`,
    ...entries.map(renderEntry),
    `  ],`,
    `};`,
    ...(list.xsdType ? [
      '',
      `/** Zod enum of \`${list.name}Codes\`; issues carry \`code_retired\`, \`code_not_issuable\` or \`invalid_code\` as message. */`,
      `export const ${list.name}Schema = /* @__PURE__ */ codeEnumSchema(${list.name}List, ${list.name}Codes);`,
    ] : []),
    '',
  ];
  return lines.join('\n');
}

function renderIndex(): string {
  return [
    '// Generated by packages/domain/scripts/gen-codes.ts. Do not edit by hand.',
    "export * from './code-list.js';",
    ...LISTS.map(list => `export * from './${list.file}.js';`),
    ...LISTS.map(list => `import { ${list.name}List } from './${list.file}.js';`),
    '',
    '/** Every code list by id (the `{list}` of `GET /v1/meta/codes/{list}`). */',
    'export const codeLists = {',
    ...LISTS.map(list => `  ${list.id}: ${list.name}List,`),
    '} as const;',
    'export type CodeListId = keyof typeof codeLists;',
    '',
  ].join('\n');
}

/** Returns the generated files as a map of repo-relative path → content. */
export function generateCodeFiles(repoRoot = REPO_ROOT): Map<string, string> {
  const { sha256, enums } = readXsdEnumerations(repoRoot);
  const { enums: next } = readXsdEnumerations(repoRoot, XSD_1_2_4.file);
  const files = new Map<string, string>();
  for (const list of LISTS) files.set(`${CODES_DIR}/${list.file}.ts`, renderList(list, entriesFor(list, enums, next), sha256));
  files.set(`${CODES_DIR}/index.ts`, renderIndex());
  return files;
}

/** Repo-relative paths whose committed content differs from a fresh generation. */
export function staleCodeFiles(repoRoot = REPO_ROOT): string[] {
  const stale: string[] = [];
  for (const [file, content] of generateCodeFiles(repoRoot)) {
    let current: string | undefined;
    try { current = readFileSync(path.join(repoRoot, file), 'utf8'); } catch { current = undefined; }
    if (current !== content) stale.push(file);
  }
  return stale;
}

if (process.argv[1] && path.resolve(process.argv[1]) === fileURLToPath(import.meta.url)) {
  if (process.argv.includes('--check')) {
    const stale = staleCodeFiles();
    if (stale.length) {
      console.error(`Code lists are out of date; run \`npm run codes:gen\`:\n${stale.map(file => `  ${file}`).join('\n')}`);
      process.exit(1);
    }
    console.log('Code lists match the pinned XSD and their label sources.');
  } else {
    for (const [file, content] of generateCodeFiles()) writeFileSync(path.join(REPO_ROOT, file), content);
    console.log(`Wrote ${LISTS.length + 1} files to ${CODES_DIR}.`);
  }
}
