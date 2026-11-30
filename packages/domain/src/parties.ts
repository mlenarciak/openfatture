/**
 * Counterparties (plan §3.3 `Party`, §2.1.4 "Customers"; FISC-03, FISC-08).
 *
 * The union covers every customer the product accepts:
 * - `it_business`: an Italian VAT number holder;
 * - `it_entity`: an Italian body with a codice fiscale and no VAT number (condominium,
 *   association, other ente). It is a withholding agent by default (FISC-03);
 * - `it_individual`: a private person, CodiceFiscale only, with a courtesy copy by default;
 * - `foreign_business` and `foreign_individual`: non-established parties (`XXXXXXX`). A foreign
 *   consumer's `tax_id` is optional; the company's `foreign_consumer_placeholder` stands in for it
 *   at derivation, with a warning (U-22, FISC-08);
 * - `public_administration`: an IPA office code (sending to PA is disabled in v1).
 *
 * Zod schemas are the source of truth. Identifiers are normalised (spaces removed, upper case)
 * and checked by checksum where Italian; they are never truncated. Text fields accept any Unicode,
 * but must fit their FatturaPA element **after** the sanitiser (`sanitizeParty`) projects them.
 */
import { z } from 'zod';
import { validateCodiceFiscale, validatePartitaIva } from './identifiers.js';
import { FATTURAPA_TEXT_FIELDS, sanitizeText, type SanitizeChange, type SanitizeIssue, type SanitizeOptions, type TextFieldSpec } from './sanitize.js';

const compact = (value: string) => value.replace(/\s/g, '').toUpperCase();

/**
 * A FatturaPA text element. Input is trimmed but otherwise kept as typed; it is valid when its
 * sanitised form is not empty and fits the element (issues: `text_empty`, `text_too_long`,
 * `text_too_short`, with `params.element` and the limits).
 */
export function fatturapaTextSchema(spec: TextFieldSpec) {
  const rawLimit = Math.max(256, spec.max_length * 4);
  return z.string({ error: 'invalid_text' }).trim()
    .check(ctx => {
      if (ctx.value.length > rawLimit) {
        ctx.issues.push({ code: 'custom', message: 'text_too_long', input: ctx.value, params: { element: spec.element, max_length: spec.max_length, length: ctx.value.length } });
        return;
      }
      for (const issue of sanitizeText(ctx.value, spec).issues) {
        ctx.issues.push({ code: 'custom', message: issue.code, input: ctx.value, params: { element: spec.element, max_length: issue.max_length, min_length: issue.min_length, length: issue.length } });
      }
    })
    .meta({ description: `FatturaPA ${spec.element}: at most ${spec.max_length} ${spec.charset === 'latin1' ? 'Latin-1' : 'BasicLatin'} characters after sanitising.` });
}

const text = (field: keyof typeof FATTURAPA_TEXT_FIELDS) => fatturapaTextSchema(FATTURAPA_TEXT_FIELDS[field]);

/** A normalised identifier checked by `test`; the issue message is `message`, with `params.reason`. */
export function normalizedIdentifierSchema(message: string, test: (value: string) => string | undefined, description: string, example: string) {
  return z.string({ error: message })
    .overwrite(compact)
    .check(ctx => {
      const reason = test(ctx.value);
      if (reason !== undefined) ctx.issues.push({ code: 'custom', message, input: ctx.value, params: { reason } });
    })
    .meta({ description, examples: [example] });
}

/** Italian Partita IVA: 11 digits, no `IT` prefix, valid check digit. Issue `invalid_vat_number`. */
export const partitaIvaSchema = normalizedIdentifierSchema('invalid_vat_number', value => {
  if (/^IT\d{11}$/.test(value)) return 'country_prefix';
  const check = validatePartitaIva(value);
  return check.valid ? undefined : check.reason;
}, 'Italian Partita IVA, 11 digits without the IT prefix.', '12345678903');

export type CodiceFiscaleKind = 'any' | 'person' | 'entity';
/**
 * Italian codice fiscale: `person` is the 16-character personal code (with omocodia), `entity`
 * the 11-digit code of a company or body. Issue `invalid_tax_code`, with `params.reason`
 * (`format`, `checksum`, `date`, `length`, `placeholder`, or `expected_person`/`expected_entity`).
 */
export function codiceFiscaleSchema(kind: CodiceFiscaleKind = 'any') {
  return normalizedIdentifierSchema('invalid_tax_code', value => {
    const check = validateCodiceFiscale(value);
    if (!check.valid) return check.reason;
    if (kind !== 'any' && check.kind !== kind) return `expected_${kind}`;
    return undefined;
  }, kind === 'entity' ? 'Codice fiscale of an entity: 11 digits.' : kind === 'person' ? 'Codice fiscale of a natural person: 16 characters.' : 'Codice fiscale: 16 characters (person) or 11 digits (entity).', kind === 'entity' ? '12345678903' : 'XXXBCD85T10H501M');
}

/** XSD `CodiceDestinatarioType` for B2B: 7 characters; `0000000` and `XXXXXXX` are not codes. */
export const recipientCodeSchema = normalizedIdentifierSchema('invalid_recipient_code', value => {
  if (!/^[A-Z0-9]{7}$/.test(value)) return 'format';
  if (value === '0000000') return 'placeholder';
  if (value === 'XXXXXXX') return 'foreign_only';
  return undefined;
}, 'SdI recipient code (codice destinatario), 7 characters. Use `{ "none": true }` instead of 0000000.', 'ABC1234');

const SDI_MAILBOX = /^sdi\d{2}@pec\.fatturapa\.it$/i;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;
function emailSchema(message: string) {
  return z.string({ error: message }).trim().check(ctx => {
    if (ctx.value.length > 256 || !EMAIL.test(ctx.value)) ctx.issues.push({ code: 'custom', message, input: ctx.value, params: { reason: 'format' } });
  });
}
/** A PEC address for delivery. SdI's own mailboxes (`sdiXX@pec.fatturapa.it`) are refused (00330). */
export const pecSchema = emailSchema('invalid_pec').check(ctx => {
  if (SDI_MAILBOX.test(ctx.value)) ctx.issues.push({ code: 'custom', message: 'invalid_pec', input: ctx.value, params: { reason: 'sdi_mailbox', sdi_code: '00330' } });
}).meta({ description: 'PEC address (at most 256 characters), never an SdI mailbox (00330).', examples: ['fatture@pec.example.com'] });
export const contactEmailSchema = emailSchema('invalid_email').meta({ description: 'Email address.', examples: ['amministrazione@example.com'] });

/** ISO 3166-1 alpha-2 country of a non-established party (IdPaese ≠ IT, 00313). */
export const foreignCountrySchema = normalizedIdentifierSchema('invalid_country', value => {
  if (!/^[A-Z]{2}$/.test(value)) return 'format';
  return value === 'IT' ? 'not_foreign' : undefined;
}, 'ISO 3166-1 alpha-2 country code other than IT.', 'DE');

/** A foreign tax or VAT identifier (IdCodice: at most 28 characters; SdI does not check it). */
export const foreignTaxIdSchema = normalizedIdentifierSchema('invalid_tax_id', value => (/^[\x21-\x7E]{1,28}$/.test(value) ? undefined : 'format'),
  'Foreign tax or VAT identifier, at most 28 characters, without the country prefix for EU VAT numbers.', '123456789');

// ---------------------------------------------------------------------------------------------
// Addresses
// ---------------------------------------------------------------------------------------------

/** An Italian address (XSD `IndirizzoType` with Nazione IT). */
export const italianAddressSchema = z.strictObject({
  street: text('indirizzo'),
  street_number: text('numero_civico').optional(),
  postal_code: z.string({ error: 'invalid_postal_code' }).regex(/^\d{5}$/, { error: 'invalid_postal_code' }),
  city: text('comune'),
  province: normalizedIdentifierSchema('invalid_province', value => (/^[A-Z]{2}$/.test(value) ? undefined : 'format'), 'Province code (sigla), two letters.', 'RM'),
  country: z.literal('IT', { error: 'invalid_country' }).default('IT'),
}).meta({ description: 'Italian address.' });
export type ItalianAddress = z.output<typeof italianAddressSchema>;

/**
 * A foreign address. The renderer writes `CAP` 00000 and no `Provincia`
 * [R:fatturapa-sdi-rules §12]; the foreign postcode is kept in `postal_code`.
 */
export const foreignAddressSchema = z.strictObject({
  street: text('indirizzo'),
  street_number: text('numero_civico').optional(),
  postal_code: z.string({ error: 'invalid_postal_code' }).trim().regex(/^[A-Za-z0-9][A-Za-z0-9 -]{0,11}$/, { error: 'invalid_postal_code' }).optional(),
  city: text('comune'),
  country: foreignCountrySchema,
}).meta({ description: 'Address outside Italy.' });
export type ForeignAddress = z.output<typeof foreignAddressSchema>;

// ---------------------------------------------------------------------------------------------
// Parties
// ---------------------------------------------------------------------------------------------

const recipientDelivery = z.strictObject({ recipient_code: recipientCodeSchema });
const pecDelivery = z.strictObject({ pec: pecSchema });
const noDelivery = z.strictObject({ none: z.literal(true) });
/** How SdI delivers: a channel code, a PEC, or neither (`0000000`: the recipient's AdE area or registered address). */
const italianDelivery = z.union([recipientDelivery, pecDelivery, noDelivery], { error: 'invalid_delivery' }).default({ none: true });
const withholdingAgent = z.boolean().optional().meta({ description: 'Whether the customer withholds tax on professional fees (sostituto d\'imposta). Defaults by type.' });

export const itBusinessSchema = z.strictObject({
  type: z.literal('it_business'),
  name: text('denominazione'),
  vat_number: partitaIvaSchema,
  tax_code: codiceFiscaleSchema().optional(),
  address: italianAddressSchema,
  delivery: italianDelivery,
  is_withholding_agent: withholdingAgent,
});
export const itEntitySchema = z.strictObject({
  type: z.literal('it_entity'),
  name: text('denominazione'),
  tax_code: codiceFiscaleSchema('entity'),
  address: italianAddressSchema,
  delivery: italianDelivery,
  is_withholding_agent: withholdingAgent,
});
export const itIndividualSchema = z.strictObject({
  type: z.literal('it_individual'),
  first_name: text('nome'),
  last_name: text('cognome'),
  tax_code: codiceFiscaleSchema('person'),
  address: italianAddressSchema,
  email: contactEmailSchema.optional(),
  courtesy_copy: z.boolean().default(true),
});
export const foreignBusinessSchema = z.strictObject({
  type: z.literal('foreign_business'),
  name: text('denominazione'),
  country: foreignCountrySchema,
  tax_id: foreignTaxIdSchema,
  address: foreignAddressSchema,
});
export const foreignIndividualSchema = z.strictObject({
  type: z.literal('foreign_individual'),
  first_name: text('nome'),
  last_name: text('cognome'),
  country: foreignCountrySchema,
  /** Optional (FISC-08): without it, the company's `foreign_consumer_placeholder` is used, with a warning (U-22). */
  tax_id: foreignTaxIdSchema.optional(),
  address: foreignAddressSchema,
  email: contactEmailSchema.optional(),
});
export const publicAdministrationSchema = z.strictObject({
  type: z.literal('public_administration'),
  name: text('denominazione'),
  tax_code: codiceFiscaleSchema('entity'),
  office_code: normalizedIdentifierSchema('invalid_office_code', value => (/^[A-Z0-9]{6}$/.test(value) ? undefined : 'format'), 'IPA office code (codice univoco ufficio), 6 characters.', 'UFABCD'),
  address: italianAddressSchema,
  cig: normalizedIdentifierSchema('invalid_cig', value => (/^[A-Z0-9]{1,15}$/.test(value) ? undefined : 'format'), 'CIG (codice identificativo gara).', 'ABC1234567').optional(),
  cup: normalizedIdentifierSchema('invalid_cup', value => (/^[A-Z0-9]{1,15}$/.test(value) ? undefined : 'format'), 'CUP (codice unico di progetto), 15 characters.', 'A12B34567890123').optional(),
  is_withholding_agent: withholdingAgent,
});

export const partySchema = z.discriminatedUnion('type', [itBusinessSchema, itEntitySchema, itIndividualSchema, foreignBusinessSchema, foreignIndividualSchema, publicAdministrationSchema])
  .meta({ description: 'A customer or other counterparty, discriminated by `type`.' });
export type Party = z.output<typeof partySchema>;
export type PartyInput = z.input<typeof partySchema>;
export type PartyType = Party['type'];
export const partyTypes = ['it_business', 'it_entity', 'it_individual', 'foreign_business', 'foreign_individual', 'public_administration'] as const satisfies readonly PartyType[];

/**
 * Default of `is_withholding_agent` by type (plan §3.4, FISC-03). Businesses, entities
 * (condominiums, associations) and public administrations withhold on professional fees
 * (art. 23 and 25 DPR 600/1973); private persons and non-established parties do not.
 */
export const WITHHOLDING_AGENT_DEFAULTS: Readonly<Record<PartyType, boolean>> = Object.freeze({
  it_business: true,
  it_entity: true,
  it_individual: false,
  foreign_business: false,
  foreign_individual: false,
  public_administration: true,
});
export const WITHHOLDING_AGENT_SOURCE = Object.freeze({
  rule: 'Sostituti d\'imposta on fees for self-employed work: art. 23 and art. 25 DPR 600/1973',
  source_url: 'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.del.presidente.della.repubblica:1973-09-29;600~art25',
});

/** The effective withholding-agent flag: the party's own value, else the default for its type. */
export function isWithholdingAgent(party: Party): boolean {
  const own = 'is_withholding_agent' in party ? party.is_withholding_agent : undefined;
  return own ?? WITHHOLDING_AGENT_DEFAULTS[party.type];
}

export function isForeignParty(party: Party): party is Extract<Party, { type: 'foreign_business' | 'foreign_individual' }> {
  return party.type === 'foreign_business' || party.type === 'foreign_individual';
}

/** The name as it appears in Anagrafica: Denominazione, or Nome and Cognome. */
export function partyDisplayName(party: Party): string {
  return 'name' in party ? party.name : `${party.first_name} ${party.last_name}`;
}

// ---------------------------------------------------------------------------------------------
// Sanitising a party
// ---------------------------------------------------------------------------------------------

const PARTY_TEXT_FIELDS: ReadonlyArray<readonly [path: readonly string[], field: keyof typeof FATTURAPA_TEXT_FIELDS]> = [
  [['name'], 'denominazione'],
  [['first_name'], 'nome'],
  [['last_name'], 'cognome'],
  [['address', 'street'], 'indirizzo'],
  [['address', 'street_number'], 'numero_civico'],
  [['address', 'city'], 'comune'],
];

export interface SanitizedParty {
  readonly value: Party;
  readonly changed: boolean;
  readonly changes: readonly SanitizeChange[];
  readonly issues: readonly SanitizeIssue[];
}

/**
 * Projects the text fields of a party onto their FatturaPA charsets, with a change report whose
 * pointers are relative to the party (`/name`, `/address/street`). Identifiers are never touched.
 */
export function sanitizeParty(party: Party, options: Pick<SanitizeOptions, 'truncate'> = {}): SanitizedParty {
  const value = structuredClone(party) as Record<string, unknown>;
  const changes: SanitizeChange[] = [];
  const issues: SanitizeIssue[] = [];
  for (const [path, field] of PARTY_TEXT_FIELDS) {
    const parent = path.slice(0, -1).reduce<Record<string, unknown> | undefined>((node, key) => node?.[key] as Record<string, unknown> | undefined, value);
    const key = path[path.length - 1]!;
    const current = parent?.[key];
    if (typeof current !== 'string') continue;
    const result = sanitizeText(current, FATTURAPA_TEXT_FIELDS[field], { pointer: `/${path.join('/')}`, truncate: options.truncate });
    parent![key] = result.value;
    changes.push(...result.changes);
    issues.push(...result.issues);
  }
  return { value: value as Party, changed: changes.length > 0, changes, issues };
}
