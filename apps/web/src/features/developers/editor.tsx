import { useId } from 'react';
import { OPERATION_SCOPES, grants, ACCOUNT_SCOPES, MANAGEMENT_SCOPES, needsCeiling } from '@openfatture/domain/access';
import { useI18n } from '@/i18n';
import { CheckField, TextField } from '@/components/form-fields';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { ScopeEditor } from '../access/scopes';
import { delegatesKeys, restrictAgent, toggle, type Settings, type Target } from './policy';

type Edit = { target: Target; value: Settings; update: (value: Settings) => void };

export function Editor({ target, value, update }: Edit) {
  const { t } = useI18n();
  const id = useId();
  const { kind, mode, expiry, custom, agent } = value;
  const patch = (change: Partial<Settings>) => update({ ...value, ...change });
  const app = target.installation;
  const operational = kind === 'operational';
  return <>
    <TextField label={t('developers.name')} placeholder={t('developers.example')} value={value.name}
      required maxLength={80} autoComplete="off" onChange={event => patch({ name: event.target.value })} />
    <div className="dev-fields">
      {target.management && !app && <div className="text-field">
        <label htmlFor={id + 'kind'}>{t('developers.kind')}</label>
        <NativeSelect id={id + 'kind'} value={kind} onChange={event => patch({ kind: event.target.value as Settings['kind'] })}>
          <NativeSelectOption value="operational">{t('developers.operational')}</NativeSelectOption>
          <NativeSelectOption value="management">{t('developers.management')}</NativeSelectOption>
        </NativeSelect>
      </div>}
      {operational && <div className="text-field">
        <label htmlFor={id + 'mode'}>{t('developers.mode')}</label>
        <NativeSelect id={id + 'mode'} value={mode} disabled={target.sandbox || !!app} onChange={event => patch({ mode: event.target.value as Settings['mode'] })}>
          <NativeSelectOption value="test">{t('developers.test')}</NativeSelectOption>
          {!target.sandbox && <NativeSelectOption value="live">{t('developers.live')}</NativeSelectOption>}
        </NativeSelect>
      </div>}
      <div className="text-field">
        <label htmlFor={id + 'expiry'}>{t('developers.expires')}</label>
        <NativeSelect id={id + 'expiry'} value={expiry} onChange={event => patch({ expiry: event.target.value as Settings['expiry'] })}>
          {app?.expires_at && <NativeSelectOption value="grant">{t('apps.sameEnd')}</NativeSelectOption>}
          {(['30', '90', '365'] as const).map(days => <NativeSelectOption key={days} value={days}>{t('developers.days', { count: days })}</NativeSelectOption>)}
          <NativeSelectOption value="custom">{t('developers.custom')}</NativeSelectOption>
          {!app?.expires_at && <NativeSelectOption value="never">{t('developers.never')}</NativeSelectOption>}
        </NativeSelect>
      </div>
    </div>
    {expiry === 'custom' && <TextField type="datetime-local" required value={custom} onChange={event => patch({ custom: event.target.value })}
      label={t('developers.when', { zone: Intl.DateTimeFormat().resolvedOptions().timeZone })} />}
    {target.sandbox && <p className="field-hint">{t('developers.sandbox')}</p>}
    {operational ? <>
      {mode === 'live' && <p className="field-warning">{t('developers.liveHint')}</p>}
      {app ? <section className="scope-editor" aria-label={t('access.label')}>
        <p>{t('apps.narrow')}</p>
        {OPERATION_SCOPES.filter(scope => grants(app.scopes, scope)).map(scope =>
          <CheckField key={scope} checked={value.permissions.includes(scope)} onChange={() => patch({ permissions: toggle(value.permissions, scope) })}>
            <code>{scope}</code>
          </CheckField>)}
      </section> : <ScopeEditor value={value.permissions} onChange={permissions => patch({ permissions })} codes profileWrite webhookAccess={target.owner === 'company'} agent={agent} />}
      {target.owner === 'account' && <div className="scope-actions">
        {ACCOUNT_SCOPES.filter(scope => !(agent && scope === 'companies:write')).map(scope =>
          <CheckField key={scope} checked={value.companies.includes(scope)} onChange={() => patch({ companies: toggle(value.companies, scope) })}>
            {t(`developers.allow.${scope}`)}<code>{scope}</code>
          </CheckField>)}
      </div>}
      {!app && <CheckField checked={agent} onChange={() => agent ? patch({ agent: false }) : update(restrictAgent(value))}>
        {t('developers.agent')}<span className="choice-description">{t('developers.agentHint')}</span>
      </CheckField>}
    </> : <Management target={target} value={value} update={update} />}
  </>;
}

function Management({ target, value, update }: Edit) {
  const { t } = useI18n();
  const { actions, modes, ceiling } = value;
  function changeActions(next: Settings['actions']) {
    update({ ...value, actions: next,
      ceiling: delegatesKeys(next) ? ceiling : ceiling.filter(scope => scope !== 'company:write'),
      modes: delegatesKeys(next) ? modes : ['test'],
    });
  }
  return <>
    <p>{t('developers.managementHint')}</p>
    <div className="scope-actions">
      {MANAGEMENT_SCOPES.map(scope =>
        <CheckField key={scope} checked={actions.includes(scope)} onChange={() => changeActions(toggle(actions, scope))}>
          {t(`developers.allow.${scope}`)}<code>{scope}</code>
        </CheckField>)}
    </div>
    {needsCeiling(actions) && <>
      <div><h3>{t('developers.ceiling')}</h3><p className="field-hint">{t('developers.ceilingHint')}</p></div>
      <ScopeEditor cap={10} value={ceiling} onChange={next => update({ ...value, ceiling: next })}
        codes profileWrite={delegatesKeys(actions)} webhookAccess={delegatesKeys(actions)} />
    </>}
    {delegatesKeys(actions) && <>
      <div><h3>{t('developers.modes')}</h3><p className="field-hint">{t('developers.childHint')}</p></div>
      <div className="scope-actions">
        {(['test', 'live'] as const).map(mode => !target.sandbox || mode === 'test' ?
          <CheckField key={mode} checked={modes.includes(mode)} disabled={target.sandbox} onChange={() => update({ ...value, modes: toggle(modes, mode) })}>
            {t(`developers.${mode}`)}
          </CheckField> : null)}
      </div>
    </>}
  </>;
}
