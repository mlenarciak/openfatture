/**
 * The v1 event types (plan §4.4 "Event types (v1)", ADR-0028). A unit of work commits exactly one of them with its
 * business change; webhook subscriptions (PR-41) and the events API name them. A PR that needs a new type adds it
 * here and to §4.4 in the same change.
 */
export const EVENT_TYPES = [
  'invoice.created', 'invoice.updated', 'invoice.deleted', 'invoice.finalized', 'invoice.reopened', 'invoice.voided',
  'invoice.queued', 'invoice.submitting', 'invoice.submitted', 'invoice.delivered', 'invoice.not_delivered', 'invoice.rejected',
  'invoice.transmission_failed', 'invoice.reconciling', 'invoice.payment_recorded', 'invoice.paid', 'invoice.overdue', 'invoice.credit_noted',
  'foreign_purchase.recorded', 'self_invoice.simulated', 'invoice_submission.simulated',
  'self_invoice.created', 'self_invoice.finalized', 'self_invoice.submitted', 'self_invoice.delivered', 'self_invoice.rejected',
  'app_installation.created', 'app_installation.revoked',
  'received_invoice.created', 'received_invoice.updated', 'received_invoice.reviewed', 'purchase.created', 'purchase.classified',
  'sdi_notification.received', 'transmission_exception.acknowledged', 'customer_notice.recorded', 'customer_notice.withdrawn',
  'customer.created', 'customer.updated', 'customer.deleted',
  'historical_credit.reviewed',
  'preservation.policy', 'preservation.observed',
  'receiving_route.observed',
  'numbering_opening.proposed', 'numbering_opening.approved',
  'numbering_series.created', 'invoice_import.created', 'export.created', 'period_export.created',
  'product.created', 'product.updated', 'product.deleted',
  'receivable.updated', 'payable.updated',
  'communication.prepared', 'communication.observed',
  'recurring_invoice.automation', 'recurring_invoice.held',
  'recurring_invoice.created', 'recurring_invoice.paused', 'recurring_invoice.resumed', 'recurring_invoice.skipped', 'recurring_invoice.cancelled',
  'quote.created', 'quote.decided',
  'delivery_note.created', 'delivery_note.revised', 'delivery_note.cancelled', 'delivery_note.issued', 'delivery_note.dispatched',
  'statement.imported', 'statement.adjusted', 'statement_export.created',
  'collection.held', 'collection.released', 'payment.reversed',
  'collection.created', 'collection.deleted', 'payment.created', 'payment.deleted',
  'company.created', 'company.updated', 'company.readiness_changed', 'company.live_activated', 'company.vat_verification_changed',
  'forfettario.threshold_warning', 'forfettario.threshold_exceeded',
  'stamp_duty.quarter_closed',
  'invitation.created', 'invitation.revoked', 'invitation.declined', 'member.joined', 'member.updated', 'member.removed',
  'api_key.created', 'api_key.rolled', 'api_key.revoked',
  'webhook_endpoint.created', 'webhook_endpoint.updated', 'webhook_endpoint.deleted', 'webhook_endpoint.disabled',
  'webhook_endpoint.test', 'webhook_delivery.replayed', 'webhook_notification.updated',
  'approval.requested', 'approval.decided',
] as const;
export type EventType = typeof EVENT_TYPES[number];

const known: ReadonlySet<string> = new Set(EVENT_TYPES);
export const isEventType = (value: unknown): value is EventType => typeof value === 'string' && known.has(value);
