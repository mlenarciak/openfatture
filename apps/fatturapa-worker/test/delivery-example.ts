import { createPresetProfile, createSyntheticIdentifiers } from '@openfatture/domain';
import type { DeliveryPdfRequest } from '../src/contract.js';

export function sampleDelivery(): DeliveryPdfRequest {
  const { identity, seat, rea } = createPresetProfile('srl');
  if (!('denomination' in identity.name)) throw new Error('Expected company');
  const ids = createSyntheticIdentifiers(3131);
  const address = { street: 'Via degli Esempi', street_number: '3', postal_code: '20100', city: 'Milano', province: 'MI', country: 'IT' as const };
  return {
    op: 'delivery_pdf', locale: 'it', mode: 'test', updated: '2026-12-07T10:16:00.000Z',
    status: 'issued', reference: 'ORDINE-007/2026', number: 'OF-DDT-2026-000001', date: '2026-12-07',
    revision: 2, terms_sha256: '132fe66c'.repeat(8),
    issuer: { name: identity.name.denomination, vat_number: identity.vat_number, tax_code: identity.tax_code, address: seat, rea },
    buyer: { name: 'Cliente Sintetico S.r.l.', vat_number: ids.partitaIva(), address },
    shipping: {
      cause: 'sale', transport_by: 'carrier', carrier: { name: 'Corriere di Prova S.r.l.', vat_number: ids.partitaIva(), address: seat },
      destination: { ...address, street: 'Via del Magazzino', street_number: '37/B' },
      packages: 8, weight_kg: '17.200', appearance: 'Scatole di cartone', freight: 'collect', starts_at: '2026-12-07T13:15:00Z',
    },
    lines: [
      { item_code: 'Q-A4-15', description: 'Quaderno A4 con copertina rigida', quantity: '142.00', unit: 'PZ' },
      { item_code: 'R-25', description: 'Rotolo di carta per imballaggi', quantity: '23.50000', unit: 'M' },
    ],
  };
}
