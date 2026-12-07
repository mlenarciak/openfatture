/**
 * The legal pages (plan §2.1.1, §5.6, PR-24): the privacy notice, the terms of service, the DPA and the cookie notice,
 * in Italian and English. Their text lives in the repository's legal/ directory as `<document>.<locale>.md`, served
 * as plain files at `/legal/<version>/…` (vite.config.ts); legal/legal.json holds each version, whether a lawyer has reviewed
 * it, and the controller's identity that fills the `{{controller.*}}` placeholders.
 */
import legal from '../../../../../legal/legal.json';
import type { Locale } from '@/i18n';

export const LEGAL_PATHS = { privacy: '/privacy', terms: '/termini', dpa: '/dpa', cookie: '/cookie' } as const;
export type LegalDocument = keyof typeof LEGAL_PATHS;
export const LEGAL_DOCUMENTS = Object.keys(LEGAL_PATHS) as LegalDocument[];
export type ControllerField = keyof typeof legal.controller;

/** The legal document a path shows, if any (`/privacy`, `/termini`, `/dpa`, `/cookie`, with or without a final slash). */
export function legalDocumentAt(pathname: string): LegalDocument | undefined {
  const path = pathname.length > 1 ? pathname.replace(/\/$/, '') : pathname;
  return LEGAL_DOCUMENTS.find(document => LEGAL_PATHS[document] === path);
}

export const legalInfo = (document: LegalDocument): { version: string; reviewed: boolean } => legal.documents[document];
/** The text of the version the page shows: a version keeps its text (legal/README.md), so the path binds the two. */
export const legalTextUrl = (document: LegalDocument, locale: Locale) => `/legal/${legal.documents[document].version}/${document}.${locale}.md`;

/** The controller's value in `locale`, or undefined while it is still a placeholder (roadmap §9.3 Q-10). */
export function controllerValue(field: string, locale: Locale, controller: Record<string, unknown> = legal.controller): string | undefined {
  const value = Object.hasOwn(controller, field) ? controller[field] : undefined;
  const text = typeof value === 'string' ? value : value && typeof value === 'object' ? (value as Record<string, unknown>)[locale] : undefined;
  return typeof text === 'string' && text.trim() ? text : undefined;
}

/**
 * What a sign-up page sends in Cognito `SignUp` `ClientMetadata` with the user's acceptance (PR-30): the terms and the
 * privacy notice from one control, and the specific approval of the terms' onerous clauses (terms §15) only from its
 * own, separate control (`onerousClausesApproval`). The pre-sign-up trigger refuses a sign-up without all three and
 * records them (apps/api/src/identity/pre-sign-up.ts).
 */
export function signUpConsentMetadata(): { terms_version: string; privacy_version: string } {
  return { terms_version: legal.documents.terms.version, privacy_version: legal.documents.privacy.version };
}
/** The separate approval of the terms' onerous clauses: the terms version, sent only once its control is checked. */
export function onerousClausesApproval(): { onerous_clauses_version: string } {
  return { onerous_clauses_version: legal.documents.terms.version };
}
