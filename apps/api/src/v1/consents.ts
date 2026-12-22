import type { FastifyInstance, FastifyRequest } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import legal from '../../../../legal/legal.json' with { type: 'json' };
import type { IpHasher } from '../consent-ip.js';
import { CONSENT_DOCUMENTS, LEGAL_VERSION, type ConsentDocument, type ConsentRecord, type ConsentStore } from '../repo/consents.js';
import { fill, type Locale } from './errors/catalog.js';
import { ProblemError } from './errors/problem.js';
import { json, problemResponses } from './schemas.js';

/**
 * The versions in force: the dates in legal/legal.json, published with the web app's legal pages (PR-24). The onerous
 * clauses are part of the terms, so their specific approval is asked again with every terms version.
 */
export const CURRENT_LEGAL_VERSIONS: Readonly<Record<ConsentDocument, string>> = {
  terms: legal.documents.terms.version, privacy: legal.documents.privacy.version, onerous_clauses: legal.documents.terms.version,
};

export interface ConsentOptions { consents: ConsentStore; ipHash: IpHasher; now: () => Date }

const version = (what: string) => z.string().regex(LEGAL_VERSION).describe(`${what}: its \`current_version\` (a YYYY-MM-DD date). Any other version is refused with \`legal_version_outdated\`.`);
export const consentRequestSchema = z.strictObject({
  terms_version: version('The version of the terms of service the user accepts').optional(),
  privacy_version: version('The version of the privacy notice the user confirms they have read').optional(),
  onerous_clauses_version: version('The version of the terms whose onerous clauses (arts. 1341-1342 c.c., terms §15) the user specifically approves, with an action separate from accepting the terms').optional(),
}).refine(body => body.terms_version !== undefined || body.privacy_version !== undefined || body.onerous_clauses_version !== undefined, { message: 'at_least_one_version' }).meta({
  id: 'ConsentRequest',
  description: 'The legal texts the signed-in user accepts, by version: at least one of `terms_version`, `privacy_version` and `onerous_clauses_version`.',
  anyOf: [{ required: ['terms_version'] }, { required: ['privacy_version'] }, { required: ['onerous_clauses_version'] }],
  examples: [{ terms_version: '2026-12-07', privacy_version: '2026-12-07', onerous_clauses_version: '2026-12-07' }],
});

export const consentStatusSchema = z.object({
  object: z.literal('consent_status'),
  documents: z.array(z.object({
    document: z.enum(CONSENT_DOCUMENTS).describe('`terms`: the terms of service (with the DPA, their annex); `privacy`: the privacy notice; `onerous_clauses`: the specific approval of the terms\' onerous clauses (arts. 1341-1342 c.c.), asked again with every terms version.'),
    current_version: z.string().describe('The version in force: a `YYYY-MM-DD` date, no later than the day its text went live.'),
    accepted_version: z.string().nullable().describe('The current version when the user accepted it, otherwise the latest version they accepted; null when none.'),
    accepted_at: z.iso.datetime().nullable().describe('When the user accepted `accepted_version`.'),
    up_to_date: z.boolean().describe('True when the user accepted the current version.'),
  })),
  action_required: z.boolean().describe('True when a current version is not accepted yet: show the text and record the acceptance with `POST /v1/me/consents`.'),
}).meta({
  id: 'ConsentStatus',
  description: 'Which versions of the terms of service and of the privacy notice the signed-in user has accepted, and for which terms version they specifically approved the onerous clauses (arts. 1341-1342 c.c.).',
  examples: [{
    object: 'consent_status', action_required: true, documents: [
      { document: 'terms', current_version: '2026-12-07', accepted_version: '2026-12-07', accepted_at: '2026-12-07T10:15:00.000Z', up_to_date: true },
      { document: 'privacy', current_version: '2027-02-01', accepted_version: '2026-12-07', accepted_at: '2026-12-07T10:15:00.000Z', up_to_date: false },
      { document: 'onerous_clauses', current_version: '2026-12-07', accepted_version: '2026-12-07', accepted_at: '2026-12-07T10:15:00.000Z', up_to_date: true },
    ],
  }],
});

/**
 * Per document: the current version when it is recorded, else the latest recorded one. A record counts by its version:
 * a version is dated no later than the day it goes live (the deploy refuses a later date, infra/src/legal.ts), and a
 * sign-up cannot declare one dated after its day. One declared between a version's date and its deploy counts once
 * that version is live, which is why a version is deployed on its date (legal/README.md). A record whose time the
 * response could not carry still counts, with no time: it cannot be recorded again (the first acceptance is kept).
 */
/** `value` as the response's ISO instant, or null when it is not one (a record written outside this API). */
function servedInstant(value: unknown): string | null {
  if (!z.iso.datetime({ offset: true }).safeParse(value).success) return null;
  const instant = new Date(value as string).toISOString();
  return z.iso.datetime().safeParse(instant).success ? instant : null;
}

export function consentStatus(records: readonly ConsentRecord[], current: Readonly<Record<ConsentDocument, string>> = CURRENT_LEGAL_VERSIONS): z.output<typeof consentStatusSchema> {
  const documents = CONSENT_DOCUMENTS.map(document => {
    const own = records.filter(record => record.document === document).sort((a, b) => a.version.localeCompare(b.version));
    const accepted = own.find(record => record.version === current[document]) ?? own.at(-1);
    return { document, current_version: current[document], accepted_version: accepted?.version ?? null, accepted_at: accepted ? servedInstant(accepted.accepted_at) : null, up_to_date: accepted?.version === current[document] };
  });
  return { object: 'consent_status', documents, action_required: documents.some(document => !document.up_to_date) };
}

const NOT_CURRENT: Record<Locale, string> = {
  en: 'This is not the version in force. Show the current text ({version}) to the user and send its version.',
  it: 'Questa non è la versione in vigore. Mostra all’utente il testo attuale ({version}) e invia la sua versione.',
};

/** Acceptance records belong to a person: an API key has no user, so it may neither read nor record them. */
function sessionSubject(request: FastifyRequest): string {
  const principal = request.principal!;
  if (principal.type !== 'session') throw new ProblemError('permission_denied');
  return principal.subject;
}

/**
 * `GET` and `POST /v1/me/consents` (plan §2.1.1, §5.6, PR-24): the signed-in user's acceptance of the terms of service
 * and the privacy notice, and their specific approval of the terms' onerous clauses. Sign-up records the versions the user accepted (the pre-sign-up trigger); when a text
 * changes, the app reads the status here, shows the new version and records its acceptance with the time and a keyed
 * hash of the client IP address. Only the version in force can be accepted, and a version is recorded once.
 */
export function consentRoutes(app: FastifyInstance, options: ConsentOptions) {
  const api = app.withTypeProvider<ZodTypeProvider>();
  const security = [{ session: [] }];
  api.get('/me/consents', {
    schema: {
      operationId: 'retrieveMyConsents', summary: 'Retrieve the legal acceptance status', tags: ['Me'],
      description: 'Which versions of the terms of service and of the privacy notice the signed-in user has accepted, for which terms version they specifically approved the onerous clauses (arts. 1341-1342 c.c.), and whether a newer version needs their acceptance. Session tokens only: an API key has no user and gets `permission_denied`.',
      security, 'x-openfatture-scopes': [],
      response: { 200: json('The acceptance status.', consentStatusSchema), ...problemResponses },
    },
  }, async request => consentStatus(await options.consents.list(sessionSubject(request))));

  api.post('/me/consents', {
    schema: {
      operationId: 'recordMyConsents', summary: 'Record the acceptance of the legal texts', tags: ['Me'],
      description: 'Records that the signed-in user accepted the current terms of service, specifically approved their onerous clauses (a separate action in the client) and/or confirmed reading the current privacy notice, with the time and a keyed hash of the client IP address (never the address). Send only versions in force (`current_version` from GET). Repeating a request changes nothing: the first acceptance of a version is kept. Session tokens only.',
      security, 'x-openfatture-scopes': [],
      body: consentRequestSchema,
      response: { 200: json('The acceptance status after recording.', consentStatusSchema), ...problemResponses },
    },
  }, async request => {
    const subject = sessionSubject(request);
    const accepted = CONSENT_DOCUMENTS.flatMap(document => {
      const given = request.body[`${document}_version`];
      return given === undefined ? [] : [{ document, version: given }];
    });
    const outdated = accepted.filter(({ document, version }) => version !== CURRENT_LEGAL_VERSIONS[document]);
    if (outdated.length) {
      throw new ProblemError('legal_version_outdated', { errors: outdated.map(({ document }) => ({
        pointer: `/${document}_version`, code: 'not_current', detail: fill(NOT_CURRENT[request.locale!], { version: CURRENT_LEGAL_VERSIONS[document] }),
      })) });
    }
    const ip_hash = await options.ipHash(request.ip);
    const accepted_at = options.now().toISOString();
    await options.consents.record(subject, accepted.map(({ document, version }) => ({ document, version, accepted_at, source: 'api', ip_hash })));
    return consentStatus(await options.consents.list(subject));
  });
}
