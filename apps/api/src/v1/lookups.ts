import type { FastifyInstance } from 'fastify';
import type { ZodTypeProvider } from 'fastify-type-provider-zod';
import { z } from 'zod';
import { EU_VAT_PREFIXES, hasEuCountryPrefix, partitaIvaSchema } from '@openfatture/domain';
import { VIES_SOURCE_URL, ViesRateLimited, type ViesClient } from '../vies.js';
import type { Locale } from './errors/catalog.js';
import { itemDetail, ProblemError } from './errors/problem.js';
import { validationProblem } from './index.js';
import { json, problemResponses } from './schemas.js';

/**
 * `POST /v1/lookups/vat` (plan §2.1.2, §2.1.4 "Smart customer field", §4.5 AP9's VIES helper; PR-28): an advisory EU
 * VIES check of a VAT number, for pre-filling a profile or a customer. Any credential, no company: onboarding uses it
 * before the company exists.
 */
/** The EU member states, and `XI` (Northern Ireland, which VIES covers for goods). */
const COUNTRIES = ['IT', 'XI', ...Object.keys(EU_VAT_PREFIXES)].sort() as [string, ...string[]];
/** Italian VAT numbers are in VIES only once their holder opts in to intra-EU operations (DPR 633/1972 art. 35). */
const INCLUSION_SOURCE = 'https://www.agenziaentrate.gov.it/portale/schede/istanze/inclusione-archivio-vies/scheda-info-partite-iva_intra';
/** `IT` and `XI` and their prefixes, then the domain's rule for the other member states (a French key may itself be letters). */
const hasPrefix = (country: string, compact: string) =>
  (country === 'IT' ? /^IT\d{11}$/.test(compact) : country === 'XI' ? /^XI[0-9A-Z]{2,}$/.test(compact) : hasEuCountryPrefix(country, compact));
const PREFIXES: Readonly<Record<string, readonly string[]>> = { ...EU_VAT_PREFIXES, IT: ['IT'], XI: ['XI'] };

const requestSchema = z.strictObject({
  country: z.enum([...COUNTRIES, 'EL']).optional().describe('The member state (ISO 3166-1 alpha-2; `GR`, or VIES\'s `EL`, for Greece; `XI` for Northern Ireland). Default: the country of the number\'s prefix (`DE123456789`), `IT` for a number without a letter prefix; another letter prefix is `422` (`unsupported_country`: VIES covers only the EU and Northern Ireland).'),
  vat_number: z.string().max(40).describe('The VAT number, with or without its country prefix; spaces are ignored. An Italian one must pass the partita IVA checksum first.'),
}).meta({ id: 'VatLookupRequest', description: 'A VAT number to check in VIES.', examples: [{ country: 'IT', vat_number: '12345678903' }] });
const lookupSchema = z.object({
  object: z.literal('vat_lookup'),
  country: z.string().describe('The member state checked (ISO 3166-1 alpha-2: `GR` for Greece).'), vat_number: z.string().describe('The number as checked, without its country prefix.'),
  result: z.enum(['valid', 'not_found', 'unavailable']).describe('`valid`: VIES knows the number; `not_found`: it does not (see `message`); `unavailable`: VIES or the member state did not answer. Advisory: never block on it.'),
  name: z.string().nullable().describe('The name VIES holds, when the member state discloses it.'),
  address: z.string().nullable().describe('The address VIES holds, lines separated by `\\n`, when the member state discloses it.'),
  message: z.string().nullable().describe('What to tell the user when the result is not `valid` (localised).'),
  checked_at: z.iso.datetime().describe('When VIES answered.'), cached: z.boolean().describe('True when the answer comes from your own lookups of the last 24 hours (cached per API instance).'),
  source_url: z.url(),
}).meta({
  id: 'VatLookup', description: 'The answer of VIES, the EU VAT Information Exchange System.',
  examples: [{ object: 'vat_lookup', country: 'IT', vat_number: '12345678903', result: 'not_found', name: null, address: null, message: 'VIES non ha questa partita IVA. È normale se è stata aperta da pochi giorni; inoltre una partita IVA italiana è in VIES solo dopo l’inclusione nell’archivio VIES, per le operazioni intracomunitarie. Inserisci i dati a mano.', checked_at: '2026-12-07T09:00:00.000Z', cached: false, source_url: VIES_SOURCE_URL }],
});

// Impersonal: the same lookup serves the user's own number (onboarding) and a customer's.
const MESSAGES: Record<'not_found_it' | 'not_found' | 'unavailable', Record<Locale, string>> = {
  not_found_it: {
    it: 'VIES non ha questa partita IVA. È normale se è stata aperta da pochi giorni; inoltre una partita IVA italiana è in VIES solo dopo l’inclusione nell’archivio VIES, per le operazioni intracomunitarie. Inserisci i dati a mano.',
    en: 'VIES has no record of this VAT number. That is normal if it was opened in the last few days; also, an Italian VAT number is in VIES only once it has been included in the VIES archive, for intra-EU operations. Enter the details manually.',
  },
  not_found: { it: 'VIES non ha questa partita IVA. Controlla il numero, oppure inserisci i dati a mano.', en: 'VIES has no record of this VAT number. Check the number, or enter the details manually.' },
  unavailable: { it: 'VIES non risponde in questo momento. Riprova più tardi, oppure inserisci i dati a mano.', en: 'VIES is not answering right now. Try again later, or enter the details manually.' },
};

export function lookupRoutes(app: FastifyInstance, vies: ViesClient) {
  const api = app.withTypeProvider<ZodTypeProvider>();
  api.post('/lookups/vat', {
    schema: {
      operationId: 'lookupVatNumber', summary: 'Check a VAT number in VIES', tags: ['Lookups'], 'x-i18n': { it: { summary: 'Verifica una partita IVA in VIES' } },
      description: `Asks VIES, the EU VAT Information Exchange System, whether it knows a VAT number, and the name and address it holds. Advisory: VIES may be down or have no record (an Italian number is there only once included in the VIES archive for intra-EU operations: ${INCLUSION_SOURCE}), so the user can always type the data. Best effort, per API instance (your requests may reach several): your definite answers are cached for 24 hours (yours only), and each credential may make 10 VIES calls a minute (\`429 rate_limited\` with \`Retry-After\`). Any credential; no company is needed.`,
      security: [{ session: [] }, { api_key: [] }, { api_key_basic: [] }], 'x-openfatture-scopes': [], 'x-openfatture-localised': true, body: requestSchema,
      response: { 200: json('The VIES answer.', lookupSchema), ...problemResponses },
    },
  }, async (request, reply) => {
    const locale = request.locale!;
    reply.header('Content-Language', locale);
    const compact = request.body.vat_number.replace(/\s/g, '').toUpperCase();
    const given = request.body.country === 'EL' ? 'GR' : request.body.country;
    // Without `country`: the country whose prefix the number carries; else the member state of a two-letter code at its
    // start, stripped, so a short or long number is reported at `/vat_number`; else Italy for a number of no letter prefix.
    const byPrefix = given ? undefined : COUNTRIES.find(code => hasPrefix(code, compact));
    const letters = !given && !byPrefix && /^[A-Z]{2}/.test(compact) ? compact.slice(0, 2) : undefined;
    const typed = letters === 'EL' ? 'GR' : letters && COUNTRIES.includes(letters) ? letters : undefined;
    // A letter prefix VIES does not know (`GB…`, `CHE…`) is never read as Italian.
    if (letters && !typed) throw new ProblemError('validation_failed', { errors: [{ pointer: '/vat_number', code: 'unsupported_country', detail: itemDetail('unsupported_country', locale) }] });
    const country = given ?? byPrefix ?? typed ?? 'IT';
    const prefix = country === 'GR' ? 'EL' : country;
    const own = typed ? letters : hasPrefix(country, compact) ? PREFIXES[country]!.find(code => compact.startsWith(code)) : undefined;
    const vat = own ? compact.slice(own.length) : compact;
    if (country === 'IT') {
      const checked = partitaIvaSchema.safeParse(vat);
      if (!checked.success) throw validationProblem(checked.error, locale, request.body, '/vat_number');
    } else if (!/^[0-9A-Z+*]{2,14}$/.test(vat)) throw new ProblemError('validation_failed', { errors: [{ pointer: '/vat_number', code: 'invalid_vat_number', detail: locale === 'it' ? 'Da 2 a 14 lettere o cifre.' : '2 to 14 letters or digits.' }] });
    const principal = request.principal!;
    const caller = principal.type === 'session' ? `user:${principal.subject}` : `key:${principal.keyId}`;
    let answer;
    try { answer = await vies.check(caller, prefix, vat); } catch (error) {
      if (error instanceof ViesRateLimited) throw new ProblemError('rate_limited', { headers: { 'Retry-After': String(error.retryAfter) } });
      throw error;
    }
    const message = answer.result === 'valid' ? null : MESSAGES[answer.result === 'unavailable' ? 'unavailable' : country === 'IT' ? 'not_found_it' : 'not_found'][locale];
    return { object: 'vat_lookup' as const, country, vat_number: vat, ...answer, message, source_url: VIES_SOURCE_URL };
  });
}
