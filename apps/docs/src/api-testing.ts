import type { Locale } from '@openfatture/domain/codes';
import type { Operation } from './api-contract';

type Coverage = Operation['x-openfatture-testing'];
type Label = Record<Locale, string>;

export const effects: Record<Coverage['test_effect'], Label> = {
  read: { en: 'Read', it: 'Lettura' },
  compute: { en: 'Check or render', it: 'Controllo o generazione' },
  isolated: { en: 'Test records', it: 'Dati di test' },
  simulated: { en: 'Simulation', it: 'Simulazione' },
  shared: { en: 'Real setting or access', it: 'Impostazione o accesso effettivo' },
  external: { en: 'External network', it: 'Rete esterna' },
  unavailable: { en: 'Unavailable in test', it: 'Non disponibile in test' },
};

export const partitions: Record<Coverage['partition'], Label> = {
  shared: { en: 'Independent of mode', it: 'Indipendente dalla modalità' },
  per_mode: { en: 'Separate test and live data', it: 'Dati separati per test e produzione' },
  conditional: { en: 'Depends on company type', it: 'Dipende dal tipo di attività' },
  live_only: { en: 'Live only', it: 'Solo produzione' },
  test_only: { en: 'Test only', it: 'Solo test' },
};

export function describeTest(operation: Operation, locale: Locale) {
  const { partition, test_effect, exercise } = operation['x-openfatture-testing'];
  const effect = effects[test_effect]?.[locale];
  const scope = partitions[partition]?.[locale];
  if (!effect || !scope) throw Error('Missing test label for ' + operation.id);
  return { effect, scope, note: exercise[locale], key: test_effect };
}
