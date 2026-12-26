/**
 * Schema and rule-set selection by **expected reception date** (ARCH-10, plan §3.5 L0, §3.10).
 *
 * SdI validates a file against the schema in force on the day it **receives** it, and the file
 * cannot declare a schema version (the root carries only `versione="FPR12"`). So OpenFatture picks the
 * XSD and the SdI rule set from the send date plus the adapter's latency allowance (Aruba 2 days, PEC 1,
 * manual and sandbox 0, from the rule pack), and checks again at send time: a document finalized on
 * 2027-01-09 and sent through Aruba is expected on 2027-01-11, so it is validated against XSD 1.2.4.
 *
 * XSD 1.2.4 is a strict superset of 1.2.3 (it adds RF21) [R:fatturapa-sdi-rules §0]. An adapter that
 * still declares 1.2.3 (Aruba, until it confirms 1.2.4; plan §4.2.1) adds 1.2.3 to `validate_with`,
 * so the file must pass both. OpenFatture never emits RF21, so its renders pass both.
 */
import { addDays, isCivilDate, sdiRuleSetFor, type AdapterId, type CivilDate, type RulePack, type SdiRuleSet } from '@openfatture/domain';
import { referenceSource, schemaIds, type SchemaId } from './reference-manifest.js';

export type XsdVersion = '1.2.3' | '1.2.4';
export const XSD_SCHEMA: Readonly<Record<XsdVersion, SchemaId>> = Object.freeze({ '1.2.3': 'fatturapa-1.2.3', '1.2.4': 'fatturapa-1.2.4' });

/** The FatturaPA XSD versions an adapter declares it emits (plan §4.2.1 `schemaVersions`); absent: whatever SdI runs. */
export const ADAPTER_XSD_VERSIONS: Readonly<Partial<Record<AdapterId, readonly XsdVersion[]>>> = Object.freeze({ aruba: Object.freeze(['1.2.3'] as const) });

export interface SchemaSelectionInput {
  /** The day the document is (or will be) handed to the adapter, Europe/Rome. */
  readonly send_date: CivilDate;
  readonly adapter: AdapterId;
  /** The rule pack that lists the SdI rule sets and the adapter allowances (`rulePackFor(date)`). */
  readonly rules: RulePack;
  /** Overrides `ADAPTER_XSD_VERSIONS` for the adapter. */
  readonly adapter_xsd_versions?: readonly XsdVersion[];
}

export interface SchemaSelection {
  readonly send_date: CivilDate;
  readonly adapter: AdapterId;
  readonly allowance_days: number;
  readonly expected_reception_date: CivilDate;
  /** The SdI rule set in force on the expected reception date (for example `sdi-1.8.5`). */
  readonly rule_set: SdiRuleSet;
  readonly xsd_version: XsdVersion;
  /** The in-force schema first, then any other version the adapter declares. */
  readonly validate_with: readonly SchemaId[];
}

const isXsdVersion = (value: string): value is XsdVersion => Object.hasOwn(XSD_SCHEMA, value);

/** The expected SdI reception date: the send date plus the adapter's latency allowance. */
export function expectedReceptionDate(sendDate: CivilDate, adapter: AdapterId, rules: RulePack): CivilDate {
  if (!isCivilDate(sendDate)) throw new RangeError(`Not a civil date: ${String(sendDate)}`);
  return addDays(sendDate, rules.adapter_allowance_days.value[adapter]);
}

/** Picks the XSD and the SdI rule set for a send (ARCH-10). Throws `RangeError` when the pack lists no rule set for the date. */
export function selectSchema(input: SchemaSelectionInput): SchemaSelection {
  const allowance = input.rules.adapter_allowance_days.value[input.adapter];
  const reception = expectedReceptionDate(input.send_date, input.adapter, input.rules);
  const ruleSet = sdiRuleSetFor(input.rules, reception);
  if (!isXsdVersion(ruleSet.xsd_version)) throw new RangeError(`No vendored schema for XSD ${ruleSet.xsd_version}`);
  const declared = input.adapter_xsd_versions ?? ADAPTER_XSD_VERSIONS[input.adapter] ?? [];
  const validate_with = [...new Set([XSD_SCHEMA[ruleSet.xsd_version], ...declared.map(version => XSD_SCHEMA[version])])];
  return { send_date: input.send_date, adapter: input.adapter, allowance_days: allowance, expected_reception_date: reception, rule_set: ruleSet, xsd_version: ruleSet.xsd_version, validate_with };
}

/**
 * SdI may receive a file on any day in the channel window, including the handoff day.
 * Match the active schema for the actual format on each day. The ordinary XSD advertised
 * by an adapter adds a requirement only for ordinary invoices. A gap or overlapping
 * periods in the pinned manifest must never silently select the newest schema.
 */
export function selectInvoiceSchemas(input: SchemaSelectionInput, format: 'FPR12' | 'FSM10') {
  const latest = selectSchema(input);
  const root = format === 'FSM10' ? 'FatturaElettronicaSemplificata' : 'FatturaElettronica';
  const schemas = new Set<SchemaId>();
  for (let offset = latest.allowance_days; offset >= 0; offset--) {
    const day = addDays(input.send_date, offset);
    const rules = sdiRuleSetFor(input.rules, day);
    const active = schemaIds.filter(id => {
      const entry = referenceSource(id);
      const period = entry.reception;
      return entry.root === root && period && period.from <= day && (!period.to || day <= period.to);
    });
    const [schema] = active;
    if (!schema || active.length !== 1 || (format === 'FPR12' && schema !== 'fatturapa-' + rules.xsd_version)) {
      throw new RangeError('Inconsistent ' + format + ' schema schedule for ' + day);
    }
    schemas.add(schema);
  }
  if (format === 'FPR12') for (const id of latest.validate_with) schemas.add(id);
  return { latest, schemas: [...schemas] };
}

/** True when a send now needs schemas the earlier validation did not cover (re-validate at send, ARCH-10). */
export function needsRevalidation(previous: Pick<SchemaSelection, 'validate_with'>, current: Pick<SchemaSelection, 'validate_with'>): boolean {
  return current.validate_with.some(schema => !previous.validate_with.includes(schema));
}
