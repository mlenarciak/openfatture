import { createPresetProfile } from '@openfatture/domain';

/** Fictional business with the same non-marker, checksum-valid identity as the in-memory direct-channel tests. */
export function limitedCompany() {
  const ordinary = createPresetProfile('srl');
  const vat = '12345678903';
  const identity = { ...ordinary.identity, name: { denomination: 'Esempio SRL' }, vat_number: vat, tax_code: vat };
  return { ...ordinary, identity, ordinario: { ...ordinary.ordinario, additional_tax_regimes: ['RF11', 'RF18'] } };
}
