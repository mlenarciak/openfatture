import { deploymentCustomDomain } from './custom-domain.js';

/**
 * The sending identity of a stage (plan PR-07, §4.7): an SES domain identity with Easy DKIM, a custom MAIL FROM
 * subdomain, a dedicated configuration set, and the SPF and DMARC records that make receivers reject mail for the
 * domain from any other host. They do not stop principals of the same AWS account: IAM `ses:SendEmail` on the verified
 * identity is enough (infra/README.md#mail-identity). It is opt-in, because the SPF `-all` and DMARC `p=reject` records
 * reject every other sender of the domain.
 */
export interface MailConfig {
  /** The SES identity and the domain of every From address (for example `openfatture.com`). */
  domain: string;
  /** `mail.<domain>`: MAIL FROM (envelope sender) domain, aligned with `domain` for SPF. */
  mailFromDomain: string;
  /** The Route 53 public hosted zone of the custom domain, which contains `domain`. */
  hostedZoneId: string;
  /** Local part of the DMARC aggregate-report mailbox at `domain`; omitted until that mailbox exists. */
  dmarcReportMailbox?: string;
  /** Publish a CAA record that lets only Amazon issue certificates for `domain` (default off, [U] R13). */
  caa: boolean;
}

type ContextReader = (name: string) => unknown;
export const MAIL_CONTEXT_KEYS = ['mailDomain', 'dmarcReportMailbox', 'dnsCaa'] as const;

const FQDN = /^(?:[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?\.)+[a-z](?:[a-z0-9-]{0,61}[a-z0-9])?$/;
/** A conservative mailbox local part: nothing that DMARC's URI list syntax (`,` `!` `;`) or an address could misread. */
const LOCAL_PART = /^[a-z0-9](?:[a-z0-9._+-]{0,62}[a-z0-9])?$/;

export function deploymentMail(context: ContextReader): MailConfig | undefined {
  const domainContext = context('mailDomain');
  const mailbox = context('dmarcReportMailbox');
  const caaContext = context('dnsCaa');
  if (domainContext === undefined) {
    if (mailbox !== undefined || caaContext !== undefined) throw new Error('dmarcReportMailbox and dnsCaa require mailDomain');
    return undefined;
  }
  if (typeof domainContext !== 'string' || domainContext.length > 253 || !FQDN.test(domainContext.toLowerCase())) {
    throw new Error('mailDomain must be a fully qualified DNS name without scheme, wildcard, port or trailing dot');
  }
  const domain = domainContext.toLowerCase();
  const customDomain = deploymentCustomDomain(context('domainName'), context('hostedZoneId'), context('certificateArn'));
  if (!customDomain) throw new Error('mailDomain requires the custom domain context (domainName, hostedZoneId, certificateArn)');
  // Records are written into the custom domain's hosted zone, so the mail domain must lie inside it.
  if (domain !== customDomain.domainName && !domain.endsWith(`.${customDomain.domainName}`)) {
    throw new Error(`mailDomain must be ${customDomain.domainName} or one of its subdomains (the hosted zone ${customDomain.hostedZoneId} holds its records)`);
  }
  if (mailbox !== undefined && (typeof mailbox !== 'string' || !LOCAL_PART.test(mailbox))) {
    throw new Error('dmarcReportMailbox must be the local part only (for example dmarc), lowercase letters, digits and . _ + -');
  }
  if (caaContext !== undefined && caaContext !== true && caaContext !== false && caaContext !== 'true' && caaContext !== 'false') throw new Error('dnsCaa must be true or false');
  return {
    domain, mailFromDomain: `mail.${domain}`, hostedZoneId: customDomain.hostedZoneId,
    ...(mailbox !== undefined ? { dmarcReportMailbox: mailbox as string } : {}),
    caa: caaContext === true || caaContext === 'true',
  };
}

/** Nobody sends with the bare domain as envelope sender: SES uses the MAIL FROM subdomain. */
export const DOMAIN_SPF = 'v=spf1 -all';
/** Only SES sends with the MAIL FROM subdomain. */
export const MAIL_FROM_SPF = 'v=spf1 include:amazonses.com -all';
/** The DMARC policy (§4.7): reject unaligned mail; aggregate reports only once the mailbox exists. */
export const dmarcRecord = (mail: Pick<MailConfig, 'domain' | 'dmarcReportMailbox'>) =>
  `v=DMARC1; p=reject${mail.dmarcReportMailbox ? `; rua=mailto:${mail.dmarcReportMailbox}@${mail.domain}` : ''}`;
/** SES receives bounces and complaints for the MAIL FROM domain at this host. */
export const mailFromMx = (region: string) => `feedback-smtp.${region}.amazonses.com`;
/**
 * The dedicated configuration set (ROAD-05) and the alarms topic PR-04 creates in the App stack with a fixed name (plan
 * §4.1, §4.9). The Identity alarms reach that topic by this name; infra/test/identity.test.ts checks the App stack uses it.
 */
export const configurationSetName = (stage: string) => `openfatture-${stage}`;
export const alarmsTopicName = (stage: string) => `openfatture-${stage}-alarms`;
/** Reputation alarm thresholds (plan PR-07), as the fractions SES publishes: 2% bounces, 0.05% complaints. */
export const BOUNCE_RATE_THRESHOLD = 0.02;
export const COMPLAINT_RATE_THRESHOLD = 0.0005;
