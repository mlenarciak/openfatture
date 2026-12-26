import { agentRestricted } from '@openfatture/domain/access';
import { supportModel } from '../../api/src/v1/invoice-support';
import { operationHref, operations, version } from './api-contract';

const model = supportModel();
export const scenarioPolicies = model.actions;
const copy = (it: string, en: string) => ({ it, en });
const notes: Record<string, ReturnType<typeof copy>> = {
  preview: copy('Calcola senza salvare. Per una nota non verifica il credito residuo né il legame con la fattura.',
    'Calculate without saving. A note preview does not validate the link or remaining credit.'),
  validate: copy('Verifica locale con numero provvisorio. Controlla valid anche con HTTP 200. XML restituito solo in prova.',
    'Local checks with a placeholder number. Inspect valid even after HTTP 200. XML is returned only in test.'),
  create: copy('Crea una bozza senza numero. Per TD04 e TD05 usa la fattura originale.',
    'Create an unnumbered draft. For TD04 and TD05 start from the original invoice.'),
  credit: copy('Richiede l’originale emesso con RC o MC e il suo If-Match. Controlla il residuo per aliquota e natura.',
    'Requires the issued original with RC or MC and its If-Match. Check remaining amounts per rate and VAT nature.'),
  historicalCredit: copy('Solo RF01. Vendita TD01 nazionale importata con prove riconciliate e verifica del titolare. Inserisci il cliente verificato.',
    'RF01 only. A reconciled imported domestic TD01 with current owner approval and a checked inline buyer is required.'),
  updateHistoricalCredit: copy('Mantieni cliente e riferimento. La verifica del titolare deve essere ancora valida.',
    'Keep the buyer and original reference. The owner decision must still be current.'),
  debit: copy('Richiede l’originale emesso con RC o MC e il suo If-Match. Mantieni cliente e trattamento dell’originale.',
    'Requires the issued original with RC or MC and its If-Match. Retain the original customer and treatment.'),
  update: copy('Modifica una bozza con If-Match. Una riapertura può aver già riservato il numero.',
    'Edit a draft with If-Match. A reopened draft may already hold a number.'),
  updateNote: copy('Aggiorna la nota collegata. Servono entrambi i permessi anche per la modifica.',
    'Update a linked note. Both permissions also apply to edits.'),
  proforma: copy('Solo bozza aggiornata. Controlla la data e i dati del profilo.',
    'Current drafts only. Check the date and profile.'),
  finalize: copy('Verifica la bozza, l’importo e il registro. Assegna un numero o riusa quello riservato. Nessun invio.',
    'Check draft, amount and register. Assign or reuse the reserved number. No dispatch.'),
  send: copy('Solo documento finalizzato e inviabile. L’accodamento non conferma la consegna.',
    'For an eligible finalized document. Queuing does not confirm delivery.'),
  finalizeSend: copy('Con finalize=true su una bozza servono entrambi i permessi. Verifica prima importo e versione.',
    'A draft with finalize=true needs both permissions. Check amount and version first.'),
  read: copy('Leggi il documento della stessa azienda e dello stesso ambiente.',
    'Read the document within the same company and environment.'),
  transmissions: copy('Segui i tentativi e le notifiche. La presa in carico è distinta dall’esito finale.',
    'Inspect attempts and notifications. Acceptance and the final outcome are separate events.'),
  firstXml: copy('Serve un documento numerato. In produzione la prima esportazione di questa versione vincola il numero. Attendi la conclusione di un invio in corso.',
    'Requires a numbered document. The first live export of this revision binds the number. Wait for any active transmission to finish.'),
  xml: copy('Per lo stesso XML già esportato. Controlla versione e disponibilità del file.',
    'For the same previously exported XML. Check the revision and file availability.'),
  pdf: copy('Copia di cortesia di un documento numerato e non annullato. L’originale resta l’XML.',
    'Courtesy copy of a numbered, non-void document. The XML remains the original.'),
  reopen: copy('Solo se lo stato consente la correzione. Il numero resta riservato. Verifica i vincoli dopo uno scarto.',
    'Only when correction is allowed. The number remains reserved. Check restrictions after a rejection.'),
  void: copy('Solo nei casi consentiti. Verifica l’ultimo numero della serie e l’assenza di invio o esportazione vincolante.',
    'Only when allowed. Check the latest number in the register and the absence of a send or binding export.'),
  compare: copy('Confronto di un solo TD01 FPR12 nazionale non firmato in EUR. Non assegna il numero e non invia il file.',
    'Compare one unsigned domestic FPR12 TD01 in EUR. This cannot allocate a number or send the file.'),
};

const overrides: Record<string, ReturnType<typeof copy>> = {
  updateHistoricalCredit: copy('Modifica nota su vendita importata', 'Edit credit against an imported sale'),
  updateNote: copy('Modifica nota', 'Edit linked note'),
  send: copy('Invia dopo la finalizzazione', 'Send after finalization'),
  finalizeSend: copy('Finalizza e invia una bozza', 'Finalize and send a draft'),
  firstXml: copy('Primo download XML', 'First XML download'),
  xml: copy('Scarica di nuovo lo stesso XML', 'Download the same XML again'),
};

export const scopeOptions = Array.from(new Set(model.actions.flatMap(action =>
  [...action.live.all_of_any_scope.flat(), ...action.live.extra_if_saved_customer]))).sort();

export const support = {
  scope_options: scopeOptions, agent_excludes: scopeOptions.filter(agentRestricted),
  object: 'invoice_support.v1', version, source: '/docs/openapi.v1.yaml',
  ...model,
  conditions: copy(
    'Un gruppo per requisito. In ogni gruppo basta un permesso. Servono tutti i gruppi e, se presente, il gruppo per il cliente salvato. Controlla anche ruolo, ambiente, attivazione, canale e stato del documento.',
    'Each group represents one requirement. Choose a permission within each group. All groups apply, including the additional group for a saved customer when applicable. Check role, environment, activation, channel and document state too.'),
  actions: model.actions.map(action => {
    const route = operations.find(op => op.id === action.operation);
    if (!route || !notes[action.id]) throw new Error('Review invoice operation ' + action.id);
    // Primary documented grants must satisfy the actual authorization rule too.
    const published = route['x-openfatture-scopes'] ?? [];
    const primary = model.actions.find(item => item.operation === action.operation && !['firstXml', 'updateNote', 'finalizeSend', 'updateHistoricalCredit'].includes(item.id));
    if (!primary || !primary.test.all_of_any_scope.every(group => group.some(s => published.includes(s)))) {
      throw new Error('Review invoice grants ' + action.id);
    }
    return { ...action, title: overrides[action.id] ?? route.title, note: notes[action.id], method: route.method,
      path: route.path, docs: { it: operationHref('it', route), en: operationHref('en', route) } };
  }),
};
