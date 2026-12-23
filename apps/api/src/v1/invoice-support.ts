/** Build-time public documentation model. Never use a hypothetical capability as a request authorization. */
import { agentRestricted } from '@openfatture/domain/access';
import { tipoDocumentoList } from '@openfatture/domain/codes';
import { DOCUMENT_TYPES_BY_TYPE, invoiceDocumentTypes, operationDocumentTypes } from '@openfatture/domain/invoice';
import { AUTHZ_RULES, authorize, type Action } from './authz.js';

export const roles = ['owner', 'admin', 'member', 'approver', 'accountant', 'viewer'] as const;
export const modes = ['test', 'live'] as const;
const access = {
  read: 'invoices.read', write: 'drafts.write', issue: 'invoices.finalize', send: 'invoices.send',
  history: 'exports.read', note: 'invoices.notes', compare: 'invoice_submissions.preview', customer: 'customers.read',
} as const satisfies Record<string, Action>;
type Grant = keyof typeof access;
type Mode = typeof modes[number];
interface Model {
  id: string;
  operation: string;
  documents?: readonly string[];
  regime?: 'RF01';
  requires: readonly Grant[];
  liveExtra?: Grant;
  acceptsCustomer?: boolean;
  activation?: boolean;
  direct?: boolean;
}

// One route can serve different workflows, e.g. the first live download also marks the XML as exported.
export const definitions: readonly Model[] = [
  { id: 'preview', operation: 'previewInvoice', requires: ['read'], acceptsCustomer: true },
  { id: 'validate', operation: 'validateInvoice', requires: ['read'], acceptsCustomer: true },
  { id: 'create', operation: 'createInvoice', documents: DOCUMENT_TYPES_BY_TYPE.invoice, requires: ['write'], acceptsCustomer: true },
  { id: 'credit', operation: 'createCreditNote', documents: ['TD04'], requires: ['write', 'note'] },
  { id: 'historicalCredit', operation: 'createHistoricalCreditNote', documents: ['TD04'], regime: 'RF01', requires: ['history', 'read', 'write', 'note'] },
  { id: 'updateHistoricalCredit', operation: 'updateInvoice', documents: ['TD04'], regime: 'RF01', requires: ['history', 'read', 'write', 'note'] },
  { id: 'debit', operation: 'createDebitNote', documents: ['TD05'], requires: ['write', 'note'] },
  { id: 'update', operation: 'updateInvoice', documents: DOCUMENT_TYPES_BY_TYPE.invoice, requires: ['write'], acceptsCustomer: true },
  { id: 'updateNote', operation: 'updateInvoice', documents: ['TD04', 'TD05'], requires: ['write', 'note'] },
  { id: 'proforma', operation: 'retrieveInvoiceProforma', requires: ['read'] },
  { id: 'finalize', operation: 'finalizeInvoice', requires: ['issue'], activation: true },
  { id: 'send', operation: 'sendInvoice', requires: ['send'], activation: true, direct: true },
  { id: 'finalizeSend', operation: 'sendInvoice', requires: ['issue', 'send'], activation: true, direct: true },
  { id: 'read', operation: 'retrieveInvoice', requires: ['read'] },
  { id: 'transmissions', operation: 'listInvoiceTransmissions', requires: ['read'] },
  { id: 'firstXml', operation: 'retrieveInvoiceXml', requires: ['read'], liveExtra: 'issue' },
  { id: 'xml', operation: 'retrieveInvoiceXml', requires: ['read'] },
  { id: 'pdf', operation: 'retrieveInvoicePdf', requires: ['read'] },
  { id: 'reopen', operation: 'reopenInvoice', requires: ['issue'] },
  { id: 'void', operation: 'voidInvoice', requires: ['issue'] },
  { id: 'compare', operation: 'previewInvoiceSubmission', documents: ['TD01'], requires: ['read', 'compare'] },
];

function permissions(spec: Model, mode: Mode) {
  const required = [...spec.requires, ...(mode === 'live' && spec.liveExtra ? [spec.liveExtra] : [])];
  const actions = required.map(name => access[name]);
  const context = { approval_required: false };
  const rolesAllowed = roles.filter(role => actions.every(action => authorize({ kind: 'person', role, mode }, action, context).allowed));
  const groups = actions.map(action => [...AUTHZ_RULES[action].keys.scopes]);
  const agentScopes = groups.flat().filter(scope => !agentRestricted(scope));
  const agent = actions.every(action => {
    const result = authorize({ kind: 'key', mode, owner: 'company', agent: true, scopes: agentScopes }, action, context);
    return result.allowed && !result.approval;
  });
  return {
    roles: rolesAllowed, all_of_any_scope: groups, agent, activation: mode === 'live' && !!spec.activation,
    direct_binding: mode === 'live' && !!spec.direct,
    extra_if_saved_customer: spec.acceptsCustomer ? [...AUTHZ_RULES[access.customer].keys.scopes] : [],
  };
}

export function supportModel() {
  const ids = new Set(definitions.map(item => item.id));
  if (ids.size !== definitions.length) throw new Error('Duplicate invoice scenario');
  return {
    modes, company_roles: roles,
    documents: tipoDocumentoList.entries.map(({ code, label }) => ({ code, label })),
    regimes: { RF01: invoiceDocumentTypes, RF19: invoiceDocumentTypes, RF11: operationDocumentTypes, RF18: operationDocumentTypes },
    actions: definitions.map(spec => ({
      ...(spec.regime ? { regime: spec.regime } : {}), id: spec.id, operation: spec.operation, documents: spec.documents ?? invoiceDocumentTypes,
      test: permissions(spec, 'test'), live: permissions(spec, 'live'),
    })),
  };
}
