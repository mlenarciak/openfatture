import { describe, expect, it } from 'vitest';
import {
  createSyntheticIdentifiers, isForeignParty, isWithholdingAgent, partyDisplayName, partySchema, partyTypes, sanitizeParty, WITHHOLDING_AGENT_DEFAULTS,
  type Party, type PartyInput,
} from '../src/index.js';

// Synthetic identifiers only (synthetic office code 199, surname code XXX).
const ids = createSyntheticIdentifiers(42);
const VAT = ids.partitaIva();
const ENTITY_CF = ids.entityCodiceFiscale();
const PERSON_CF = ids.codiceFiscale({ sex: 'F', birth_date: '1991-02-03' });
const address = { street: 'Via di Prova', street_number: '1', postal_code: '00100', city: 'Roma', province: 'RM' };
const foreignAddress = { street: 'Musterstrasse 1', postal_code: '10115', city: 'Berlin', country: 'DE' };

const examples: Record<Party['type'], PartyInput> = {
  it_business: { type: 'it_business', name: 'Cliente Esempio SRL', vat_number: VAT, address, delivery: { recipient_code: 'ABC1234' } },
  it_entity: { type: 'it_entity', name: 'Condominio Via di Prova 1', tax_code: ENTITY_CF, address, delivery: { pec: 'condominio@pec.example.com' } },
  it_individual: { type: 'it_individual', first_name: 'Maria', last_name: 'Prova', tax_code: PERSON_CF, address },
  foreign_business: { type: 'foreign_business', name: 'Example GmbH', country: 'DE', tax_id: '123456789', address: foreignAddress },
  foreign_individual: { type: 'foreign_individual', first_name: 'Anna', last_name: 'Beispiel', country: 'DE', address: foreignAddress },
  public_administration: { type: 'public_administration', name: 'Comune di Prova', tax_code: ENTITY_CF, office_code: 'UFABCD', address, cig: 'ABC1234567' },
};

const issuesOf = (input: unknown) => {
  const result = partySchema.safeParse(input);
  return result.success ? [] : result.error.issues.map(issue => ({ path: issue.path.join('/'), message: issue.message, reason: (issue as { params?: { reason?: string } }).params?.reason }));
};

describe('partySchema', () => {
  it.each(partyTypes)('accepts a %s', type => {
    expect(issuesOf(examples[type])).toEqual([]);
  });

  it('normalises identifiers and applies the defaults', () => {
    const business = partySchema.parse({ ...examples.it_business, vat_number: ` ${VAT.slice(0, 5)} ${VAT.slice(5)} `, delivery: { recipient_code: 'abc1234' }, address: { ...address, province: 'rm' } });
    expect(business).toMatchObject({ vat_number: VAT, delivery: { recipient_code: 'ABC1234' }, address: { province: 'RM', country: 'IT' } });
    expect(partySchema.parse({ ...examples.it_business, delivery: undefined })).toMatchObject({ delivery: { none: true } });
    expect(partySchema.parse(examples.it_individual)).toMatchObject({ courtesy_copy: true, tax_code: PERSON_CF });
    expect(partySchema.parse({ ...examples.it_individual, tax_code: PERSON_CF.toLowerCase() })).toMatchObject({ tax_code: PERSON_CF });
  });

  it('represents an entity with only a codice fiscale (FISC-03)', () => {
    expect(partySchema.parse(examples.it_entity)).toMatchObject({ type: 'it_entity', tax_code: ENTITY_CF });
    expect(issuesOf({ ...examples.it_entity, tax_code: PERSON_CF })).toEqual([{ path: 'tax_code', message: 'invalid_tax_code', reason: 'expected_entity' }]);
    expect(issuesOf({ ...examples.it_entity, vat_number: VAT })).toMatchObject([{ message: expect.stringContaining('Unrecognized key') }]);
  });

  it('accepts a foreign consumer without a tax ID (FISC-08), but not a foreign business', () => {
    expect(partySchema.parse(examples.foreign_individual)).not.toHaveProperty('tax_id');
    expect(partySchema.parse({ ...examples.foreign_individual, tax_id: 'de 1234 5678' })).toMatchObject({ tax_id: 'DE12345678' });
    expect(issuesOf({ ...examples.foreign_business, tax_id: undefined })).toMatchObject([{ path: 'tax_id', message: 'invalid_tax_id' }]);
  });

  it('refuses IT as the country of a foreign party (00313)', () => {
    expect(issuesOf({ ...examples.foreign_business, country: 'IT' })).toEqual([{ path: 'country', message: 'invalid_country', reason: 'not_foreign' }]);
    expect(issuesOf({ ...examples.foreign_individual, address: { ...foreignAddress, country: 'IT' } })).toEqual([{ path: 'address/country', message: 'invalid_country', reason: 'not_foreign' }]);
  });

  it('checks Italian identifiers by checksum and never truncates them', () => {
    const mutated = VAT.slice(0, 10) + String((Number(VAT[10]) + 1) % 10);
    expect(issuesOf({ ...examples.it_business, vat_number: mutated })).toEqual([{ path: 'vat_number', message: 'invalid_vat_number', reason: 'checksum' }]);
    expect(issuesOf({ ...examples.it_business, vat_number: `IT${VAT}` })).toEqual([{ path: 'vat_number', message: 'invalid_vat_number', reason: 'country_prefix' }]);
    expect(issuesOf({ ...examples.it_business, vat_number: '00000000000' })).toEqual([{ path: 'vat_number', message: 'invalid_vat_number', reason: 'placeholder' }]);
    expect(issuesOf({ ...examples.it_individual, tax_code: VAT })).toEqual([{ path: 'tax_code', message: 'invalid_tax_code', reason: 'expected_person' }]);
    const longId = 'A'.repeat(29);
    expect(issuesOf({ ...examples.foreign_business, tax_id: longId })).toEqual([{ path: 'tax_id', message: 'invalid_tax_id', reason: 'format' }]);
    expect(issuesOf({ ...examples.public_administration, office_code: 'UFABCDE' })).toEqual([{ path: 'office_code', message: 'invalid_office_code', reason: 'format' }]);
  });

  it('validates the delivery channel (00311, 00330)', () => {
    expect(issuesOf({ ...examples.it_business, delivery: { recipient_code: '0000000' } })).toMatchObject([{ message: 'invalid_delivery' }]);
    for (const [code, reason] of [['0000000', 'placeholder'], ['XXXXXXX', 'foreign_only'], ['ABC12', 'format']] as const) {
      const result = partySchema.safeParse({ ...examples.it_business, delivery: { recipient_code: code } });
      expect(JSON.stringify(result.error?.issues)).toContain(`"reason":"${reason}"`);
    }
    const sdiMailbox = partySchema.safeParse({ ...examples.it_business, delivery: { pec: 'sdi01@pec.fatturapa.it' } });
    expect(JSON.stringify(sdiMailbox.error?.issues)).toContain('"sdi_code":"00330"');
    expect(issuesOf({ ...examples.it_business, delivery: { recipient_code: 'ABC1234', pec: 'a@pec.example.com' } })).toMatchObject([{ message: 'invalid_delivery' }]);
    expect(partySchema.parse({ ...examples.it_entity, delivery: { recipient_code: 'ABC1234' } })).toMatchObject({ delivery: { recipient_code: 'ABC1234' } });
  });

  it('rejects unknown keys, such as the legacy camelCase names', () => {
    expect(issuesOf({ ...examples.it_business, vatNumber: VAT })).toMatchObject([{ message: expect.stringContaining('vatNumber') }]);
  });

  it('measures text after sanitising, so a stored name always fits its element', () => {
    expect(partySchema.parse({ ...examples.it_business, name: 'L\u2019Esempio \u2013 SRL \u{1F600}' })).toMatchObject({ name: 'L\u2019Esempio \u2013 SRL \u{1F600}' });
    expect(issuesOf({ ...examples.it_business, name: `${'A'.repeat(79)}\u20AC` })).toEqual([{ path: 'name', message: 'text_too_long', reason: undefined }]);
    expect(issuesOf({ ...examples.it_business, name: `${'A'.repeat(78)}\u{1F600}\u{1F600}` })).toEqual([]);
    expect(issuesOf({ ...examples.it_business, name: '\u{1F600}' })).toEqual([{ path: 'name', message: 'text_empty', reason: undefined }]);
    expect(issuesOf({ ...examples.it_individual, first_name: 'x'.repeat(61) })).toEqual([{ path: 'first_name', message: 'text_too_long', reason: undefined }]);
  });
});

describe('withholding agents (FISC-03)', () => {
  it('defaults by type', () => {
    expect(WITHHOLDING_AGENT_DEFAULTS).toEqual({ it_business: true, it_entity: true, it_individual: false, foreign_business: false, foreign_individual: false, public_administration: true });
    for (const type of partyTypes) expect(isWithholdingAgent(partySchema.parse(examples[type]))).toBe(WITHHOLDING_AGENT_DEFAULTS[type]);
  });

  it('keeps an explicit value, for example a forfettario customer that does not withhold', () => {
    expect(isWithholdingAgent(partySchema.parse({ ...examples.it_business, is_withholding_agent: false }))).toBe(false);
    expect(isWithholdingAgent(partySchema.parse({ ...examples.it_entity, is_withholding_agent: false }))).toBe(false);
    expect(issuesOf({ ...examples.it_individual, is_withholding_agent: true })).toMatchObject([{ message: expect.stringContaining('is_withholding_agent') }]);
  });
});

describe('party helpers', () => {
  it('names parties as Anagrafica does', () => {
    expect(partyDisplayName(partySchema.parse(examples.it_business))).toBe('Cliente Esempio SRL');
    expect(partyDisplayName(partySchema.parse(examples.it_individual))).toBe('Maria Prova');
    expect(partyTypes.filter(type => isForeignParty(partySchema.parse(examples[type])))).toEqual(['foreign_business', 'foreign_individual']);
  });

  it('sanitises the text fields with pointers, and leaves identifiers alone', () => {
    const party = partySchema.parse({ ...examples.it_business, name: 'Caff\u00E8 dell\u2019Arte', address: { ...address, street: 'Via\u00A0Roma \u2013 lato\u00A0B', city: 'Citt\u00E0 \u{1F600}' } });
    const result = sanitizeParty(party);
    expect(result.value).toEqual({ ...party, name: "Caff\u00E8 dell'Arte", address: { ...party.address, street: 'Via Roma - lato B', city: 'Citt\u00E0' } });
    expect(result.changes.map(change => [change.pointer, change.original])).toEqual([
      ['/name', '\u2019'], ['/address/street', '\u00A0'], ['/address/street', '\u2013'], ['/address/street', '\u00A0'], ['/address/city', ' '], ['/address/city', '\u{1F600}'],
    ]);
    expect(result.issues).toEqual([]);
    expect(partyDisplayName(party)).toBe('Caff\u00E8 dell\u2019Arte');
    expect(sanitizeParty(result.value)).toMatchObject({ changed: false, changes: [] });
  });

  it('reports a name that is still too long and cuts it only on request', () => {
    const party = partySchema.parse({ ...examples.foreign_individual, last_name: 'B'.repeat(60) });
    const forced = { ...party, last_name: `${'B'.repeat(60)}C` } as Party;
    expect(sanitizeParty(forced).issues).toEqual([{ pointer: '/last_name', code: 'text_too_long', element: 'Cognome', max_length: 60, length: 61 }]);
    expect(sanitizeParty(forced, { truncate: true }).value).toMatchObject({ last_name: 'B'.repeat(60) });
  });
});
