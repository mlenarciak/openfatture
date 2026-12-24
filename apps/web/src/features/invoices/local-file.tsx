import { useEffect, useId, useRef, useState, type ChangeEvent } from 'react';
import { TextField } from '@/components/form-fields';
import { useI18n } from '@/i18n';
import { byteDigest } from '@/lib/checksum';

export function LocalFile({ label, name, value, change, category = 'preservation', error }: {
  category?: 'preservation' | 'receiving' | 'foreignEntry'; error?: string; label: string; name: string; value: string; change: (hash: string) => void;
}) {
  const { t } = useI18n();
  const id = useId();
  const [reading, setReading] = useState(false);
  const [failed, setFailed] = useState(false);
  const revision = useRef(0);
  useEffect(() => () => { revision.current++; }, []);
  async function select(file?: File) {
    const current = ++revision.current;
    setFailed(false);
    change('');
    if (!file) return;
    if (!file.size || file.size > (category === 'receiving' ? 10 : 32) * 1024 * 1024) { setFailed(true); return; }
    setReading(true);
    try {
      const digest = await byteDigest(await file.arrayBuffer());
      if (current === revision.current) change(digest);
    } catch { if (current === revision.current) setFailed(true); }
    finally { if (current === revision.current) setReading(false); }
  }
  function pick(event: ChangeEvent<HTMLInputElement>) {
    const file = event.currentTarget.files?.[0];
    event.currentTarget.value = '';
    void select(file);
  }
  const problem = failed ? t(`${category}.invalid`) : reading ? undefined : error;
  if (category === 'foreignEntry') return <div className="text-field grid gap-1 min-w-0" aria-busy={reading}>
    <label className="foreign-file">
      {label}
      <input className="sr-only" aria-describedby={id} aria-invalid={problem ? true : undefined}
        name={name} type="file" disabled={reading} onChange={pick} />
      <span>{t(value ? 'foreignEntry.replace' : 'foreignEntry.select')}</span>
    </label>
    <div id={id}>
      <p className="field-hint">{t('foreignEntry.local')}</p>
      <p role="status">{reading ? t('foreignEntry.reading') : value ? t('foreignEntry.ready') : ''}</p>
      {problem && <p className="field-error">{problem}</p>}
    </div>
    {value && <code>{value}</code>}
  </div>;
  return <div className="grid gap-1 min-w-0" aria-busy={reading}>
    <TextField name={name} type="file" label={label} hint={t(`${category}.local`)} disabled={reading}
      error={problem} onChange={pick} />
    {value && <code>{value}</code>}
  </div>;
}
