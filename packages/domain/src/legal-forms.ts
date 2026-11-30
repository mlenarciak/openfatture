/**
 * Legal forms of an issuer (plan §3.3 `LegalForm`, §2.1.2 Path S; UX-03).
 *
 * Each form says whether it is a natural person, whether it is registered in the Registro delle
 * Imprese (which makes the REA block and a PEC address required), and whether it may carry
 * professional withholding and a cassa block. A studio associato (associazione professionale)
 * invoices as a professional, with withholding and cassa, and has no REA; an association or other
 * entity has no REA requirement either.
 */
import type { BilingualText, Confidence } from './codes/code-list.js';

export const legalForms = ['individual', 'srl', 'srls', 'spa', 'sapa', 'snc', 'sas', 'cooperative', 'studio_associato', 'association', 'other_entity'] as const;
export type LegalForm = (typeof legalForms)[number];

export interface LegalFormEntry {
  readonly id: LegalForm;
  readonly label: BilingualText;
  /** A natural person (sole trader or professional): Nome + Cognome and a 16-character codice fiscale. */
  readonly natural_person: boolean;
  /**
   * Registered in the Registro delle Imprese as a company: the REA block (IscrizioneREA) and a PEC
   * address are required. An individual's own registration (impresa individuale) is optional data.
   */
  readonly registro_imprese: boolean;
  /** May invoice as a professional (lavoro autonomo): withholding and a cassa block are allowed. */
  readonly professional_allowed: boolean;
  /** Always invoices as a professional (a studio associato). */
  readonly professional_only: boolean;
}

const entry = (id: LegalForm, it: string, en: string, flags: Omit<LegalFormEntry, 'id' | 'label'>): LegalFormEntry => Object.freeze({ id, label: Object.freeze({ it, en }), ...flags });
const company = { natural_person: false, registro_imprese: true, professional_allowed: false, professional_only: false } as const;
const entity = { natural_person: false, registro_imprese: false, professional_allowed: false, professional_only: false } as const;

export const legalFormList: readonly LegalFormEntry[] = Object.freeze([
  entry('individual', 'Persona fisica (ditta individuale o professionista)', 'Individual (sole trader or professional)', { natural_person: true, registro_imprese: false, professional_allowed: true, professional_only: false }),
  entry('srl', 'Società a responsabilità limitata (SRL)', 'Limited liability company (SRL)', company),
  entry('srls', 'SRL semplificata (SRLS)', 'Simplified limited liability company (SRLS)', company),
  entry('spa', 'Società per azioni (SPA)', 'Joint-stock company (SPA)', company),
  entry('sapa', 'Società in accomandita per azioni (SAPA)', 'Partnership limited by shares (SAPA)', company),
  entry('snc', 'Società in nome collettivo (SNC)', 'General partnership (SNC)', company),
  entry('sas', 'Società in accomandita semplice (SAS)', 'Limited partnership (SAS)', company),
  entry('cooperative', 'Società cooperativa', 'Cooperative', company),
  entry('studio_associato', 'Studio associato o associazione professionale', 'Professional partnership (studio associato)', { natural_person: false, registro_imprese: false, professional_allowed: true, professional_only: true }),
  entry('association', 'Associazione', 'Association', entity),
  entry('other_entity', 'Altro ente (fondazione, comitato, ente non commerciale)', 'Other entity (foundation, committee, non-commercial body)', entity),
]);

const BY_ID = new Map(legalFormList.map(form => [form.id, form]));
export function legalFormEntry(id: LegalForm): LegalFormEntry {
  const found = BY_ID.get(id);
  if (!found) throw new RangeError(`Unknown legal form: ${String(id)}`);
  return found;
}

/** Where the legal-form rules come from. */
export const LEGAL_FORM_SOURCES: Readonly<Record<string, { rule: string; source_url: string; confidence: Confidence }>> = Object.freeze({
  rea: {
    rule: 'IscrizioneREA is filled for companies registered in the Registro delle Imprese (art. 2250 c.c.: the register office and number go on the company\'s acts and correspondence)',
    source_url: 'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:regio.decreto:1942-03-16;262~art2250',
    confidence: 'V',
  },
  pec: {
    rule: 'Companies registered in the Registro delle Imprese must have a PEC address (domicilio digitale): art. 16 c. 6 DL 185/2008. The research did not re-fetch the text [R:ade-setup §4.4]',
    source_url: 'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.legge:2008-11-29;185~art16',
    confidence: 'S',
  },
  studio_associato: {
    rule: 'Associations of professionals (art. 5 c. 3 lett. c TUIR) earn professional income: withholding and cassa apply, and they are not in the Registro delle Imprese (UX-03)',
    source_url: 'https://www.normattiva.it/uri-res/N2Ls?urn:nir:stato:decreto.del.presidente.della.repubblica:1986-12-22;917~art5',
    confidence: 'S',
  },
});
