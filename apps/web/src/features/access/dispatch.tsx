import { useState, type FormEvent } from 'react';
import { Send } from 'lucide-react';
import { boundV1, unwrap } from '@/api/v1-client';
import { Button } from '@/components/ui/button';
import { TextField } from '@/components/form-fields';
import { useI18n } from '@/i18n';
import type { Membership } from './rights';
import { Problem } from './shared';

/** A dispatcher can submit an ID from another system without retrieving the customer or invoice. */
export function Dispatch({ company }: { company: Membership }) {
  const { t } = useI18n();
  const [id, setId] = useState('');
  const [queued, setQueued] = useState('');
  const [requestKey, setRequestKey] = useState(() => crypto.randomUUID());
  const [busy, setBusy] = useState(false);
  const [failure, setFailure] = useState<Error>();
  async function submit(event: FormEvent) {
    event.preventDefault();
    if (busy || !window.confirm([t('workspace.test.title'), company.display_name, id.trim(), t('invoices.send.button')].join('\n'))) return;
    setBusy(true); setFailure(undefined); setQueued('');
    try {
      await unwrap(boundV1(company.id, 'test').POST('/v1/invoices/{id}/send', { params: { path: { id: id.trim() }, header: { 'Idempotency-Key': requestKey } }, body: {} }));
      setQueued(id.trim()); setId(''); setRequestKey(crypto.randomUUID());
    } catch (error) { setFailure(error as Error); }
    finally { setBusy(false); }
  }
  return <form className="next-step" onSubmit={event => void submit(event)}>
    <h2>{t('access.dispatch')}</h2>
    <p>{t('access.sendOnly')}</p>
    <TextField label={t('access.invoiceId')} autoComplete="off" disabled={busy} value={id} onChange={event => setId(event.target.value)} />
    {failure && <Problem error={failure} />}
    {queued && <p role="status">{t('access.queued')} <code>{queued}</code></p>}
    <div><Button disabled={busy || !/^inv_[0-9A-HJKMNP-TV-Z]{26}$/.test(id.trim())}><Send data-icon="inline-start" aria-hidden="true" />{t('invoices.send.button')}</Button></div>
  </form>;
}
