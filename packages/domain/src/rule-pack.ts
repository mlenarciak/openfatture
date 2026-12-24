/**
 * The shape of a fiscal rule pack (plan §3.10, ADR-0014). The packs themselves are typed data in
 * `packages/domain/rules/IT/{2026,2027}.ts`.
 *
 * Every parameter carries its `value`, the dates it is in force (`effective_to` inclusive; open when
 * absent), the `source_url` it comes from, a confidence (V verified, S secondary, U uncertain, P
 * pending legislation) and the date it was last reviewed. Code never hard-codes a fiscal parameter:
 * it reads the pack, and every derived field records the parameter's source in `defaults_applied`.
 */
import type { BilingualText, Confidence } from './codes/code-list.js';
import type { Natura } from './codes/natura.js';
import type { TipoDocumento } from './codes/tipo-documento.js';
import { isCivilDate, type CivilDate } from './civil-date.js';
import type { UncertaintyId } from './invoice/uncertainty.js';
import type { Decimal } from './money.js';

/** Plan "How to read the fiscal claims", plus P for pending legislation. */
export type RuleConfidence = Confidence | 'P';

export interface RuleParameter<T> {
  readonly value: T;
  readonly effective_from: CivilDate;
  /** Inclusive; absent while the parameter has no known end. */
  readonly effective_to?: CivilDate;
  readonly source_url: string;
  readonly confidence: RuleConfidence;
  readonly last_reviewed: CivilDate;
  /** The register item that makes this parameter a configurable default. */
  readonly uncertainty?: UncertaintyId;
  readonly note?: BilingualText;
}

/** The transmission adapters, for the latency allowance of the deadline guardrails (FISC-10). */
export const adapterIds = ['sandbox', 'manual', 'aruba', 'pec', 'sdi-direct'] as const;
export type AdapterId = (typeof adapterIds)[number];

/** The SdI rule set and XSD that apply on an SdI **reception** date (ARCH-10). */
export interface SdiRuleSet {
  readonly id: string;
  readonly xsd_version: string;
  readonly from: CivilDate;
  readonly to?: CivilDate;
  readonly source_url: string;
}

/** An ATECO 2007 coefficient group (L. 190/2014, Allegato 4). Codes match by prefix (`46.1` covers `46.19.01`). */
export interface CoefficientGroup {
  readonly id: string;
  readonly label: BilingualText;
  readonly coefficient: Decimal;
  readonly ateco_2007_prefixes: readonly string[];
}

/** An invoice wording: the AdE-published 2026 text, and from 2027 the dual-citation alternative (U-01). */
export interface Wording {
  readonly keep_2026_wording: string;
  readonly dual_citation?: string;
}
export type WordingOption = keyof Wording;

/** A recurring deadline, as a month-day in the pack's year (or the next year) before any roll-forward. */
export interface CalendarDeadline {
  readonly id: string;
  readonly label: BilingualText;
  readonly date: CivilDate;
  readonly uncertainty?: UncertaintyId;
}

export interface RulePack {
  /** For example `it-2026.1`: the `rules_version` prefix. */
  readonly version: string;
  readonly country: 'IT';
  readonly year: number;
  /** The invoice dates (`Data`) this pack derives. */
  readonly covers: { readonly from: CivilDate; readonly to: CivilDate };
  readonly last_reviewed: CivilDate;

  readonly forfettario: {
    /** Revenue of the previous year to enter or stay in the regime. */
    readonly revenue_cap: RuleParameter<Decimal>;
    /** Revenue collected in the year above which the regime ends immediately (VAT from the crossing operation). */
    readonly immediate_exit: RuleParameter<Decimal>;
    readonly staff_cost_cap: RuleParameter<Decimal>;
    readonly employment_income_cap: RuleParameter<Decimal>;
    readonly tax_rate: RuleParameter<Decimal>;
    readonly startup_tax_rate: RuleParameter<Decimal>;
    /** The start year plus the following four. */
    readonly startup_years: RuleParameter<number>;
    readonly coefficient_groups: RuleParameter<readonly CoefficientGroup[]>;
    readonly substitute_tax_f24_codes: RuleParameter<{ readonly first_advance: string; readonly second_advance: string; readonly balance: string }>;
    readonly advance_thresholds: RuleParameter<{ readonly none_below: Decimal; readonly single_payment_below: Decimal }>;
    /**
     * RiferimentoNormativo of a forfettario's N2.1 riepilogo group (services to a business abroad, not
     * territorial: art. 7-ter DPR 633/1972) instead of the regime's (U-05).
     */
    readonly eu_services_riferimento_normativo: RuleParameter<string>;
    /** The Causale diciture and the riepilogo RiferimentoNormativo, by invoice `Data`. */
    readonly wording: {
      readonly regime: RuleParameter<Wording>;
      readonly no_withholding_c67: RuleParameter<Wording>;
      readonly riferimento_normativo: RuleParameter<Wording>;
    };
  };

  readonly social_security: {
    /** The 4% INPS recharge (rivalsa), Gestione separata only. */
    readonly inps_recharge_rate: RuleParameter<Decimal>;
    readonly inps_recharge_description: RuleParameter<string>;
    /** INPS rates and amounts of the year; absent until INPS publishes them. */
    readonly inps?: {
      readonly gestione_separata_rate: RuleParameter<Decimal>;
      readonly gestione_separata_reduced_rate: RuleParameter<Decimal>;
      readonly gestione_separata_ceiling: RuleParameter<Decimal>;
      readonly minimum_income: RuleParameter<Decimal>;
      readonly full_year_contribution: RuleParameter<Decimal>;
      readonly artigiani_fixed_contribution: RuleParameter<Decimal>;
      readonly commercianti_fixed_contribution: RuleParameter<Decimal>;
      readonly artigiani_rate: RuleParameter<Decimal>;
      readonly commercianti_rate: RuleParameter<Decimal>;
      readonly ivs_rate_step_income: RuleParameter<Decimal>;
      readonly forfettario_reduction: RuleParameter<Decimal>;
      readonly gestione_separata_advance_share: RuleParameter<Decimal>;
    };
  };

  readonly stamp_duty: {
    readonly amount: RuleParameter<Decimal>;
    /** The bollo is due when the non-VAT amounts are strictly above this. */
    readonly threshold: RuleParameter<Decimal>;
    /** The Natura codes whose amounts count toward the threshold. */
    readonly natures: RuleParameter<readonly Natura[]>;
    readonly excluded_document_types: RuleParameter<readonly TipoDocumento[]>;
    readonly recharge_description: RuleParameter<string>;
    /** RiferimentoNormativo of an N1 (excluded, art. 15) riepilogo group. */
    readonly excluded_legal_reference: RuleParameter<string>;
    readonly payment_deadlines: RuleParameter<readonly CalendarDeadline[]>;
    /** Below this, Q1 (and then Q1 + Q2) may be paid with the next quarter. */
    readonly deferral_threshold: RuleParameter<Decimal>;
    readonly f24_codes: RuleParameter<Readonly<Record<'q1' | 'q2' | 'q3' | 'q4' | 'penalties' | 'interest', string>>>;
  };

  readonly vat: {
    readonly rates: RuleParameter<readonly Decimal[]>;
    /** A single purchase outside Italian VAT territorial scope. Never a general small-purchase exemption. */
    readonly foreign_outside_limit: RuleParameter<Decimal>;
    /** Mandatory wording of the chosen operation, separate from the operator's line references. */
    readonly operation_annotations: RuleParameter<Readonly<Record<'N5' | 'N3.6' | 'N4', string>>>;
    /**
     * The annotation a reverse-charge invoice carries in a Causale: an RF01 sale with Natura N6.x
     * (DPR 633/1972 art. 17 c. 5-6), and, per U-20, a forfettario's services to an EU business
     * (art. 21 c. 6-bis). The norm itself goes in the riepilogo RiferimentoNormativo.
     */
    readonly reverse_charge_annotation: RuleParameter<string>;
    /**
     * The example norm `vat.reverse_charge_reference_required` suggests for `legal_reference`
     * (construction subcontracting). `null` while the article in force for the invoice date is not
     * verified (from 2027 the TU IVA renumbers DPR 633/1972): the message then gives no article.
     */
    readonly reverse_charge_reference_example: RuleParameter<string | null>;
  };

  /** Rule set and XSD by expected SdI reception date. */
  readonly sdi: RuleParameter<readonly SdiRuleSet[]>;
  /** Days a transmission may take through each adapter (Aruba up to 24 h + 24 h; FISC-10). */
  readonly adapter_allowance_days: RuleParameter<Readonly<Record<AdapterId, number>>>;

  readonly deadlines: {
    /** An immediate invoice is transmitted within this many days of the operation. */
    readonly immediate_invoice_days: RuleParameter<number>;
    /** A deferred invoice (TD24) is transmitted by this day of the following month. */
    readonly deferred_invoice_day: RuleParameter<number>;
    /** TD17/18/19 by this day of the month after receipt or operation. */
    readonly foreign_purchase_day: RuleParameter<number>;
    readonly td29_days: RuleParameter<number>;
    /** A deadline on a Saturday, Sunday or public holiday moves to the next working day. */
    readonly roll_forward: RuleParameter<'next_business_day'>;
    /** Payments due between these month-days may be made by the last one. */
    readonly august_shift: RuleParameter<{ readonly from: string; readonly to: string }>;
    readonly calendar: RuleParameter<readonly CalendarDeadline[]>;
  };

  /** Pending legislation [P]: tracked here, with no value, until the Gazzetta Ufficiale publishes it. */
  readonly pending: readonly { readonly uncertainty: UncertaintyId; readonly summary: BilingualText; readonly source_url: string; readonly confidence: 'P' }[];
}

/** True when `parameter` is in force on `date`. */
export function isEffective(parameter: Pick<RuleParameter<unknown>, 'effective_from' | 'effective_to'>, date: CivilDate): boolean {
  if (!isCivilDate(date)) throw new RangeError(`Not a civil date: ${String(date)}`);
  return parameter.effective_from <= date && (parameter.effective_to === undefined || date <= parameter.effective_to);
}

/** The SdI rule set and XSD that apply on an SdI reception date, or `undefined` before the first one the pack lists. */
export function findSdiRuleSet(pack: RulePack, receptionDate: CivilDate): SdiRuleSet | undefined {
  return pack.sdi.value.find(entry => entry.from <= receptionDate && (entry.to === undefined || receptionDate <= entry.to));
}

/** The SdI rule set and XSD that apply on an SdI reception date. Throws `RangeError` when the pack lists none. */
export function sdiRuleSetFor(pack: RulePack, receptionDate: CivilDate): SdiRuleSet {
  const set = findSdiRuleSet(pack, receptionDate);
  if (!set) throw new RangeError(`No SdI rule set for ${receptionDate} in ${pack.version}`);
  return set;
}

/** The coefficient group of an ATECO 2007 code (`62.01.00`), by the longest matching prefix of its digits. */
export function coefficientGroupFor(pack: RulePack, ateco2007: string): CoefficientGroup | undefined {
  const digits = ateco2007.replace(/\./g, '');
  let best: { group: CoefficientGroup; length: number } | undefined;
  for (const group of pack.forfettario.coefficient_groups.value) {
    for (const prefix of group.ateco_2007_prefixes) {
      const prefixDigits = prefix.replace(/\./g, '');
      if (digits.startsWith(prefixDigits) && (!best || prefixDigits.length > best.length)) best = { group, length: prefixDigits.length };
    }
  }
  return best?.group;
}
