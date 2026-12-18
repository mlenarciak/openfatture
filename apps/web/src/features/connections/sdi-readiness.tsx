import { useEffect, useState, type ReactNode } from 'react';
import { ArrowUpRight, Check, CheckCircle2, Copy, FileKey2, Globe, LockKeyhole, ShieldCheck } from 'lucide-react';
import type { SdiOperatorReadiness } from '@openfatture/domain';
import { useWorkspace } from '@/app/workspace';
import { useI18n, type I18n } from '@/i18n';
import { Trans } from '@/i18n/trans';
import { Badge } from '@/components/ui/badge';
import { Button } from '@/components/ui/button';
import { Card, CardContent, CardDescription, CardFooter, CardHeader, CardTitle } from '@/components/ui/card';
import { Alert, AlertDescription, AlertTitle } from '@/components/ui/alert';

/** Certificate validity instants are shown as UTC calendar days, as the certificates state them. */
function readableDate({ t, date }: I18n, value: string | undefined) {
  if (!value) return t('sdi.notAvailable');
  return Number.isNaN(new Date(value).getTime()) ? t('sdi.toVerify') : date(new Date(value), 'numeric', 'UTC');
}

export function peerExpiry(validUntil: string, now = Date.now()) {
  const remaining = Date.parse(validUntil) - now;
  if (!Number.isFinite(remaining)) return undefined;
  const days = Math.ceil(remaining / 86_400_000);
  return { days, expired: remaining <= 0, warning: remaining <= 30 * 86_400_000 };
}

function safeEndpoint(baseUrl: string | undefined, path: string) {
  if (!baseUrl || !path.startsWith('/test/')) return undefined;
  try {
    const base = new URL(baseUrl);
    if (base.protocol !== 'https:' || base.username || base.password || base.search || base.hash) return undefined;
    const endpoint = new URL(path, `${base.origin}/`);
    return endpoint.origin === base.origin ? endpoint.href : undefined;
  } catch { return undefined; }
}

function Endpoint({ label, path, baseUrl, deployed }: { label: string; path: string; baseUrl?: string; deployed: boolean }) {
  const { t } = useI18n();
  const workspace = useWorkspace();
  const [copied, setCopied] = useState(false);
  const url = deployed ? safeEndpoint(baseUrl, path) : undefined;
  useEffect(() => { if (!copied) return; const timeout = setTimeout(() => setCopied(false), 2000); return () => clearTimeout(timeout); }, [copied]);
  async function copy() {
    if (!url) return;
    try { await navigator.clipboard.writeText(url); setCopied(true); workspace.notify(t('sdi.endpoint.copiedToast', { label })); }
    catch { workspace.notify(t('sdi.endpoint.copyUnavailable'), true); }
  }
  return <div className="sdi-endpoint"><div><strong>{label}</strong><code>{url ?? path}</code>{!url && <span>{deployed ? t('sdi.endpoint.urlMissing') : t('sdi.endpoint.planned')}</span>}</div>{url && <Button variant="outline" size="sm" onClick={() => void copy()} aria-label={t('sdi.endpoint.copyLabel', { label })}>{copied ? <Check data-icon="inline-start" /> : <Copy data-icon="inline-start" />}{copied ? t('sdi.endpoint.copied') : t('sdi.endpoint.copy')}</Button>}</div>;
}

function ReadinessStep({ title, status, complete, children }: { title: string; status: string; complete?: boolean; children: ReactNode }) {
  return <div className="sdi-readiness-step"><div><strong>{title}</strong><Badge variant={complete ? 'secondary' : 'outline'}>{complete && <CheckCircle2 />}{status}</Badge></div><p>{children}</p></div>;
}

/** Presence is already scoped by server membership and the configured operator tenant. Never pass demo data here. */
export function SdiReadiness({ readiness }: { readiness: SdiOperatorReadiness }) {
  const i18n = useI18n();
  const { t } = i18n;
  const cert = readiness.certificate;
  const certificateStatus = cert.status === 'installed' ? t('sdi.certificate.installed') : cert.status === 'received' ? t('sdi.certificate.received') : t('sdi.certificate.notConfigured');
  const peer = readiness.peerCertificate;
  const expiry = peer ? peerExpiry(peer.validUntil) : undefined;
  const peerVerified = readiness.peerTrust === 'verified' && !expiry?.expired;
  const deployed = readiness.endpoint.status === 'deployed';
  const interoperability = readiness.interoperability === 'passed' ? t('sdi.interoperability.passed') : readiness.interoperability === 'in_progress' ? t('sdi.interoperability.inProgress') : t('sdi.interoperability.notPerformed');
  const productionDisabled = readiness.production.enabled === false;
  return <Card className="sdi-operator-card"><CardHeader><div className="sdi-operator-heading"><div className="sdi-operator-icon"><FileKey2 size={25} /></div><div><CardTitle>{t('sdi.title')}</CardTitle><CardDescription>{t('sdi.description')}</CardDescription></div><Badge variant="outline"><LockKeyhole />{t('sdi.adminOnly')}</Badge></div></CardHeader><CardContent><div className="sdi-readiness-grid"><ReadinessStep title={t('sdi.certificate.title')} status={certificateStatus} complete={cert.status === 'installed'}>{cert.keyMatch === 'verified' ? t('sdi.certificate.keyMatchVerified') : t('sdi.certificate.keyMatchPending')} {cert.status === 'installed' ? t('sdi.certificate.installedDetail') : t('sdi.certificate.installSeparate')}</ReadinessStep><ReadinessStep title={t('sdi.peer.title')} status={expiry?.expired ? t('sdi.peer.expired') : peerVerified ? t('sdi.peer.verified') : t('sdi.toVerify')} complete={peerVerified}>{expiry?.expired ? t('sdi.peer.expiredDetail') : peerVerified ? t('sdi.peer.verifiedDetail') : t('sdi.peer.pendingDetail')}</ReadinessStep><ReadinessStep title={t('sdi.endpoints.title')} status={deployed ? t('sdi.endpoints.published') : t('sdi.endpoints.toPublish')} complete={deployed}>{deployed ? t('sdi.endpoints.publishedDetail') : t('sdi.endpoints.plannedDetail')}</ReadinessStep><ReadinessStep title={t('sdi.interoperability.title')} status={interoperability} complete={readiness.interoperability === 'passed'}>{readiness.interoperability === 'passed' ? t('sdi.interoperability.passedDetail') : t('sdi.interoperability.pendingDetail')}</ReadinessStep></div>{cert.status !== 'not_configured' && <section className="sdi-certificate-details" aria-labelledby="sdi-certificate-title"><h3 id="sdi-certificate-title"><ShieldCheck size={17} />{t('sdi.metadata.title')}</h3><dl><div><dt>{t('sdi.metadata.client')}</dt><dd>{cert.clientCommonName ?? t('sdi.notAvailable')}</dd></div><div><dt>{t('sdi.metadata.server')}</dt><dd>{cert.serverCommonName ?? t('sdi.notAvailable')}</dd></div><div><dt>{t('sdi.metadata.validFrom')}</dt><dd>{readableDate(i18n, cert.validFrom)}</dd></div><div><dt>{t('sdi.metadata.validUntil')}</dt><dd>{readableDate(i18n, cert.validUntil)}</dd></div></dl><p>{t('sdi.metadata.notice')}</p></section>}{peer && <section className="sdi-certificate-details" aria-labelledby="sdi-peer-title"><h3 id="sdi-peer-title"><ShieldCheck size={17} />{t('sdi.peerCertificate.title')}</h3><dl><div><dt>{t('sdi.peerCertificate.expiry')}</dt><dd>{readableDate(i18n, peer.validUntil)}{expiry && !expiry.expired && <span className="sdi-peer-days"> · {t('sdi.peerCertificate.inDays', { count: expiry.days })}</span>}</dd></div><div><dt>{t('sdi.peerCertificate.fingerprint')}</dt><dd><code className="sdi-peer-fingerprint">{peer.sha256Fingerprint}</code></dd></div></dl>{expiry?.warning && <Alert variant={expiry.expired ? 'destructive' : 'default'} className="sdi-peer-warning"><ShieldCheck /><AlertTitle>{expiry.expired ? t('sdi.peerCertificate.expiredTitle') : t('sdi.peerCertificate.expiringTitle')}</AlertTitle><AlertDescription>{t('sdi.peerCertificate.warning')}</AlertDescription></Alert>}</section>}<section className="sdi-test-endpoints" aria-labelledby="sdi-test-endpoint-title"><h3 id="sdi-test-endpoint-title"><Globe size={17} />{t('sdi.endpoints.heading')}</h3><Endpoint label="RicezioneFatture" path={readiness.endpoint.paths.receiving} baseUrl={readiness.endpoint.baseUrl} deployed={deployed} /><Endpoint label="TrasmissioneFatture" path={readiness.endpoint.paths.notifications} baseUrl={readiness.endpoint.baseUrl} deployed={deployed} /><p>{t('sdi.endpoints.explanation')}</p></section><Alert className="sdi-production-alert" variant={productionDisabled ? 'default' : 'destructive'}><LockKeyhole /><AlertTitle>{productionDisabled ? t('sdi.production.disabledTitle') : t('sdi.production.checkTitle')}</AlertTitle><AlertDescription>{productionDisabled ? <Trans k="sdi.production.disabledDetail" components={{ code: <code /> }} /> : t('sdi.production.checkDetail')}</AlertDescription></Alert></CardContent><CardFooter><span>{t('sdi.footer.readyIsInternal')}</span><Button variant="ghost" size="sm" asChild><a href={`/docs/${i18n.locale}/api/sdicoop/`} hrefLang={i18n.locale} target="_blank" rel="noreferrer">{t('sdi.footer.liveGuide')}<ArrowUpRight data-icon="inline-end" /></a></Button><Button variant="ghost" size="sm" asChild><a href={`/docs/${i18n.locale}/guides/sdi-integration-testing/`} hrefLang={i18n.locale} target="_blank" rel="noreferrer">{t('sdi.footer.checklist')}<ArrowUpRight data-icon="inline-end" /></a></Button></CardFooter></Card>;
}
