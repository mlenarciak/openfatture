import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { Download } from 'lucide-react';
import { useFirstSale } from './first-sale';
import { Button } from '@/components/ui/button';
import { NativeSelect, NativeSelectOption } from '@/components/ui/native-select';
import { useI18n } from '@/i18n';
import { Loading, Problem } from '../access/shared';
import { Copy } from './examples';

const clients = [
  { title: 'curl', file: 'first-sale.sh', command: 'bash first-sale.sh', suffix: '' },
  { title: 'TypeScript', file: 'first-sale.mts', command: 'node --experimental-strip-types first-sale.mts', suffix: '' },
  { title: 'PHP', file: 'first-sale.php', command: 'php first-sale.php', suffix: '.txt' },
];
const outcomes = ['RC', 'MC', 'NS'] as const;

export default function Starter({ company, create }: { company: string; create: () => void }) {
  const { t, locale } = useI18n();
  const [id, setId] = useState(() => crypto.randomUUID());
  const [outcome, setOutcome] = useState<typeof outcomes[number]>('RC');
  const [client, setClient] = useState(clients[0]!);
  const profile = useFirstSale(company);
  if (profile.isPending) return <Loading />;
  if (profile.error) return <Problem error={profile.error} retry={() => void profile.refetch()} />;
  const guide = <a href={`/docs/${locale}/api/first-sale/`}>{t('starter.guide')}</a>;
  if (!profile.data) {
    return <p>{t('starter.preset')} {guide}</p>;
  }
  // Bash reads the key inside a subshell. Nothing secret is passed into this component or embedded in command history.
  const shell = `(
  set +x
  IFS= read -rs -p 'OPENFATTURE_API_KEY ' OPENFATTURE_API_KEY || exit 1
  echo
  export OPENFATTURE_API_KEY
  export OF_COMPANY=${company}
  export OF_REFERENCE=demo-${id}-${outcome}
  export OF_OUTCOME=${outcome}
  ${client.command}
)`;
  return <div className="dev-first-sale">
    <div className="dev-start">
      <h3>{t('starter.heading')}</h3>
      <p>{t('starter.safe')}</p>
      <div><Button onClick={create}>{t('starter.create')}</Button></div>
      <p>{t('starter.key')}</p>
      <div className="dev-fields">
        <label><span>{t('starter.client')}</span>
          <NativeSelect aria-label={t('starter.client')} value={client.title} onChange={event => setClient(clients.find(c => c.title === event.target.value)!)}>
            {clients.map(c => <NativeSelectOption value={c.title} key={c.file}>{c.title}</NativeSelectOption>)}
          </NativeSelect>
        </label>
        <label><span>{t('starter.outcome')}</span>
          <NativeSelect aria-label={t('starter.outcome')} value={outcome} onChange={event => setOutcome(event.target.value as typeof outcome)}>
            {outcomes.map(value => <NativeSelectOption value={value} key={value}>{t(`starter.${value}`)}</NativeSelectOption>)}
          </NativeSelect>
        </label>
      </div>
      <a href={`/docs/examples/${client.file}${client.suffix}`} download={client.file} className="dev-line">
        <Download size={16} aria-hidden="true" />{t('starter.download')} {client.file}
      </a>
      <p>{t('starter.run')} {guide}</p>
    </div>
    <div className="dev-start">
      <div className="dev-code">
        <div className="dev-row"><span>{t('starter.shell')}</span><Copy value={shell} label={t('starter.command')} /></div>
        <pre><code>{shell}</code></pre>
      </div>
      <p>{t('starter.retry')}</p>
      <Link to="/fatture" state={{ workspaceCompany: company }}>{t('firstStep.outcome')}</Link>
      <div><Button variant="outline" size="sm" onClick={() => setId(crypto.randomUUID())}>{t('starter.new')}</Button></div>
    </div>
  </div>;
}
