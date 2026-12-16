import { useEffect, useState } from 'react';
import { Check, Copy as CopyIcon, Terminal } from 'lucide-react';
import { useI18n } from '@/i18n';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { v1Origin } from '@/api/v1-client';
import { getConfig } from '@/config';
import type { Key, Policy, Target } from './policy';
import { sample, type Example, type Language } from './samples';

export function Copy({ value, label, secret = false, fallback }: {
  value: string; label: string; secret?: boolean; fallback?: () => void;
}) {
  const { t } = useI18n();
  const [notice, setNotice] = useState<'copied' | 'manual'>();
  useEffect(() => {
    if (!notice) return;
    const timer = setTimeout(() => setNotice(undefined), notice === 'copied' ? 2500 : 8000);
    return () => clearTimeout(timer);
  }, [notice]);
  async function copy() {
    try { await navigator.clipboard.writeText(value); setNotice('copied'); }
    catch { setNotice('manual'); fallback?.(); }
  }
  const Icon = notice === 'copied' ? Check : CopyIcon;
  const text = notice === 'copied' ? t('developers.copied') : secret ? t('developers.copySecret') : t('developers.copy');
  return <span className="dev-line">
    <Button size="sm" type="button" variant={secret ? 'default' : 'ghost'} onClick={() => void copy()}>
      <Icon aria-hidden="true" data-icon="inline-start" />{text}{!secret && <span className="sr-only"> · {label}</span>}
    </Button>
    <span role="status" className={notice === 'manual' ? 'field-hint' : 'sr-only'}>{notice ? t(`developers.${notice}`) : ''}</span>
  </span>;
}

export function ModeLabel({ policy }: { policy: Key | Policy }) {
  const { t } = useI18n();
  return <>
    <Badge variant={policy.mode === 'live' ? 'destructive' : policy.mode ? 'secondary' : 'default'}>
      {t(`developers.${policy.mode ?? 'management'}`)}
    </Badge>
    {policy.agent && <Badge variant="outline">{t('developers.agentBadge')}</Badge>}
  </>;
}

export function Identity({ target }: { target: Target }) {
  const { t } = useI18n();
  const label = t(target.owner === 'company' ? 'developers.companyId' : 'developers.accountId');
  return <div className="dev-line dev-id"><span>{label}</span><code>{target.id}</code><Copy value={target.id} label={label} /></div>;
}

export function Grants({ policy }: { policy: Policy | Key }) {
  const { t } = useI18n();
  return <dl className="dev-grants">{([['actions', policy.scopes], ['ceiling', policy.grantable_scopes], ['modes', policy.grantable_modes]] as const).map(([caption, values]) =>
    values?.length ? <div key={caption}><dt>{t(`developers.${caption}`)}</dt>
      <dd className="dev-line">{values.map(value => <code key={value}>{value}</code>)}</dd>
    </div> : null)}</dl>;
}

export function Quickstart({ target }: { target: Target }) {
  const { t } = useI18n();
  const [example, setExample] = useState<Example>('who');
  const [language, setLanguage] = useState<Language>('curl');
  const origin = v1Origin(getConfig().apiV1BaseUrl ?? '/v1') || location.origin;
  const url = URL.canParse(origin, location.origin) ? new URL(origin, location.origin).href : '';
  const text = sample(url, target.company, example, language);
  if (!text) return <p className="field-hint">{t('developers.unavailable')}</p>;
  return <section className="dev-start">
    <h2 className="dev-line"><Terminal aria-hidden="true" size={18} />{t('developers.request')}</h2>
    <p>{t('developers.exampleHint')}</p>
    <NativeSelect aria-label={t('developers.exampleName')} value={example} onChange={event => setExample(event.target.value as Example)}>
      {(['who', 'list'] as const).map(item => <NativeSelectOption value={item} key={item}>{t(`developers.${item}`)}</NativeSelectOption>)}
    </NativeSelect>
    {example === 'list' && <p>{t('developers.readHint')}</p>}
    <div className="dev-code">
      <div className="dev-row">
        <div className="dev-line">{(['curl', 'Node.js'] as const).map(name =>
          <Button size="sm" variant="ghost" key={name} aria-pressed={name === language} onClick={() => setLanguage(name)}>{name}</Button>)}</div>
        <Copy key={text} value={text} label={t('developers.code')} />
      </div>
      <pre><code>{text}</code></pre>
    </div>
  </section>;
}
