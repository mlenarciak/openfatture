/**
 * openfatture/no-raw-storage-keys: storage keys and tenant scopes are made only in apps/api/src/repo and
 * packages/storage (plan §5.1, PR-14). Elsewhere in the API it reports:
 * - a scan: `ScanCommand`, `paginateScan`, and the PartiQL commands, which scan when a statement has no key condition;
 * - a key literal: a string or a template containing a key prefix as a word (`'CMP#'`, `` `INV#${id}` ``, `` `${x}#INV#` ``);
 * - a key attribute written in an object literal (`{ pk: … }`, `{ ['sk']: … }`) or assigned (`key.pk = …`), the
 *   reserved `gsi1*`/`gsi2*` included;
 * - raw table access: importing, re-exporting or requiring a DynamoDB client or store (`@aws-sdk/*-dynamodb*`,
 *   `aws-sdk`, `@openfatture/storage/dynamo`), an `import()` of a computed module name, or reaching a store through
 *   `kv` (`x.kv`, `x['kv']`, `const { kv } = x`);
 * - a tenant scope made outside the authentication module: importing or calling `tenantScope`/`accountScope` (aliases
 *   and namespace calls included) or asserting a `TenantScope`/`AccountScope` type, unless the file's configuration
 *   sets `allowScopeConstruction`.
 * A lint rule is a guard rail, not a sandbox: review still catches keys assembled in roundabout ways.
 */
const SCANS = new Set(['ScanCommand', 'paginateScan', 'ExecuteStatementCommand', 'BatchExecuteStatementCommand', 'ExecuteTransactionCommand']);
const KEY_LITERAL = /(?:^|[^A-Za-z0-9_])[A-Z][A-Z0-9_]*#/;
const KEY_ATTRIBUTES = new Set(['pk', 'sk', 'gsi1pk', 'gsi1sk', 'gsi2pk', 'gsi2sk']);
const DIRECT_MODULE = /^(?:@aws-sdk\/(?:client|lib|util)-dynamodb(?:-streams)?|aws-sdk|@openfatture\/storage\/dynamo(?:-local)?)(?:\/|$)/;
const SCOPE_CONSTRUCTORS = new Set(['tenantScope', 'accountScope']);
const SCOPE_TYPES = new Set(['TenantScope', 'AccountScope']);

/** The static text of a module specifier: a string, or a template whose leading text is known. */
const specifier = node => node?.type === 'Literal' && typeof node.value === 'string' ? node.value : node?.type === 'TemplateLiteral' ? node.quasis[0]?.value.cooked ?? '' : undefined;
const propertyName = node => node.type === 'Identifier' && !node.computed ? node.name : node.type === 'Literal' ? String(node.value) : node.type === 'TemplateLiteral' && node.expressions.length === 0 ? node.quasis[0]?.value.cooked : undefined;

/** @type {import('eslint').Rule.RuleModule} */
export default {
  meta: {
    type: 'problem',
    docs: { description: 'Storage keys and tenant scopes are made in apps/api/src/repo only; no scans anywhere.' },
    schema: [{ type: 'object', properties: { allowScopeConstruction: { type: 'boolean' } }, additionalProperties: false }],
    messages: {
      scan: '{{name}} can scan the table: query a key or an index through apps/api/src/repo instead.',
      keyLiteral: 'Key literal "{{text}}": compose keys with the builders in apps/api/src/repo/keys.ts.',
      keyAttribute: 'Key attribute "{{name}}" written outside apps/api/src/repo: build items and keys there.',
      directAccess: '"{{name}}" gives raw table access: go through the repository (apps/api/src/repo), which takes a tenant scope.',
      scope: '{{name}} makes a tenant scope: only the authentication module may, from a verified credential (plan §5.1).',
    },
  },
  create(context) {
    const allowScope = context.options[0]?.allowScopeConstruction === true;
    const literal = (node, text) => { const found = KEY_LITERAL.exec(text); if (found) context.report({ node, messageId: 'keyLiteral', data: { text: text.slice(found.index, found.index + 30) } }); };
    const direct = (node, source) => { const name = specifier(source); if (name !== undefined && DIRECT_MODULE.test(name)) context.report({ node, messageId: 'directAccess', data: { name } }); };
    const attribute = (node, name) => { if (name && KEY_ATTRIBUTES.has(name)) context.report({ node, messageId: 'keyAttribute', data: { name } }); };
    const scope = (node, name) => { if (!allowScope) context.report({ node, messageId: 'scope', data: { name } }); };
    const assertsScope = node => { const type = node.typeAnnotation; if (type?.type === 'TSTypeReference' && type.typeName.type === 'Identifier' && SCOPE_TYPES.has(type.typeName.name)) scope(node, `A ${type.typeName.name} assertion`); };
    return {
      Identifier(node) {
        if (SCANS.has(node.name) && !(node.parent?.type === 'ImportSpecifier' && node.parent.local === node && node.parent.imported !== node)) context.report({ node, messageId: 'scan', data: { name: node.name } });
      },
      Literal(node) { if (typeof node.value === 'string' && !['ImportDeclaration', 'ExportNamedDeclaration', 'ExportAllDeclaration', 'ImportExpression', 'TSExternalModuleReference'].includes(node.parent?.type)) literal(node, node.value); },
      TemplateLiteral(node) { for (const quasi of node.quasis) literal(quasi, quasi.value.cooked ?? ''); },
      Property(node) {
        if (node.parent?.type === 'ObjectExpression') attribute(node, propertyName(node.key));
        if (node.parent?.type === 'ObjectPattern' && propertyName(node.key) === 'kv') context.report({ node, messageId: 'directAccess', data: { name: 'kv' } });
      },
      AssignmentExpression(node) { if (node.left.type === 'MemberExpression') attribute(node, node.left.computed ? propertyName(node.left.property) : node.left.property.name); },
      MemberExpression(node) {
        const name = node.computed ? propertyName(node.property) : node.property.name;
        if (name === 'kv') context.report({ node, messageId: 'directAccess', data: { name: '.kv' } });
        if (SCOPE_CONSTRUCTORS.has(name)) scope(node, name);
      },
      ImportDeclaration(node) {
        direct(node, node.source);
        for (const specifier of node.specifiers) if (specifier.type === 'ImportSpecifier' && SCOPE_CONSTRUCTORS.has(propertyName(specifier.imported))) scope(specifier, propertyName(specifier.imported));
      },
      TSAsExpression: assertsScope,
      TSTypeAssertion: assertsScope,
      TSSatisfiesExpression: assertsScope,
      ExportNamedDeclaration(node) { if (node.source) direct(node, node.source); },
      ExportAllDeclaration(node) { direct(node, node.source); },
      ImportExpression(node) {
        if (specifier(node.source) === undefined || (node.source.type === 'TemplateLiteral' && node.source.expressions.length)) context.report({ node, messageId: 'directAccess', data: { name: 'import() of a computed module' } });
        else direct(node, node.source);
      },
      TSImportEqualsDeclaration(node) { if (node.moduleReference.type === 'TSExternalModuleReference') direct(node, node.moduleReference.expression); },
      CallExpression(node) {
        const callee = node.callee.type === 'Identifier' ? node.callee.name : undefined;
        if (callee === 'require') direct(node, node.arguments[0]);
        if (callee && SCOPE_CONSTRUCTORS.has(callee)) scope(node, `${callee}()`);
      },
    };
  },
};
