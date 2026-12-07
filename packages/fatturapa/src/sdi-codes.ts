/**
 * Every error code SdI can put in a rejection (NS, `ListaErrori/Errore/Codice`), with SdI's own Italian
 * description: the `Descrizione` a real RicevutaScarto carries. The text is verbatim from Elenco controlli 2.1;
 * the codes only Allegato A 1.10 lists (00313, 00325, 00326, 00327, 00330, 00460) take Allegato A's text for an
 * ordinary invoice.
 *
 * `rules.ts` holds the codes OpenFatture checks before sending (with IT/EN text and a fix). This list also holds
 * the codes only SdI can check, with a plain-language summary and a hint in IT and EN: its registries (00311,
 * 00312, 00320–00327, 00398, 00399, 00477) and the signature codes (00100–00107). The sandbox
 * (`@openfatture/providers`) answers with these codes only, so a simulated rejection never carries a code SdI
 * does not use.
 */
import type { BilingualText } from '@openfatture/domain';
import { RULE_SOURCES, SDI_RULES } from './rules.js';

export interface SdiErrorCode {
  readonly code: string;
  /** SdI's description, in Italian, as a RicevutaScarto carries it. */
  readonly description: string;
  /** What the code means, in plain language. */
  readonly summary: BilingualText;
  /** What to do about it. */
  readonly hint: BilingualText;
  /** True when OpenFatture checks it before sending (`rules.ts`), fully or in part. */
  readonly checked_locally: boolean;
  readonly source_url: string;
}

/** Elenco controlli 2.1, verbatim. */
const ELENCO: Readonly<Record<string, string>> = {
  '00001': 'Nome file non valido',
  '00002': 'Nome file duplicato',
  '00003': 'Le dimensioni del file superano quelle ammesse',
  '00100': 'Certificato di firma scaduto',
  '00101': 'Certificato di firma revocato',
  '00102': 'La firma elettronica apposta al file non risulta valida',
  '00103': 'Alla firma elettronica apposta al file manca il riferimento temporale',
  '00104': 'La CA (Certification Authority) che ha emesso il certificato di firma non risulta nell’elenco delle CA affidabili',
  '00105': 'Il riferimento temporale associato alla firma elettronica apposta al file è successivo alla data di ricezione del file',
  '00106': 'File / archivio vuoto o corrotto',
  '00107': 'Il certificato di firma non è valido',
  '00200': 'File non conforme al formato',
  '00201': 'Non è possibile procedere con ulteriori controlli, perché gli errori di formato presenti nel file superano il massimo previsto (50)',
  '00300': '1.1.1.2 <IdCodice> non valido',
  '00301': '1.2.1.1.2 <IdCodice> non valido',
  '00302': '1.2.1.2 <CodiceFiscale> non valido',
  '00303': '1.3.1.1.2 <IdCodice> o 1.4.4.1.2 <IdCodice> non valido',
  '00304': '1.3.1.2 <CodiceFiscale> non valido',
  '00305': '1.4.1.1.2 <IdCodice> non valido',
  '00306': '1.4.1.2 <CodiceFiscale> non valido',
  '00311': '1.1.4 <CodiceDestinatario> non valido',
  '00312': '1.1.4 <CodiceDestinatario> non attivo',
  '00320': '1.2.1.1 <IdFiscaleIVA> e 1.2.1.2 <CodiceFiscale> non coerenti',
  '00321': '1.2.1.2 <CodiceFiscale> di soggetto non partecipante al gruppo IVA',
  '00322': '1.2.1.2 <CodiceFiscale> non presente a fronte di 1.2.1.1 <IdFiscaleIVA> di gruppo IVA',
  '00323': '1.2.1.1.2 <IdCodice> corrispondente a una partita IVA cessata da oltre 5 anni',
  '00324': '1.4.1.1 <IdFiscaleIVA> e 1.4.1.2 <CodiceFiscale> non coerenti',
  '00398': 'Codice Ufficio presente ed univocamente identificabile nell’anagrafica IPA di riferimento, in presenza di 1.1.4 <CodiceDestinatario> valorizzato con codice ufficio “Centrale”',
  '00399': 'CessionarioCommittente presente nell’anagrafica IPA di riferimento in presenza di 1.1.3 <FormatoTrasmissione> valorizzato a “FPR12”',
  '00400': '2.2.1.14 <Natura> non presente a fronte di 2.2.1.12 <AliquotaIVA> pari a zero',
  '00401': '2.2.1.14 <Natura> presente a fronte di 2.2.1.12 <AliquotaIVA> diversa da zero',
  '00403': '2.1.1.3 <Data> successiva alla data di ricezione',
  '00404': 'Fattura duplicata',
  '00409': 'Fattura duplicata nel lotto',
  '00411': '2.1.1.5 <DatiRitenuta> non presente a fronte di almeno un blocco 2.2.1 <DettaglioLinee> con 2.2.1.13 <Ritenuta> uguale a SI',
  '00413': '2.1.1.7.7 <Natura> non presente a fronte di 2.1.1.7.5 <AliquotaIVA> pari a zero',
  '00414': '2.1.1.7.7 <Natura> presente a fronte di 2.1.1.7.5 <AliquotaIVA> diversa da zero',
  '00415': '2.1.1.5 <DatiRitenuta> non presente a fronte di 2.1.1.7.6 <Ritenuta> uguale a SI',
  '00417': '1.4.1.1 <IdFiscaleIVA> e 1.4.1.2 <CodiceFiscale> non valorizzati (almeno uno dei due deve essere valorizzato)',
  '00418': '2.1.1.3 <Data> antecedente a 2.1.6.3 <Data>',
  '00419': '2.2.2 <DatiRiepilogo> non presente in corrispondenza di almeno un valore di 2.1.1.7.5 <AliquotaIVA> o 2.2.1.12 <AliquotaIVA>',
  '00420': '2.2.2.2 <Natura> con valore di tipo N6 a fronte di 2.2.2.7 <EsigibilitaIVA> uguale a S (scissione pagamenti)',
  '00421': '2.2.2.6 <Imposta> non calcolato secondo le regole definite nelle specifiche tecniche',
  '00422': '2.2.2.5 <ImponibileImporto> non calcolato secondo le regole definite nelle specifiche tecniche',
  '00423': '2.2.1.11 <PrezzoTotale> non calcolato secondo le regole definite nelle specifiche tecniche',
  '00424': '2.2.1.12 <AliquotaIVA> o 2.2.2.1 <AliquotaIVA> o 2.1.1.7.5 <AliquotaIVA> non indicata in termini percentuali',
  '00425': '2.1.1.4 <Numero> non contenente caratteri numerici',
  '00427': '1.1.4 <CodiceDestinatario> di 7 caratteri non ammesso a fronte di 1.1.3 <FormatoTrasmissione> con valore FPA12 o 1.1.4 <CodiceDestinatario> di 6 caratteri non ammesso a fronte di 1.1.3 <FormatoTrasmissione> con valore FPR12 o FSM10',
  '00428': '1.1.3 <FormatoTrasmissione> non coerente con il valore dell’attributo VERSION',
  '00429': '2.2.2.2 <Natura> non presente a fronte di 2.2.2.1 <AliquotaIVA> pari a zero',
  '00430': '2.2.2.2 <Natura> presente a fronte di 2.2.2.1 <AliquotaIVA> diversa da zero',
  '00437': '2.1.1.8.2 <Percentuale> e 2.1.1.8.3 <Importo> non presenti a fronte di 2.1.1.8.1 <Tipo> valorizzato',
  '00438': '2.2.1.10.2 <Percentuale> e 2.2.1.10.3 <Importo> non presenti a fronte di 2.2.1.10.1 <Tipo> valorizzato',
  '00443': 'Non c’è corrispondenza tra i valori indicati nell’elemento 2.2.1.12 <AliquotaIVA> o 2.1.1.7.5 <AliquotaIVA> e quelli dell’elemento 2.2.2.1 <AliquotaIVA>',
  '00444': 'Non c’è corrispondenza tra i valori indicati nell’elemento 2.2.1.14 <Natura> o 2.1.1.7.7 <Natura> e quelli dell’elemento 2.2.2.2 <Natura>',
  '00445': 'Non è più ammesso il valore generico N2, N3 o N6 come codice natura dell’operazione',
  '00471': 'Per il valore indicato nell’elemento 2.1.1.1 <TipoDocumento> il cedente/prestatore non può essere uguale al cessionario/committente',
  '00472': 'Per il valore indicato nell’elemento 2.1.1.1 <TipoDocumento> il cedente/prestatore deve essere uguale al cessionario/committente',
  '00473': 'Per il valore indicato nell’elemento 2.1.1.1 <TipoDocumento> il valore nell’elemento 1.2.1.1.1 <IdPaese> non è ammesso',
  '00474': 'Per il valore indicato nell’elemento 2.1.1.1 <TipoDocumento> non sono ammesse linee di dettaglio con l’elemento 2.2.1.12 <AliquotaIVA> contenente valore zero',
  '00475': 'Per il valore indicato nell’elemento 2.1.1.1 <TipoDocumento> deve essere presente l’elemento 1.4.1.1 <IdFiscaleIVA> del cessionario/committente',
  '00476': 'Gli elementi 1.2.1.1.1 <IdPaese> e 1.4.1.1.1 <IdPaese> non possono essere entrambi valorizzati con codice diverso da IT',
  '00477': 'Fattura recante titolo di non imponibilità ai fini IVA ai sensi dell’art. 45, comma 1, lettera d), del D.Lgs. 10/2026, con dichiarazione d’intento invalidata',
};

/** Allegato A 1.10, verbatim (the wording for an ordinary invoice). */
const ALLEGATO_A: Readonly<Record<string, string>> = {
  '00313': 'l’elemento 1.1.4 <CodiceDestinatario> può essere valorizzato con “XXXXXXX” per comunicare i dati di fatture emesse esclusivamente verso soggetti non residenti (1.4.1.1 <IdFiscaleIVA> deve essere valorizzato e 1.4.1.1.1 <IdPaese> deve essere diverso da “IT”)',
  '00325': '1.4.1.2 <CodiceFiscale> di soggetto non partecipante al gruppo IVA',
  '00326': '1.4.1.2 <CodiceFiscale> non presente a fronte di 1.4.1.1 <IdFiscaleIVA> di gruppo IVA',
  '00327': '1.4.1.2 <CodiceFiscale> di gruppo IVA non riferito ad un partecipante, in assenza di <IdFiscaleIVA> di gruppo IVA',
  '00330': '1.1.6 <PECDestinatario> contenente un valore non ammesso',
  '00460': 'Importo totale superiore al limite previsto per le fatture semplificate ai sensi dell’articolo 73 del D.Lgs. 10/2026 (nelle fatture semplificate il valore dell’elemento <Importo>, o la somma dei valori di tale elemento se presente più volte, non può eccedere il limite di euro 400, salvo il caso in cui la fattura sia emessa in regime forfettario (RF19 - Regime forfetario (Artt. 232-243, D.Lgs. 117/2026)) o in regime transfrontaliero di Franchigia IVA (RF20 - Regime transfrontaliero di Franchigia IVA (Direttiva UE 2020/285)), e salvo il caso in cui si stia modificando una fattura già emessa e quindi sia valorizzato il blocco <DatiFatturaRettificata>)',
};

const t = (it: string, en: string): BilingualText => ({ it, en });
const SIGNATURE_HINT = t(
  'Riguarda la firma digitale del file: controlla certificato e firma con chi ha firmato il file (tu, il tuo fornitore di firma o il provider di invio), poi invia di nuovo.',
  'This concerns the file\'s digital signature: check the certificate and the signature with whoever signed the file (you, your signature provider or the sending provider), then send again.',
);
const GROUP_HINT = t(
  'Per un gruppo IVA indica la partita IVA del gruppo e il codice fiscale di un partecipante, come risultano in Anagrafe tributaria.',
  'For a VAT group, give the group\'s VAT number and the codice fiscale of a member, as the tax registry holds them.',
);

/** The codes only SdI can check: a plain-language summary and a hint. */
const SDI_ONLY: Readonly<Record<string, { readonly summary: BilingualText; readonly hint: BilingualText }>> = {
  '00100': { summary: t('Il certificato di firma è scaduto.', 'The signing certificate has expired.'), hint: SIGNATURE_HINT },
  '00101': { summary: t('Il certificato di firma è revocato.', 'The signing certificate is revoked.'), hint: SIGNATURE_HINT },
  '00102': { summary: t('La firma elettronica del file non è valida.', 'The file\'s electronic signature is not valid.'), hint: SIGNATURE_HINT },
  '00103': { summary: t('Alla firma manca il riferimento temporale.', 'The signature has no time reference.'), hint: SIGNATURE_HINT },
  '00104': { summary: t('La CA che ha emesso il certificato non è tra quelle affidabili.', 'The CA that issued the certificate is not a trusted one.'), hint: SIGNATURE_HINT },
  '00105': { summary: t('Il riferimento temporale della firma è successivo alla ricezione del file.', 'The signature\'s time reference is after the file was received.'), hint: SIGNATURE_HINT },
  '00106': { summary: t('Il file o l\'archivio è vuoto o danneggiato.', 'The file or archive is empty or damaged.'), hint: t('Genera di nuovo il file e invialo.', 'Generate the file again and send it.') },
  '00107': { summary: t('Il certificato di firma non è valido.', 'The signing certificate is not valid.'), hint: SIGNATURE_HINT },
  '00311': {
    summary: t('Il codice destinatario non corrisponde a nessun canale accreditato.', 'The recipient code matches no accredited channel.'),
    hint: t('Verifica il codice destinatario con il cliente, oppure indica 0000000 e la sua PEC.', 'Check the recipient code with the customer, or use 0000000 and their PEC address.'),
  },
  '00312': {
    summary: t('Il codice destinatario non è attivo.', 'The recipient code is not active.'),
    hint: t('Chiedi al cliente un codice destinatario attivo, oppure indica 0000000 e la sua PEC.', 'Ask the customer for an active recipient code, or use 0000000 and their PEC address.'),
  },
  '00320': {
    summary: t('La partita IVA e il codice fiscale del cedente (chi emette la fattura, o il fornitore in un\'autofattura) non appartengono allo stesso soggetto.', 'The supplier\'s VAT number and codice fiscale (the issuer, or the vendor in a self-invoice) do not belong to the same person or entity.'),
    hint: t('Correggi la partita IVA o il codice fiscale del cedente: il tuo nel profilo dell\'azienda, o quello del fornitore nell\'autofattura.', 'Correct the supplier\'s VAT number or codice fiscale: yours in the company profile, or the vendor\'s in the self-invoice.'),
  },
  '00321': { summary: t('Il codice fiscale del cedente non è di un partecipante al suo gruppo IVA.', 'The supplier\'s codice fiscale is not that of a member of its VAT group.'), hint: GROUP_HINT },
  '00322': { summary: t('Manca il codice fiscale del cedente, obbligatorio con la partita IVA di un gruppo IVA.', 'The supplier\'s codice fiscale is missing; a VAT group\'s VAT number requires it.'), hint: GROUP_HINT },
  '00323': {
    summary: t('La partita IVA del fornitore è cessata da oltre 5 anni.', 'The supplier\'s VAT number was closed more than 5 years ago.'),
    hint: t('Controlla la partita IVA del fornitore indicata nell\'autofattura.', 'Check the supplier\'s VAT number in the self-invoice.'),
  },
  '00324': {
    summary: t('La partita IVA e il codice fiscale del cliente non appartengono allo stesso soggetto.', 'The customer\'s VAT number and codice fiscale do not belong to the same person or entity.'),
    hint: t('Partita IVA e codice fiscale del cliente devono appartenere allo stesso soggetto: correggi quello sbagliato, o togli il codice fiscale.', 'The customer\'s VAT number and codice fiscale must belong to the same person or entity: correct the wrong one, or remove the codice fiscale.'),
  },
  '00325': { summary: t('Il codice fiscale del cliente non è di un partecipante al suo gruppo IVA.', 'The customer\'s codice fiscale is not that of a member of their VAT group.'), hint: GROUP_HINT },
  '00326': { summary: t('Manca il codice fiscale del cliente, obbligatorio con la partita IVA di un gruppo IVA.', 'The customer\'s codice fiscale is missing; a VAT group\'s VAT number requires it.'), hint: GROUP_HINT },
  '00327': { summary: t('Il codice fiscale del cliente è quello del gruppo IVA, non di un partecipante.', 'The customer\'s codice fiscale is the VAT group\'s, not a member\'s.'), hint: GROUP_HINT },
  '00398': {
    summary: t('Hai usato il codice dell\'ufficio centrale, ma la PA ha un ufficio specifico in IPA.', 'You used the central office code, but the public body has a specific office in IPA.'),
    hint: t('Chiedi all\'ente il codice univoco dell\'ufficio, o cercalo su indicepa.gov.it.', 'Ask the public body for its office code, or look it up on indicepa.gov.it.'),
  },
  '00399': {
    summary: t('Il cliente è una pubblica amministrazione: serve una fattura PA (FPA12).', 'The customer is a public body: a PA invoice (FPA12) is required.'),
    hint: t('Fatturare a una pubblica amministrazione non è ancora disponibile in OpenFatture.', 'Invoicing a public body is not available in OpenFatture yet.'),
  },
  '00477': {
    summary: t('La dichiarazione d\'intento indicata in fattura risulta invalidata.', 'The letter of intent cited in the invoice has been invalidated.'),
    hint: t('Verifica la dichiarazione d\'intento con il cliente: senza una dichiarazione valida l\'operazione è imponibile.', 'Check the letter of intent with the customer: without a valid one, the supply is taxable.'),
  },
};

function entry(code: string, description: string, source_url: string): SdiErrorCode {
  const rule = SDI_RULES.find(candidate => candidate.code === code);
  const local = rule ? { summary: rule.description, hint: rule.fix } : SDI_ONLY[code];
  if (!local) throw new Error(`No summary for SdI code ${code}`);
  return Object.freeze({ code, description, summary: local.summary, hint: local.hint, checked_locally: rule !== undefined, source_url });
}

export const SDI_ERROR_CODES: readonly SdiErrorCode[] = Object.freeze([
  ...Object.entries(ELENCO).map(([code, description]) => entry(code, description, RULE_SOURCES.elenco_controlli)),
  ...Object.entries(ALLEGATO_A).map(([code, description]) => entry(code, description, RULE_SOURCES.allegato_a)),
].sort((a, b) => a.code.localeCompare(b.code)));

const BY_CODE = new Map(SDI_ERROR_CODES.map(item => [item.code, item]));

/** True for a code SdI uses in a rejection. */
export const isSdiErrorCode = (code: string): boolean => BY_CODE.has(code);

export function sdiErrorCode(code: string): SdiErrorCode {
  const found = BY_CODE.get(code);
  if (!found) throw new RangeError(`Not an SdI error code: ${code}`);
  return found;
}
