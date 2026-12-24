import { useId } from 'react';
import { DRAFT_SCOPES, ISSUE_SCOPES, READ_SCOPES, type OperationScope } from '@openfatture/domain/access';
import { useI18n } from '@/i18n';
import { CheckField } from '@/components/form-fields';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';

const deliveryRead = 'delivery_notes:read' as const;
const deliveryWrite = 'delivery_notes:write' as const;
const deliveryIssue = 'delivery_notes:issue' as const;
const foreignRead = 'self_invoices:read' as const;
const foreignWrite = 'self_invoices:write' as const;
const recurrenceRead = 'recurring_invoices:read' as const;
const recurrenceWrite = 'recurring_invoices:write' as const;
const quoteRead = 'quotes:read' as const;
const quoteWrite = 'quotes:write' as const;
const quoteDecide = 'quotes:decide' as const;
const messageRead = 'communications:read' as const;
const messageWrite = 'communications:write' as const;
const statementRead = 'statements:read' as const;
const statementWrite = 'statements:write' as const;
const moneyRead = 'collections:read' as const;
const moneyWrite = 'collections:write' as const;
const usageScope = 'usage:read' as const;
const exportScope = 'exports:read' as const;
const importScope = 'invoice_imports:write' as const;
const compareFiles = 'invoice_submissions:read' as const;
const followUp = 'transmissions:write' as const;
const eventScope = 'events:read' as const;
const reviewScope = 'received_invoices:review' as const;
const receivedScope = 'received_invoices:read' as const;
const PRESETS = {
  read: READ_SCOPES,
  draft: DRAFT_SCOPES,
  issue: ISSUE_SCOPES,
  crm: ['customers:write'],
  dispatch: ['invoices:send'],
} as const satisfies Record<string, readonly OperationScope[]>;
type Preset = keyof typeof PRESETS;
type Resource = 'company' | 'customers' | 'products' | 'invoices';
const resources: Resource[] = ['company', 'customers', 'products', 'invoices'];
const matches = (current: readonly string[], preset: readonly string[]) => preset.length === current.length && preset.every(scope => current.includes(scope));

/** Employee and integration permissions share a vocabulary. Sending by ID never grants a read. */
export function ScopeEditor({ value, onChange, profileWrite = false, webhookAccess = false, agent = false, codes = false, cap = codes ? 19 : 9 }: {
  value: readonly OperationScope[]; onChange: (value: OperationScope[]) => void; profileWrite?: boolean; webhookAccess?: boolean; agent?: boolean; codes?: boolean; cap?: number;
}) {
  const { t } = useI18n();
  const id = useId();
  const presets = (Object.keys(PRESETS) as Preset[]).filter(key => !agent || (key !== 'dispatch' && key !== 'issue'));
  const selected = presets.find(key => matches(value, PRESETS[key])) ?? '';
  const issue = value.includes('invoices:issue');
  const full = value.length >= cap;
  const update = (remove: OperationScope[], add?: OperationScope) => {
    const next = [...value.filter(scope => !remove.includes(scope)), ...(add ? [add] : [])];
    if (next.length <= cap) onChange(next);
  };
  return <section className="scope-editor" aria-label={t('access.label')}>
    <div className="scope-row">
      <label htmlFor={id}>{t('access.preset')}</label>
      <NativeSelect id={id} value={selected} onChange={event => onChange(event.target.value ? [...PRESETS[event.target.value as Preset]] : [])}>
        <NativeSelectOption value="">{t('access.presets.custom')}</NativeSelectOption>
        {presets.map(key => <NativeSelectOption key={key} value={key}>{t(`access.presets.${key}`)}</NativeSelectOption>)}
      </NativeSelect>
    </div>
    <p className="field-hint">{t('access.scopeHint')}</p>
    {full && <p className="field-hint" role="status">{t('files.scopeLimit', { number: cap })}</p>}
    <div className="scope-grid">{resources.map(resource => {
      const read = `${resource}:read` as const;
      const write = `${resource}:write` as const;
      const implied = resource === 'invoices' && issue;
      const grant = value.includes(write) ? write : value.includes(read) || implied ? read : '';
      const editable = resource !== 'company' || (profileWrite && !agent);
      const input = id + resource;
      return <div key={resource} className="scope-row">
        <label htmlFor={input}>{t(`access.resources.${resource}`)}
          {codes && grant && <code>{grant}</code>}
          {implied && grant === read && <small>{t('access.implied')}</small>}
        </label>
        <NativeSelect id={input} disabled={full && !grant} value={grant} onChange={event => update([read, write], event.target.value as OperationScope || undefined)}>
          <NativeSelectOption value="" disabled={implied}>{t('access.permissions.none')}</NativeSelectOption>
          <NativeSelectOption value={read}>{t('access.permissions.read')}</NativeSelectOption>
          {editable && <NativeSelectOption value={write}>{t(resource === 'invoices' ? 'access.permissions.draft' : 'access.permissions.write')}</NativeSelectOption>}
        </NativeSelect>
      </div>;
    })}</div>
    <CheckField disabled={full && !value.includes(receivedScope)} checked={value.includes(receivedScope)} onChange={event => update([receivedScope, reviewScope], event.target.checked ? receivedScope : undefined)}>
      {t('access.resources.received')}{codes && <code>{receivedScope}</code>}
    </CheckField>
    {!agent && <CheckField disabled={!value.includes(receivedScope) || (full && !value.includes(reviewScope))}
      checked={value.includes(reviewScope)} onChange={event => update([reviewScope], event.target.checked ? reviewScope : undefined)}>
      {t('purchases.permission')}{codes && <code>{reviewScope}</code>}
    </CheckField>}
    {(!codes || webhookAccess) && !agent && <>
      <CheckField disabled={full && !value.includes(messageRead) && !value.includes(messageWrite)}
        checked={value.includes(messageRead) || value.includes(messageWrite)} onChange={event => update([messageRead, messageWrite], event.target.checked ? messageRead : undefined)}>
        {t('messageAccess.read')}{codes && <code>{messageRead}</code>}
      </CheckField>
      <CheckField disabled={!value.includes(messageRead) && !value.includes(messageWrite)} checked={value.includes(messageWrite)}
        onChange={event => update([messageRead, messageWrite], event.target.checked ? messageWrite : messageRead)}>
        {t('messageAccess.write')}{codes && <code>{messageWrite}</code>}
      </CheckField>
    </>}
    <CheckField disabled={full && !value.includes(eventScope)} checked={value.includes('events:read')} onChange={event => update(['events:read'], event.target.checked ? 'events:read' : undefined)}>
      {t('access.eventRead')}{codes && <code>{eventScope}</code>}
    </CheckField>
    <CheckField disabled={full && !value.includes(compareFiles)} checked={value.includes(compareFiles)}
      onChange={event => update([compareFiles], event.target.checked ? compareFiles : undefined)}>
      {t('files.permission')}{codes && <code>{compareFiles}</code>}
    </CheckField>
    {!agent && <CheckField disabled={full && !value.includes(followUp)} checked={value.includes(followUp)} onChange={event => update([followUp], event.target.checked ? followUp : undefined)}>
      {t('exceptions.permission')}{codes && <code>{followUp}</code>}
    </CheckField>}
    {(!codes || webhookAccess) && !agent && <div className="scope-row">
      <label htmlFor={id + 'money'}>{t('cash.permission')}</label>
      <NativeSelect id={id + 'money'} disabled={full && !value.includes(moneyRead) && !value.includes(moneyWrite)}
        value={value.includes(moneyWrite) ? moneyWrite : value.includes(moneyRead) ? moneyRead : ''}
        onChange={event => update([moneyRead, moneyWrite], event.target.value as OperationScope || undefined)}>
        <NativeSelectOption value="">{t('access.permissions.none')}</NativeSelectOption>
        <NativeSelectOption value={moneyRead}>{t('access.permissions.read')}{codes && ' · ' + moneyRead}</NativeSelectOption>
        <NativeSelectOption value={moneyWrite}>{t('cash.write')}{codes && ' · ' + moneyWrite}</NativeSelectOption>
      </NativeSelect>
    </div>}
    {(!codes || webhookAccess) && !agent && <>
      <div className="scope-row">
        <label htmlFor={id + 'foreign'}>{t('foreignAccess.label')}</label>
        <NativeSelect id={id + 'foreign'} disabled={full && !value.includes(foreignRead) && !value.includes(foreignWrite)}
          value={value.includes(foreignWrite) ? foreignWrite : value.includes(foreignRead) ? foreignRead : ''}
          onChange={event => update([foreignRead, foreignWrite], event.target.value as OperationScope || undefined)}>
          <NativeSelectOption value="">{t('access.permissions.none')}</NativeSelectOption>
          <NativeSelectOption value={foreignRead}>{t('foreignAccess.read')}{codes && ' · ' + foreignRead}</NativeSelectOption>
          <NativeSelectOption value={foreignWrite}>{t('foreignAccess.write')}{codes && ' · ' + foreignWrite}</NativeSelectOption>
        </NativeSelect>
        <p className="field-hint">{t('foreignAccess.hint')}</p>
      </div>
      <div className="scope-row">
        <label htmlFor={id + 'recurring'}>{t('recurringAccess.label')}</label>
        <NativeSelect id={id + 'recurring'} disabled={full && !value.includes(recurrenceRead) && !value.includes(recurrenceWrite)}
          value={value.includes(recurrenceWrite) ? recurrenceWrite : value.includes(recurrenceRead) ? recurrenceRead : ''}
          onChange={event => update([recurrenceRead, recurrenceWrite], event.target.value as OperationScope || undefined)}>
          <NativeSelectOption value="">{t('access.permissions.none')}</NativeSelectOption>
          <NativeSelectOption value={recurrenceRead}>{t('recurringAccess.read')}{codes && ' · ' + recurrenceRead}</NativeSelectOption>
          <NativeSelectOption value={recurrenceWrite}>{t('recurringAccess.write')}{codes && ' · ' + recurrenceWrite}</NativeSelectOption>
        </NativeSelect>
        <p className="field-hint">{t('recurringAccess.hint')}</p>
      </div>
      <div className="scope-row">
        <label htmlFor={id + 'quotes'}>{t('quoteAccess.label')}</label>
        <NativeSelect id={id + 'quotes'} disabled={full && !value.includes(quoteRead) && !value.includes(quoteWrite)}
          value={value.includes(quoteWrite) ? quoteWrite : value.includes(quoteRead) ? quoteRead : ''}
          onChange={event => update([quoteRead, quoteWrite], event.target.value as OperationScope || undefined)}>
          <NativeSelectOption value="">{value.includes(quoteDecide) ? t('quoteAccess.implied') : t('access.permissions.none')}</NativeSelectOption>
          <NativeSelectOption value={quoteRead}>{t('quoteAccess.read')}{codes && ' · ' + quoteRead}</NativeSelectOption>
          <NativeSelectOption value={quoteWrite}>{t('quoteAccess.write')}{codes && ' · ' + quoteWrite}</NativeSelectOption>
        </NativeSelect>
      </div>
      <CheckField disabled={full && !value.includes(quoteDecide)} checked={value.includes(quoteDecide)}
        onChange={event => update([quoteDecide], event.target.checked ? quoteDecide : undefined)}>
        {t('quoteAccess.decide')}{codes && <code>{quoteDecide}</code>}
      </CheckField>
      <div className="scope-row">
        <label htmlFor={id + 'delivery'}>{t('transportAccess.label')}</label>
        <NativeSelect id={id + 'delivery'} disabled={full && !value.includes(deliveryRead) && !value.includes(deliveryWrite)}
          value={value.includes(deliveryWrite) ? deliveryWrite : value.includes(deliveryRead) ? deliveryRead : ''}
          onChange={event => update([deliveryRead, deliveryWrite], event.target.value as OperationScope || undefined)}>
          <NativeSelectOption value="">{value.includes(deliveryIssue) ? t('transportAccess.implied') : t('access.permissions.none')}</NativeSelectOption>
          <NativeSelectOption value={deliveryRead}>{t('transportAccess.read')}{codes && ' · ' + deliveryRead}</NativeSelectOption>
          <NativeSelectOption value={deliveryWrite}>{t('transportAccess.write')}{codes && ' · ' + deliveryWrite}</NativeSelectOption>
        </NativeSelect>
      </div>
      <CheckField disabled={full && !value.includes(deliveryIssue)} checked={value.includes(deliveryIssue)}
        onChange={event => update([deliveryIssue], event.target.checked ? deliveryIssue : undefined)}>
        {t('transportAccess.issue')}{codes && <code>{deliveryIssue}</code>}
      </CheckField>
      {(value.includes(deliveryWrite) || value.includes(deliveryIssue)) && !value.includes('customers:read') && !value.includes('customers:write') &&
        <p className="field-hint">{t('transportAccess.customer')}</p>}
    </>}
    {(!codes || webhookAccess) && !agent && <div className="scope-row">
      <label htmlFor={id + 'statements'}>{t('statementAccess.label')}</label>
      <NativeSelect id={id + 'statements'} disabled={full && !value.includes(statementRead) && !value.includes(statementWrite)}
        value={value.includes(statementWrite) ? statementWrite : value.includes(statementRead) ? statementRead : ''}
        onChange={event => update([statementRead, statementWrite], event.target.value as OperationScope || undefined)}>
        <NativeSelectOption value="">{t('access.permissions.none')}</NativeSelectOption>
        <NativeSelectOption value={statementRead}>{t('statementAccess.read')}{codes && ' · ' + statementRead}</NativeSelectOption>
        <NativeSelectOption value={statementWrite}>{t('statementAccess.write')}{codes && ' · ' + statementWrite}</NativeSelectOption>
      </NativeSelect>
    </div>}
    {webhookAccess && !agent && <>
      <CheckField disabled={full && !value.includes(usageScope)} checked={value.includes(usageScope)}
        onChange={event => update([usageScope], event.target.checked ? usageScope : undefined)}>
        {t('apps.permission')}<code>{usageScope}</code>
      </CheckField>
      <CheckField disabled={full && !value.includes(exportScope)} checked={value.includes(exportScope)}
        onChange={event => update(event.target.checked ? [] : [exportScope, importScope], event.target.checked ? exportScope : undefined)}>
        {t('archive.permission')}<code>{exportScope}</code>
      </CheckField>
      <CheckField disabled={!value.includes(exportScope) || (full && !value.includes(importScope))} checked={value.includes(importScope)}
        onChange={event => update([importScope], event.target.checked ? importScope : undefined)}>
        {t('archive.uploadPermission')}<code>{importScope}</code>
      </CheckField>
    </>}
    {webhookAccess && !agent && (['webhooks:write', 'webhooks:replay'] as const).map(scope =>
      <CheckField key={scope} disabled={full && !value.includes(scope)} checked={value.includes(scope)} onChange={event => update([scope], event.target.checked ? scope : undefined)}>
        {t(scope === 'webhooks:write' ? 'access.hookManage' : 'access.hookReplay')}{codes && <code>{scope}</code>}
      </CheckField>)}
    {!agent && <div className="scope-actions">{(['issue', 'send'] as const).map(action => {
      const scope = `invoices:${action}` as const;
      return <CheckField key={scope} disabled={full && !value.includes(scope)} checked={value.includes(scope)} onChange={event => update([scope], event.target.checked ? scope : undefined)}>
        {t(`access.permissions.${action}`)}{codes && <code>{scope}</code>}
      </CheckField>;
    })}</div>}
    {value.includes('invoices:send') && !value.some(scope => scope.startsWith('invoices:') && scope !== 'invoices:send') &&
      <p className="field-hint">{t('access.sendOnly')}</p>}
  </section>;
}
