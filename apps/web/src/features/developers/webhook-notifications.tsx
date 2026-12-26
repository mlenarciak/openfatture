import { useState } from 'react';
import { useQuery, useQueryClient } from '@tanstack/react-query';
import { Bell, RefreshCw } from 'lucide-react';
import { SelectField } from '@/components/form-fields';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { NativeSelectOption } from '@/components/ui/native-select';
import { useI18n } from '@/i18n';
import { Loading, Problem, Time } from '../access/shared';
import { useReviewedWrite } from '../invoices/commercial-workspace';
import { readPreference, savePreference, type Owner, type Preference } from './alert-preference';

export function WebhookNotifications(owner: Owner) {
  const { t, locale } = useI18n();
  const cache = useQueryClient();
  const key = ['v1', owner.company, owner.live ? 'live' : 'test', 'webhook_notifications', owner.subject];
  const query = useQuery({ queryKey: key, queryFn: ({ signal }) => readPreference(owner, signal),
    refetchOnWindowFocus: 'always', retry: false, gcTime: 0 });
  const { busy, failure, run, clear } = useReviewedWrite();
  const [picked, setPicked] = useState<{ version: number; locale: Preference['locale'] }>();
  const row = query.data;
  const refresh = () => {
    clear();
    setPicked(undefined);
    void query.refetch();
  };
  if (query.isPending) return <Loading />;
  if (!row || query.error) return <Problem error={query.error} retry={refresh} />;
  if (!row.available && !row.version) return null;
  const choice = picked?.version === row.version ? picked.locale : row.updated ? row.locale : locale;
  const locked = busy || query.isFetching || !!failure;
  const status = !row.enabled ? 'off' : row.available ? 'on' : 'unavailable';
  function submit(enabled: boolean, version: number, language: Preference['locale']) {
    void run(async signal => {
      await cache.cancelQueries({ queryKey: key });
      if (signal.aborted) return;
      const next = await savePreference(owner, { enabled, version, locale: language }, signal);
      if (signal.aborted) return;
      cache.setQueryData(key, next);
      setPicked(undefined);
    });
  }

  return <section className="dev-start hook-alerts" aria-labelledby="hook-alerts">
    <div className="dev-row">
      <h2 className="dev-line" id="hook-alerts"><Bell aria-hidden="true" size={18} />{t('hookAlerts.title')}</h2>
      <span role="status"><Badge variant={row.available ? 'secondary' : 'outline'}>{t(`hookAlerts.${status}`)}</Badge></span>
    </div>
    <p>{t(row.available ? 'hookAlerts.info' : row.enabled ? 'hookAlerts.paused' : 'hookAlerts.inactive')}</p>
    {row.renewal_required && <p className="field-warning">{t('hookAlerts.renew')}</p>}
    {row.verification_pending && <p className="field-warning">{t('hookAlerts.pending')}</p>}
    {row.last_checked_at && <dl className="dev-dates">
      <div><dt>{t('hookAlerts.checked')}</dt><dd><Time value={row.last_checked_at} /></dd></div>
      {row.last_attempted_at && row.last_result && <div>
        <dt>{t(`hookAlerts.${row.last_result}`)}</dt><dd><Time value={row.last_attempted_at} /></dd>
      </div>}
    </dl>}
    {row.available && <>
      {!owner.live && <p className="field-warning">{t('hookAlerts.test')}</p>}
      <SelectField name="alert_locale" label={t('hookAlerts.language')} value={choice} disabled={locked}
        onChange={event => setPicked({ locale: event.target.value === 'en' ? 'en' : 'it', version: row.version })}>
        <NativeSelectOption value="it">{t('locale.it')}</NativeSelectOption>
        <NativeSelectOption value="en">{t('locale.en')}</NativeSelectOption>
      </SelectField>
    </>}
    {failure && <Problem error={failure} retry={refresh} />}
    <div className="dev-line">
      {row.available && (!row.enabled || choice !== row.locale) &&
        <Button size="sm" disabled={locked} onClick={() => submit(true, row.version, choice)}>
          {t(row.enabled ? 'hookAlerts.save' : 'hookAlerts.enable')}
        </Button>}
      {(row.enabled || row.renewal_required) && <Button variant="outline" size="sm" disabled={locked}
        onClick={() => submit(false, row.version, row.locale)}>{t('hookAlerts.disable')}</Button>}
      <Button size="sm" variant="ghost" disabled={busy || query.isFetching} onClick={refresh}>
        <RefreshCw aria-hidden="true" data-icon="inline-start" />{t('hookAlerts.refresh')}
      </Button>
    </div>
    {row.last_result === 'accepted' && <p>{t('hookAlerts.limit')}</p>}
    {row.enabled && <p>{t('hookAlerts.inFlight')}</p>}
  </section>;
}
