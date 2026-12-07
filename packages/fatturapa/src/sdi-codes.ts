/**
 * Every error code SdI can put in a rejection (NS, `ListaErrori/Errore/Codice`), with SdI's own Italian
 * description: the `Descrizione` a real RicevutaScarto carries [Elenco controlli 2.1, verbatim]. The three
 * codes that only Allegato A 1.10 lists (00313, 00330, 00460) take the catalogue's text instead.
 *
 * `rules.ts` holds the codes OpenFatture checks before sending (with IT/EN text and a fix); this list also
 * holds the codes only SdI can check (its registries: 00300–00327, 00311, 00312, 00398, 00399, 00477) and
 * the signature codes (00100–00107). The sandbox (`@openfatture/providers`) answers with these codes only,
 * so a simulated rejection never carries a code SdI does not use.
 */
import { RULE_SOURCES, SDI_RULES } from './rules.js';

export interface SdiErrorCode {
  readonly code: string;
  /** SdI's description, in Italian, as a RicevutaScarto carries it. */
  readonly description: string;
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

const fromCatalogue = (code: string): SdiErrorCode => {
  const rule = SDI_RULES.find(entry => entry.code === code)!;
  return { code, description: rule.description.it, source_url: rule.source_url };
};

export const SDI_ERROR_CODES: readonly SdiErrorCode[] = Object.freeze([
  ...Object.entries(ELENCO).map(([code, description]) => Object.freeze({ code, description, source_url: RULE_SOURCES.elenco_controlli })),
  ...['00313', '00330', '00460'].map(code => Object.freeze(fromCatalogue(code))),
].sort((a, b) => a.code.localeCompare(b.code)));

const BY_CODE = new Map(SDI_ERROR_CODES.map(entry => [entry.code, entry]));

/** True for a code SdI uses in a rejection. */
export const isSdiErrorCode = (code: string): boolean => BY_CODE.has(code);

export function sdiErrorCode(code: string): SdiErrorCode {
  const found = BY_CODE.get(code);
  if (!found) throw new RangeError(`Not an SdI error code: ${code}`);
  return found;
}
