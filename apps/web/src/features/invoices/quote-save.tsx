import { useEffect, useState } from 'react';
import { useNavigate } from '@tanstack/react-router';
import { useQueryClient } from '@tanstack/react-query';
import { FileCheck2 } from 'lucide-react';
import { unwrap } from '@/api/v1-client';
import { CheckField, TextField } from '@/components/form-fields';
import { Button } from '@/components/ui/button';
import { useI18n } from '@/i18n';
import { useCommercial, useReviewedWrite, type Operator } from './commercial-workspace';
import type { Preview } from './model';
import { euro } from './money';
import { inspectQuote, invalid, validReference, type Prepare } from './quote-model';
import { Failure } from './routes';
import { today } from './series-query';

export default function QuoteSave({ company, operator, offer, preview, onBusy, onDirty, onSaved }: {
  company: string; operator: Operator; offer: Prepare['offer']; preview?: Preview;
  onBusy: (busy: boolean) => void; onDirty: (value: boolean) => void; onSaved: () => void;
}) {
  const { locale, t } = useI18n();
  const navigate = useNavigate();
  const cache = useQueryClient();
  const context = useCommercial(company);
  const { api, keys, live } = context;
  const { run, busy, failure } = useReviewedWrite();
  const [reference, setReference] = useState('');
  const [until, setUntil] = useState('');
  const [confirmed, setConfirmed] = useState(false);
  const current = today();
  const ok = validReference(reference) && !!until && until >= current && !!preview && preview.date === current &&
    preview.livemode === live && preview.type === 'invoice' && preview.document_type === 'TD01' && !preview.operation_regime &&
    /[1-9]/.test(preview.totals.document_total) && !preview.totals.document_total.startsWith('-');
  useEffect(() => { setConfirmed(false); }, [preview?.review_hash, reference, until]);
  useEffect(() => { onDirty(!!reference || !!until); }, [reference, until, onDirty]);
  async function save(signal: AbortSignal) {
    if (!ok || !preview || !confirmed || !context.rights.prepareQuote) return;
    onBusy(true);
    try {
      await context.operator(signal, operator);
      const body = { reference, valid_until: until, offer, review_hash: preview.review_hash };
      const result = await inspectQuote(await unwrap(api.POST('/v1/quotes', { body, signal })), context);
      if (result.offer.review_hash !== preview.review_hash || result.reference !== reference || result.valid_until !== until ||
          result.actor.type !== 'user' || result.actor.id !== operator.subject) throw invalid();
      if (signal.aborted) return;
      await cache.invalidateQueries({ queryKey: [...keys.quotes(company), 'list'] });
      if (signal.aborted) return;
      onSaved();
      await navigate({ to: live ? '/reale/preventivi/$id' : '/preventivi/$id', params: { id: result.id }, replace: true,
        state: { workspaceCompany: company } });
    } finally { if (!signal.aborted) onBusy(false); }
  }
  return <form className="trade-form" aria-label={t('quote.preview')} onSubmit={event => {
    event.preventDefault();
    void run(save);
  }}>
    <h3>{t('quote.preview')}</h3>
    <fieldset disabled={busy}>
      <TextField name="offerReference" label={t('quote.reference')} value={reference} maxLength={48} autoComplete="off"
        onChange={event => setReference(event.target.value)} hint={t('quote.refHint')}
        error={reference && !validReference(reference) ? t('quote.invalidRef') : undefined} />
      <TextField name="offerExpiry" type="date" label={t('quote.validity')} value={until} min={current}
        error={until && until < current ? t('quote.invalidUntil') : undefined} onChange={event => setUntil(event.target.value)} />
      {preview && <CheckField checked={confirmed} disabled={!ok} onChange={event => setConfirmed(event.target.checked)}>
        {t('quote.confirm', { total: euro(preview.totals.document_total, locale) })}
      </CheckField>}
    </fieldset>
    {failure && <><Failure error={failure} /><p className="field-hint">{t('quote.recover')}</p></>}
    <Button type="submit" disabled={!ok || !confirmed || busy}>
      <FileCheck2 aria-hidden="true" />{t(busy ? 'quote.pending' : 'quote.save')}
    </Button>
  </form>;
}
