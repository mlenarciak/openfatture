import { useState } from 'react';
import { Link } from '@tanstack/react-router';
import { useQuery } from '@tanstack/react-query';
import { ArrowLeft, ArrowRight, ArrowUpRight, Download, RefreshCw, ShieldCheck } from 'lucide-react';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardHeader, CardTitle } from '@/components/ui/card';
import { useI18n } from '@/i18n';
import { saveBlob } from '@/lib/download';
import { inspectPersonal, referenceFor, type PersonalStatus } from './personal-status';
import type { Membership } from './rights';
import { Header, Loading, Problem } from './shared';
import { EvidenceForm } from './evidence-form';
import './personal-review.css';

/** Entered deliberately by a hosted owner. All network operations here are reads. */
export default function PersonalReview({ company, enter }: { company: Membership; enter: (status: PersonalStatus) => void }) {
  const { t } = useI18n();
  const review = useQuery({
    queryKey: ['v1', company.id, 'live', 'personal-review', company.account, company.live_status],
    queryFn: ({ signal }) => inspectPersonal(company, signal),
    refetchOnWindowFocus: false, refetchOnMount: 'always', retry: false, gcTime: 0,
  });
  return <div className="personal-review">
    <Header title={t(review.data?.review ? 'personalReview.uploadTitle' : 'personalReview.title')} description={t('personalReview.lead', { name: company.display_name })}>
      <Button variant="outline" asChild><Link to="/" state={{ workspaceCompany: company.id }}>
        <ArrowLeft data-icon="inline-start" aria-hidden="true" />{t('personalReview.back')}
      </Link></Button>
    </Header>
    {review.isPaused ? <p role="alert">{t('errors.network')}</p>
      : review.isFetching || review.isPending ? <Loading />
        : review.error ? <Problem error={review.error} retry={() => void review.refetch()} />
          : !review.data ? <p role="alert" className="form-failure">{t('personalReview.mismatch')}</p>
            : <Review status={review.data} refresh={() => void review.refetch()} enter={enter} />}
  </div>;
}

function Review({ status, refresh, enter }: { status: PersonalStatus; refresh: () => void; enter: (status: PersonalStatus) => void }) {
  const { t, locale } = useI18n();
  const [downloaded, setDownloaded] = useState(false);
  const [dirty, setDirty] = useState(false);
  const { stage, company, fiscal, review } = status;
  const { identity } = fiscal.profile;
  const name = identity.name.denomination ?? [identity.name.first_name, identity.name.last_name].join(' ');
  const details = stage !== 'unsupported' && stage !== 'blocked';
  function download() {
    const body = JSON.stringify(referenceFor(status), null, 2) + '\n';
    saveBlob(new Blob([body], { type: 'application/json' }), 'openfatture-reference.json');
    setDownloaded(true);
  }
  return <div className="review-grid">
    <Card>
      <CardHeader>
        <Badge variant={stage === 'blocked' ? 'destructive' : 'secondary'}>{t(`personalReview.stage.${stage}`)}</Badge>
        <CardTitle><h2>{t('personalReview.profile')}</h2></CardTitle>
        <CardDescription>{t(`personalReview.note.${stage}`)}</CardDescription>
      </CardHeader>
      <CardContent className="grid gap-4">
        <dl className="review-facts" data-compact={!!review}>
          {!review && <div><dt>{t('developers.companyId')}</dt><dd><code>{company.id}</code></dd></div>}
          {details && <>
            <div><dt>{t('personalReview.holder')}</dt><dd>{name}</dd></div>
            <div><dt>{t('personalReview.vat')}</dt><dd>{identity.vat_number}</dd></div>
            <div><dt>{t('personalReview.cf')}</dt><dd>{identity.tax_code}</dd></div>
            <div><dt>{t('invoices.document.regime')}</dt><dd>{t('invoices.document.rf19')}</dd></div>
          </>}
        </dl>
        <div><Button variant="outline" size="sm" onClick={() => { if (!dirty || window.confirm(t('personalReview.leave'))) refresh(); }}>
          <RefreshCw data-icon="inline-start" aria-hidden="true" />{t('personalReview.refresh')}
        </Button></div>
      </CardContent>
    </Card>
    <section aria-labelledby="review-steps" className="review-steps">
      <h2 id="review-steps"><ShieldCheck aria-hidden="true" size={21} />
        {t(stage === 'active' ? 'personalReview.before' : stage === 'verified' ? 'personalReview.verifiedTitle'
          : stage === 'pending' ? 'personalReview.pendingTitle' : 'personalReview.steps')}
      </h2>
      {stage === 'verified' && <p>{t('personalReview.mandateHint')}</p>}
      {review && <EvidenceForm status={status} review={review} refresh={refresh} onDirty={setDirty} />}
      {!review && stage === 'retry' && <p>{t('personalReview.collectionOff')}</p>}
      {!review && stage === 'prepare' && <>
        <p>{t('personalReview.collectionOff')}</p>
        <div className="review-handoff">
          <p>{t('personalReview.referenceHint')}</p>
          <Button onClick={download}><Download data-icon="inline-start" aria-hidden="true" />{t('personalReview.download')}</Button>
          {downloaded && <p role="status">{t('personalReview.downloaded')}</p>}
        </div>
      </>}
      {stage === 'active' && <>
        <p>{t('personalReview.numbering')}</p>
        <p>{t('direct.entryNote')}</p>
        <div><Button onClick={() => enter(status)}>{t('direct.enter')}<ArrowRight data-icon="inline-end" aria-hidden="true" /></Button></div>
      </>}
      <a href={`/docs/${locale}/api/sdicoop/`}>{t('personalReview.guide')} <ArrowUpRight size={14} aria-hidden="true" /></a>
    </section>
  </div>;
}
