import { useEffect, useRef, useState } from 'react';
import { TextField } from '@/components/form-fields';
import { useI18n } from '@/i18n';
import { byteDigest } from '@/lib/checksum';

export function LocalFile({ label, name, value, change, category = 'preservation' }: {
  category?: 'preservation' | 'receiving'; label: string; name: string; value: string; change: (hash: string) => void;
}) {
  const { t } = useI18n();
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
  return <div className="grid gap-1 min-w-0" aria-busy={reading}>
    <TextField name={name} type="file" label={label} hint={t(`${category}.local`)} disabled={reading}
      error={failed ? t(`${category}.invalid`) : undefined} onChange={event => {
        const file = event.currentTarget.files?.[0];
        event.currentTarget.value = '';
        void select(file);
      }} />
    {value && <code>{value}</code>}
  </div>;
}
