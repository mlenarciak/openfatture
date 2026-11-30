/**
 * The fiscal uncertainty register (plan §3.9) as data: U-01 … U-25.
 *
 * Each item ships as a guarded, configurable default: a warning in the UI, an explanation, a
 * configurable value and a "verificato dal commercialista" toggle per company. Changes go through
 * rule-pack PRs, never hot-fixes (ADR-0014).
 *
 * A setting lives in one of two places:
 * - `profile`: a field of the company fiscal profile (PR-08), such as `/forfettario/recharge_in_social_security_base`;
 * - `register`: the company's register choices (`UncertaintyChoices`), for the items no profile field holds.
 *
 * Every derivation that depends on an item records its ID in `defaults_applied`, and `validateL3`
 * warns about it until the company marks it verified.
 */
import { z } from 'zod';
import type { BilingualText } from '../codes/code-list.js';
import { civilDateSchema, type CivilDate } from '../civil-date.js';
import { deepFreeze } from '../deep-freeze.js';

export const uncertaintyIds = [
  'U-01', 'U-02', 'U-03', 'U-04', 'U-05', 'U-06', 'U-07', 'U-08', 'U-09', 'U-10', 'U-11', 'U-12', 'U-13',
  'U-14', 'U-15', 'U-16', 'U-17', 'U-18', 'U-19', 'U-20', 'U-21', 'U-22', 'U-23', 'U-24', 'U-25',
] as const;
export type UncertaintyId = (typeof uncertaintyIds)[number];

export type UncertaintyValue = string | boolean;

export interface UncertaintySetting {
  readonly location: 'profile' | 'register';
  /** JSON pointer into the company fiscal profile, for `location: 'profile'`. */
  readonly profile_pointer?: string;
  readonly options: readonly UncertaintyValue[];
  /** `null` when there is deliberately no default (U-22). */
  readonly default: UncertaintyValue | null;
  /** A different default for one regime (U-02: N1 for RF01). */
  readonly default_by_regime?: Readonly<Partial<Record<'RF01' | 'RF19', UncertaintyValue>>>;
}

export interface UncertaintyItem {
  readonly id: UncertaintyId;
  readonly title: BilingualText;
  /** What ships until someone decides. */
  readonly default: BilingualText;
  /** How the product guards it. */
  readonly guard: BilingualText;
  readonly setting?: UncertaintySetting;
  /** Who can settle it. */
  readonly ask: 'commercialista' | 'aruba' | 'legislation';
  /** True for the items the plan marks "[reviewer, unverified]". */
  readonly reviewer_unverified?: boolean;
  readonly status: 'active' | 'out_of_v1';
  /** Where the item takes effect. */
  readonly used_by: readonly ('derivation' | 'cockpit' | 'calendar' | 'self_invoice' | 'export' | 'onboarding')[];
  readonly findings: readonly string[];
  /** Research references (`R:<report> §n`) and primary sources. */
  readonly sources: readonly string[];
}

const t = (it: string, en: string): BilingualText => Object.freeze({ it, en });

const items: readonly UncertaintyItem[] = [
  {
    id: 'U-01', title: t('Diciture del forfettario dal 1° gennaio 2027 (nuovo TUIR, artt. 232-243, D.Lgs. 117/2026)', 'Forfettario invoice wording from 1 January 2027 (new TUIR, arts. 232-243, D.Lgs. 117/2026)'),
    default: t('Resta la dicitura 2026 pubblicata dall\'Agenzia delle Entrate finché il commercialista non sceglie o l\'Agenzia non pubblica quella nuova.', 'Keep the 2026 wording published by the Agenzia delle Entrate until the commercialista chooses, or the Agenzia publishes new wording.'),
    guard: t('Un solo avviso per azienda a dicembre 2026; il cambio è un aggiornamento del rule pack.', 'One banner per company in December 2026; the switch is a rule-pack change.'),
    setting: { location: 'register', options: ['keep_2026_wording', 'dual_citation'], default: 'keep_2026_wording' },
    ask: 'commercialista', status: 'active', used_by: ['derivation'], findings: ['FISC-06'], sources: ['R:forfettario §2.2', 'https://www.normattiva.it/eli/id/2026/07/03/26G00131/ORIGINAL'],
  },
  {
    id: 'U-02', title: t('Natura della riga di rimborso dell\'imposta di bollo', 'Natura of the stamp-duty recharge line'),
    default: t('N2.2 per il forfettario; N1 (esclusa, art. 15 DPR 633/1972) per il regime ordinario.', 'N2.2 for the forfettario; N1 (excluded, art. 15 DPR 633/1972) for the standard regime.'),
    guard: t('Configurabile.', 'Configurable.'),
    setting: { location: 'register', options: ['N2.2', 'N1'], default: 'N2.2', default_by_regime: { RF01: 'N1' } },
    ask: 'commercialista', status: 'active', used_by: ['derivation'], findings: ['FISC-02'], sources: ['R:forfettario §7.4', 'R:fatturapa-sdi-rules §15'],
  },
  {
    id: 'U-03', title: t('Bollo a carico dell\'emittente: i 2 euro entrano nell\'importo totale del documento?', 'Absorbed stamp duty: are the 2 euro part of the document total?'),
    default: t('Non inclusi.', 'Not included.'),
    guard: t('Avviso.', 'Warning.'),
    // The question is whether an absorbed duty is in ImportoTotaleDocumento; only "not included" is implemented.
    // Who bears the duty is the profile's stamp_duty_policy (forfettario or ordinario) or the per-invoice override, not this item.
    setting: { location: 'register', options: ['not_included'], default: 'not_included' },
    ask: 'commercialista', status: 'active', used_by: ['derivation'], findings: ['API-02'], sources: ['R:forfettario §7.1', 'R:fatturapa-sdi-rules §6'],
  },
  {
    id: 'U-04', title: t('Rivalsa e contributi cassa nel calcolo della soglia di 77,47 euro del bollo', 'Recharge and cassa amounts toward the 77.47 euro stamp-duty threshold'),
    default: t('Inclusi (lettura prudente): applicare il bollo senza necessità costa 2 euro, ometterlo espone a sanzioni.', 'Included (conservative reading): applying the stamp duty unnecessarily costs 2 euro, omitting it exposes the issuer to penalties.'),
    guard: t('Spiegazione.', 'Explanation.'),
    setting: { location: 'register', options: ['include', 'exclude'], default: 'include' },
    ask: 'commercialista', status: 'active', used_by: ['derivation'], findings: ['FISC-02'], sources: ['R:forfettario §7.3', 'R:fatturapa-sdi-rules §15'],
  },
  {
    id: 'U-05', title: t('Forfettario, servizi a imprese UE: Natura N2.2 o N2.1', 'Forfettario, services to EU businesses: Natura N2.2 or N2.1'),
    default: t('N2.2.', 'N2.2.'), guard: t('Configurabile.', 'Configurable.'),
    setting: { location: 'profile', profile_pointer: '/forfettario/eu_services_nature', options: ['N2.2', 'N2.1'], default: 'N2.2' },
    ask: 'commercialista', status: 'active', used_by: ['derivation'], findings: ['FISC-04'], sources: ['R:forfettario §7.5', 'R:fatturapa-sdi-rules §12'],
  },
  {
    id: 'U-06', title: t('Codifica della rivalsa INPS 4%: blocco cassa TC22 o riga', 'Encoding of the 4% INPS recharge: TC22 cassa block or a line'),
    default: t('Blocco cassa (come lo strumento web dell\'Agenzia delle Entrate).', 'Cassa block (as in the Agenzia delle Entrate web tool).'),
    guard: t('Configurabile.', 'Configurable.'),
    setting: { location: 'register', options: ['cassa_block', 'line'], default: 'cassa_block' },
    ask: 'commercialista', status: 'active', used_by: ['derivation'], findings: [], sources: ['R:forfettario §7.3'],
  },
  {
    id: 'U-07', title: t('Contributo integrativo della cassa nei ricavi per le soglie', 'Cassa integrativo counted as revenue for the thresholds'),
    default: t('Escluso.', 'Excluded.'), guard: t('Configurabile per cassa.', 'Configurable per cassa.'),
    setting: { location: 'register', options: ['exclude', 'include'], default: 'exclude' },
    ask: 'commercialista', status: 'active', used_by: ['cockpit'], findings: [], sources: ['R:forfettario §4.7'],
  },
  {
    id: 'U-08', title: t('Codice tributo F24 dell\'IVA trimestrale in reverse charge dei forfettari', 'F24 code of the forfettari\'s quarterly reverse-charge VAT'),
    default: t('"Da confermare".', '"To be confirmed".'), guard: t('Mai inventato.', 'Never invented.'),
    ask: 'commercialista', status: 'active', used_by: ['calendar', 'self_invoice'], findings: ['FISC-07'], sources: ['R:forfettario §2.1'],
  },
  {
    id: 'U-09', title: t('Data di incasso con un processore di pagamento (Stripe, PayPal)', 'Collection date with a payment processor (Stripe, PayPal)'),
    default: t('La data del saldo presso il processore.', 'The processor balance date.'), guard: t('Modificabile per incasso.', 'Editable per collection.'),
    ask: 'commercialista', status: 'active', used_by: ['cockpit'], findings: [], sources: ['R:forfettario §4.1'],
  },
  {
    id: 'U-10', title: t('RegimeFiscale del fornitore estero in TD17, TD18 e TD19', 'RegimeFiscale of the foreign supplier in TD17, TD18 and TD19'),
    default: t('RF18.', 'RF18.'), guard: t('Configurabile.', 'Configurable.'),
    setting: { location: 'register', options: ['RF18', 'RF01'], default: 'RF18' },
    ask: 'commercialista', status: 'active', used_by: ['self_invoice'], findings: ['FISC-07'], sources: ['R:fatturapa-sdi-rules §12'],
  },
  {
    id: 'U-11', title: t('Mappatura delle righe dei quadri LM, RR e RS', 'Line mapping of the LM, RR and RS return sections'),
    default: t('Solo bozza.', 'Draft only.'), guard: t('Filigrana "bozza".', '"bozza" watermark.'),
    ask: 'commercialista', status: 'active', used_by: ['export'], findings: [], sources: ['R:forfettario §5'],
  },
  {
    id: 'U-12', title: t('Acconto INPS della Gestione separata all\'80% (40+40) e causali PXX/P10', 'Gestione separata INPS advance of 80% (40+40) and the PXX/P10 codes'),
    default: t('Come indicato dalle fonti secondarie.', 'As stated by secondary sources.'), guard: t('Etichetta "Stima".', '"Stima" label.'),
    ask: 'commercialista', status: 'active', used_by: ['cockpit', 'calendar'], findings: [], sources: ['R:forfettario §6.1'],
  },
  {
    id: 'U-13', title: t('Causale pagamento predefinita della ritenuta dei professionisti', 'Default CausalePagamento of professionals\' withholding'),
    default: t('A (prestazioni di lavoro autonomo).', 'A (self-employed work).'), guard: t('Configurabile.', 'Configurable.'),
    setting: { location: 'profile', profile_pointer: '/ordinario/withholding/causale', options: [], default: 'A' },
    ask: 'commercialista', status: 'active', used_by: ['derivation'], findings: ['FISC-03'], sources: ['R:fatturapa-sdi-rules §4.4'],
  },
  {
    id: 'U-14', title: t('Nota di credito: effetto sui ricavi per cassa e bollo sul TD04', 'Credit note: effect on cash revenue, and stamp duty on TD04'),
    default: t('Ricavi ridotti quando rimborsati; bollo sopra 77,47 euro.', 'Revenue reduced when refunded; stamp duty above 77.47 euro.'),
    guard: t('Avviso.', 'Warning.'),
    setting: { location: 'register', options: ['apply', 'skip'], default: 'apply' },
    ask: 'commercialista', status: 'active', used_by: ['derivation', 'cockpit'], findings: [], sources: ['R:forfettario §7.7'],
  },
  {
    id: 'U-15', title: t('Gestione del rifiuto della PA (EC02)', 'Handling of a public administration refusal (EC02)'),
    default: t('Fuori dalla v1.', 'Out of v1.'), guard: t('Nessuna.', 'None.'),
    ask: 'commercialista', status: 'out_of_v1', used_by: [], findings: [], sources: ['R:fatturapa-sdi-rules §14'],
  },
  {
    id: 'U-16', title: t('Soglie del DDL Bilancio 2027 (100.000 euro reddito e 85.000 IVA; uscite a 115.000 e 100.000; tetto 35.000 euro)', 'DDL Bilancio 2027 thresholds (100,000 euro income and 85,000 VAT; exits at 115,000 and 100,000; 35,000 euro cap)'),
    default: t('Solo i valori in vigore: nessun valore del DDL nel rule pack.', 'Only the values in force: no DDL value in the rule pack.'),
    guard: t('Si pubblicano dopo la Gazzetta Ufficiale.', 'Shipped after publication in the Gazzetta Ufficiale.'),
    ask: 'legislation', status: 'active', used_by: ['cockpit'], findings: [], sources: ['R:forfettario §2.3'],
  },
  {
    id: 'U-17', title: t('Fatture che arrivano a KRRH6B9 prima che il cedente sia attivo', 'Invoices reaching KRRH6B9 before the cedente is active'),
    default: t('Controllo d\'ordine nella checklist.', 'Order guard in the checklist.'), guard: t('Da chiedere ad Aruba (Q-6).', 'To ask Aruba (Q-6).'),
    ask: 'aruba', status: 'active', used_by: ['onboarding'], findings: [], sources: ['R:aruba-api §9.2'],
  },
  {
    id: 'U-18', title: t('Ambito del divieto di invio tramite SdI per le prestazioni sanitarie', 'Scope of the SdI ban on health services'),
    default: t('Un indicatore del profilo impostato dall\'utente.', 'A profile flag set by the user.'), guard: t('Spiegazione con la fonte.', 'Explanation with the source.'),
    setting: { location: 'profile', profile_pointer: '/health_professional', options: [true, false], default: null },
    ask: 'commercialista', status: 'active', used_by: ['derivation', 'onboarding'], findings: [], sources: ['R:forfettario §7.6', 'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.legislativo:2025-06-12;81~art2'],
  },
  {
    id: 'U-19', title: t('Il bollo addebitato entra nella base della rivalsa o della cassa?', 'Is the recharged stamp duty part of the recharge or cassa base?'),
    default: t('Escluso: la rivalsa si calcola sui soli compensi.', 'Excluded: the recharge is computed on fees only.'), guard: t('Configurabile.', 'Configurable.'),
    setting: { location: 'profile', profile_pointer: '/forfettario/recharge_in_social_security_base', options: [false, true], default: false },
    ask: 'commercialista', status: 'active', used_by: ['derivation'], findings: ['FISC-02'], sources: ['R:forfettario §4.5', 'R:forfettario §4.7'],
  },
  {
    id: 'U-20', title: t('Dicitura "Inversione contabile" sui servizi del forfettario a imprese UE', '"Inversione contabile" wording on forfettario services to EU businesses'),
    default: t('Inclusa come terza Causale.', 'Included as a third Causale.'), guard: t('Configurabile; da esaminare con U-05.', 'Configurable; to review with U-05.'),
    setting: { location: 'profile', profile_pointer: '/forfettario/eu_services_reverse_charge_note', options: [true, false], default: true },
    ask: 'commercialista', reviewer_unverified: true, status: 'active', used_by: ['derivation'], findings: ['FISC-04'], sources: ['R:forfettario §7.5'],
  },
  {
    id: 'U-21', title: t('Frequenza dei versamenti IVA in reverse charge dei forfettari: trimestrale (c. 58 lett. e-bis) o mensile (c. 60)', 'Frequency of the forfettari\'s reverse-charge VAT payments: quarterly (c. 58 lett. e-bis) or monthly (c. 60)'),
    default: t('Trimestrale.', 'Quarterly.'), guard: t('Etichetta "da verificare" nel calendario.', '"da verificare" label in the calendar.'),
    ask: 'commercialista', status: 'active', used_by: ['calendar'], findings: ['FISC-07'], sources: ['R:forfettario §2.1'],
  },
  {
    id: 'U-22', title: t('Identificativo segnaposto per i consumatori esteri senza codice fiscale', 'Placeholder identifier for foreign consumers with no tax ID'),
    default: t('Nessun valore predefinito: lo imposta l\'azienda una volta, con un valore suggerito "in uso nella prassi, da confermare".', 'No default: the company sets it once, with a suggested value shown as "in use in practice, to be confirmed".'),
    guard: t('Voce in defaults_applied e avviso a ogni uso.', 'A defaults_applied entry and a warning on each use.'),
    setting: { location: 'profile', profile_pointer: '/foreign_consumer_placeholder', options: [], default: null },
    ask: 'commercialista', reviewer_unverified: true, status: 'active', used_by: ['derivation'], findings: ['FISC-08'], sources: ['R:fatturapa-sdi-rules §12'],
  },
  {
    id: 'U-23', title: t('Dicitura c. 67 "non soggetta a ritenuta" sulle fatture del forfettario per attività d\'impresa', 'The c. 67 "not subject to withholding" wording on forfettario invoices for business activity'),
    default: t('Inclusa.', 'Included.'), guard: t('Configurabile.', 'Configurable.'),
    setting: { location: 'profile', profile_pointer: '/forfettario/c67_on_business_invoices', options: [true, false], default: true },
    ask: 'commercialista', status: 'active', used_by: ['derivation'], findings: ['FISC-03'], sources: ['R:forfettario §7.1'],
  },
  {
    id: 'U-24', title: t('La numerazione deve seguire l\'ordine delle date nella serie?', 'Must invoice numbers follow date order within a series?'),
    default: t('Solo un avviso.', 'A warning only.'), guard: t('Conferma del commercialista.', 'Confirmed by the commercialista.'),
    setting: { location: 'register', options: ['warning', 'off'], default: 'warning' },
    ask: 'commercialista', reviewer_unverified: true, status: 'active', used_by: ['derivation'], findings: ['FISC-01'], sources: ['R:fatturapa-sdi-rules §13'],
  },
  {
    id: 'U-25', title: t('Data predefinita di TD17, TD18 e TD19 per caso', 'Default date of TD17, TD18 and TD19 per case'),
    default: t('Servizi UE: data di ricezione della fattura del fornitore; extra UE: data dell\'operazione.', 'EU services: receipt date of the supplier invoice; non-EU: date of the operation.'),
    guard: t('Spiegazione mostrata con il valore predefinito.', 'An explanation shown with the default.'),
    ask: 'commercialista', status: 'active', used_by: ['self_invoice'], findings: ['FISC-07'], sources: ['R:forfettario §8.3'],
  },
];

/** The register, in ID order. */
export const UNCERTAINTY_REGISTER: readonly UncertaintyItem[] = deepFreeze(items);

export function uncertaintyItem(id: UncertaintyId): UncertaintyItem {
  const item = UNCERTAINTY_REGISTER.find(entry => entry.id === id);
  if (!item) throw new RangeError(`Unknown uncertainty item: ${id}`);
  return item;
}

/** A company's choice for one item: a value (for `register` settings) and the commercialista's sign-off. */
export interface UncertaintyChoice {
  readonly value?: UncertaintyValue;
  readonly verified_by_accountant?: boolean;
  readonly verified_at?: CivilDate;
}
export type UncertaintyChoices = Partial<Readonly<Record<UncertaintyId, UncertaintyChoice>>>;

const choiceSchema = z.strictObject({
  value: z.union([z.string().min(1).max(40), z.boolean()]).optional(),
  verified_by_accountant: z.boolean().optional(),
  verified_at: civilDateSchema.optional(),
});
/**
 * The company's register choices. A `value` is accepted only for an item whose setting lives in the
 * register, and only among its options; profile settings are changed in the profile.
 */
export const uncertaintyChoicesSchema = z.partialRecord(z.enum(uncertaintyIds), choiceSchema).superRefine((choices, ctx) => {
  for (const [id, choice] of Object.entries(choices) as Array<[UncertaintyId, UncertaintyChoice | undefined]>) {
    if (choice?.value === undefined) continue;
    const setting = uncertaintyItem(id).setting;
    if (!setting || setting.location !== 'register' || !setting.options.includes(choice.value)) {
      ctx.addIssue({ code: 'custom', message: 'invalid_option', path: [id, 'value'], input: choice.value, params: { options: setting?.location === 'register' ? [...setting.options] : [] } });
    }
  }
}).meta({ description: 'The company\'s choices for the fiscal uncertainty register (plan §3.9): values of register settings and the "verificato dal commercialista" toggles.' });

export interface ResolvedRegisterSetting {
  readonly value: UncertaintyValue;
  readonly is_default: boolean;
  readonly verified_by_accountant: boolean;
}

/** The value in effect for a `register` setting: the company's choice, else the (regime) default. */
export function resolveRegisterSetting(id: UncertaintyId, choices: UncertaintyChoices | undefined, regime?: 'RF01' | 'RF19'): ResolvedRegisterSetting {
  const setting = uncertaintyItem(id).setting;
  if (!setting || setting.location !== 'register' || setting.default === null) throw new RangeError(`${id} has no register setting`);
  const fallback = (regime !== undefined ? setting.default_by_regime?.[regime] : undefined) ?? setting.default;
  const choice = choices?.[id];
  const chosen = choice?.value !== undefined && setting.options.includes(choice.value) ? choice.value : undefined;
  return { value: chosen ?? fallback, is_default: chosen === undefined || chosen === fallback, verified_by_accountant: choice?.verified_by_accountant === true };
}

/** Whether the company's commercialista has verified an item. */
export const isVerifiedByAccountant = (id: UncertaintyId, choices: UncertaintyChoices | undefined) => choices?.[id]?.verified_by_accountant === true;
