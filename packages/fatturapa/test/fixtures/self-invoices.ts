import type { ForeignPurchaseCase } from '@openfatture/domain';
import { forfettario, srl, TODAY } from './cases.js';

const sample = (country: string, city: string, kind: ForeignPurchaseCase, description: string) => ({
  origin: 'foreign_supplier_invoice', kind, currency: 'EUR',
  supplier: {
    name: 'Fornitore & Esempio', tax_regime: 'RF18', tax_id: country === 'IE' ? '1234567AA' : '123456789',
    address: { country, city, street: 'Via di Prova', street_number: '3', postal_code: '12345' },
  },
  operation_on: '2026-11-29',
  original: { number: 'SRC/487', date: '2026-11-30', received_on: TODAY, sha256: 'a'.repeat(64) },
  lines: [{ amount: '49.00', vat_rate: '22.00', description }],
});

export const foreignExamples = [
  { type: 'TD17', title: 'EU service bought by a forfettario', buyer: forfettario(), purchase: sample('IE', 'Dublin', 'services', 'Servizio software') },
  { type: 'TD18', title: 'Intra-EU goods bought by an S.r.l.', buyer: srl(), purchase: sample('DE', 'Bonn', 'intra_eu_goods', 'Acquisto attrezzatura') },
  { type: 'TD19', title: 'Goods already in Italy from a non-EU supplier', buyer: srl(), purchase: sample('CH', 'Lugano', 'goods_in_italy', 'Beni già in Italia') },
] as const;
