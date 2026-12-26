/** Build-time release index. The earlier operation signatures come from the deployed YAML, not a second API specification. */
import { createHash } from 'node:crypto';
import { operations, operationHref, version, yaml } from './api-contract';
import baseline from './api-2026-12-23.json';

type Previous = keyof typeof baseline.operations;
type Review = { en: string; it: string; ids: Previous[]; fields: string[] };
const changes: Record<string, Review> = {
  identity: {
    en: 'Application grant, additional scopes and timed access', it: 'Delega applicativa, nuovi permessi e accesso a termine',
    ids: ['retrieveMe'], fields: ['credential.installation', 'access_expires_at', 'scopes'],
  },
  grants: {
    en: 'Additional scopes and timed access', it: 'Nuovi permessi e accesso a termine',
    ids: ['listAccessEvents', 'listMembers', 'updateMember', 'listInvitations', 'inviteMember', 'listMyInvitations'],
    fields: ['scopes', 'access_expires_at'],
  },
  access_history: {
    en: 'Previous expiration date', it: 'Scadenza precedente', ids: ['listAccessEvents'], fields: ['previous_access_expires_at'],
  },
  keys: {
    en: 'Application grant and expanded scopes', it: 'Delega applicativa e nuovi permessi',
    ids: ['listApiKeys', 'createApiKey', 'retrieveApiKey', 'rollApiKey'], fields: ['installation', 'scopes', 'grantable_scopes'],
  },
  series: {
    en: 'Numbering authority and opening state', it: 'Responsabile della numerazione e stato di apertura',
    ids: ['listNumberingSeries', 'createNumberingSeries'], fields: ['numbering_authority', 'opening_state', 'opening_id'],
  },
  external: {
    en: 'External writer confirmation in test only', it: 'Conferma del gestionale esterno solo in test',
    ids: ['createNumberingSeries'], fields: ['confirm_external_writer'],
  },
  idempotency: {
    en: 'Optional idempotency key and replay indicator', it: 'Chiave di idempotenza facoltativa e indicatore di ripetizione',
    ids: ['createInvoice', 'createCreditNote', 'createDebitNote', 'finalizeInvoice', 'sendInvoice'],
    fields: ['Idempotency-Key', 'Idempotent-Replayed'],
  },
  adjustments: {
    en: 'Line references on the original', it: 'Riferimenti alle righe del documento originale',
    ids: ['createCreditNote', 'createDebitNote'], fields: ['origin_lines'],
  },
  origins: {
    en: 'Invoice source links', it: 'Collegamenti ai documenti di origine',
    ids: ['createInvoice', 'listInvoices', 'retrieveInvoice', 'updateInvoice', 'createCreditNote', 'createDebitNote',
      'finalizeInvoice', 'reopenInvoice', 'voidInvoice'],
    fields: ['origin_deliveries', 'origin_import', 'origin_lines', 'origin_quote', 'origin_recurrence'],
  },
  delivery: {
    en: 'Delivery note references', it: 'Riferimenti ai DDT',
    ids: ['renderFatturapa', 'previewInvoice'], fields: ['references.delivery_notes'],
  },
  evidence: {
    en: 'Evidence for each attempt', it: 'Prove di ogni tentativo',
    ids: ['listInvoiceTransmissions'], fields: ['evidence'],
  },
  artifact: {
    en: 'Shared file-type header also recognises quotes and delivery notes',
    it: 'L’intestazione condivisa per i file riconosce anche preventivi e DDT',
    ids: ['retrieveInvoicePdf', 'retrieveInvoiceXml', 'retrieveInvoiceProforma'], fields: ['OpenFatture-Artifact'],
  },
};

const signatures: Record<string, string> = baseline.operations;
const byId = new Map(operations.map(value => [value.id, value]));
if (byId.size !== operations.length || version !== baseline.version) throw new Error('Review the API version and operation IDs in the change log.');
for (const [id, signature] of Object.entries(signatures)) {
  const operation = byId.get(id);
  if (!operation || operation.method + ' ' + operation.path !== signature) {
    throw new Error('Review the removed or moved API operation in the change log: ' + id);
  }
}
export const records = operations.map(op => {
  const notes = Object.entries(changes).filter(([, value]) => value.ids.some(id => op.id === id));
  const trace = op.parameters.some(p => p.in === 'header' && p.name === 'OpenFatture-Trace');
  const kind = !Object.hasOwn(signatures, op.id) ? 'added' : notes.length ? 'extended' : 'retained';
  return {
    id: op.id, method: op.method, path: op.path, group: op.group, title: op.title,
    kind, accepts_trace_header: trace, scopes: op['x-openfatture-scopes'] ?? [],
    fields: [...new Set(notes.flatMap(([, value]) => value.fields))],
    changes: notes.map(([key, { en, it }]) => ({ key, en, it })),
    href: { it: operationHref('it', op), en: operationHref('en', op) },
  };
});

export const kinds = {
  added: { en: 'New operations', it: 'Nuove operazioni' },
  extended: { en: 'Existing operations with specific changes', it: 'Operazioni esistenti con modifiche specifiche' },
  retained: { en: 'Other existing operations', it: 'Altre operazioni esistenti' },
};
export const manifest = {
  object: 'api_changelog.v1',
  baseline: { date: baseline.date, version: baseline.version, sha256: baseline.sha256, operations: Object.keys(signatures).length },
  current: { version, sha256: createHash('sha256').update(yaml).digest('hex'), operations: records.length, source: '/docs/openapi.v1.yaml' },
  counts: {
    added: records.filter(r => r.kind === 'added').length, extended: records.filter(r => r.kind === 'extended').length,
    retained: records.filter(r => r.kind === 'retained').length, trace_header: records.filter(r => r.accepts_trace_header).length,
  },
  common: ['x-openfatture-testing', 'OpenFatture-Trace'],
  operations: records,
};
