import { SESv2Client, SendEmailCommand } from '@aws-sdk/client-sesv2';
import type { FastifyRequest } from 'fastify';
import { z } from 'zod';
import { invitationAddress } from '../repo/index.js';
import { readCredential } from './auth.js';
import { ProblemError } from './errors/problem.js';
import type { SessionOptions } from './session.js';

export type InvitationMailer = (message: { email: string; company: string; locale: 'it' | 'en'; deadline?: string }) => Promise<void>;

/** A fixed message with no invitation token, custom link, HTML or user-controlled subject. No authority
 * travels in the email. The verified recipient signs in to review the invitation in their own inbox.
 */
export function invitationMailer(env: NodeJS.ProcessEnv, session?: SessionOptions, client?: Pick<SESv2Client, 'send'>): InvitationMailer | undefined {
  const from = env.TEAM_MAIL_FROM;
  const set = env.TEAM_MAIL_CONFIGURATION_SET;
  if (!from && !set) return;
  if (!session || !from || !set || !z.email().safeParse(from).success || !/^[a-zA-Z0-9_-]+$/.test(set)) throw new Error('Invalid team mail configuration');
  const login = new URL('/login', session.origin).href;
  const sender = client ?? new SESv2Client({ maxAttempts: 1 });
  return async ({ email, company, locale, deadline }) => {
    const name = company.normalize('NFKC').replace(/[^\p{L}\p{N} &'-]+/gu, ' ').replace(/\s+/g, ' ').trim().slice(0, 80);
    const it = locale === 'it';
    const until = deadline && z.iso.datetime().safeParse(deadline).success
      ? new Intl.DateTimeFormat(it ? 'it-IT' : 'en-GB', { dateStyle: 'medium', timeStyle: 'long', timeZone: 'Europe/Rome' }).format(new Date(deadline)) : null;
    const title = it ? 'Invito a un team su OpenFatture' : 'Team invitation on OpenFatture';
    const text = it
      ? `Hai ricevuto un invito a collaborare con “${name}” su OpenFatture.\n\nAccedi con questo indirizzo email ed esamina gli inviti ${until ? 'prima di ' + until : 'entro 7 giorni'}.\n${login}\n\nDurante il progetto pilota serve un codice separato per registrarsi. Se non riconosci l’azienda, ignora questo messaggio.`
      : `You have been invited to join “${name}” on OpenFatture.\n\nSign in with this email address and review your invitations ${until ? 'before ' + until : 'within 7 days'}.\n${login}\n\nRegistration during the pilot requires a separate code. If you do not recognise the company, ignore this message.`;
    await sender.send(new SendEmailCommand({
      FromEmailAddress: `OpenFatture <${from}>`, ConfigurationSetName: set, Destination: { ToAddresses: [invitationAddress.parse(email)] },
      Content: { Simple: { Subject: { Data: title, Charset: 'UTF-8' }, Body: { Text: { Data: text, Charset: 'UTF-8' } } } },
    }), { abortSignal: AbortSignal.timeout(4500) });
  };
}

const claims = z.object({ sub: z.string(), email: invitationAddress, email_verified: z.union([z.literal('true'), z.literal(true)]) });

/** The access token authenticates the user. Get the current verified address from the configured pool,
 * checking that it belongs to that very user. Never accept a client-supplied address or ID token.
 */
export async function verifiedMailbox(request: FastifyRequest, session?: SessionOptions) {
  const principal = request.principal!;
  if (principal.type !== 'session') throw new ProblemError('permission_denied');
  const credential = readCredential(request.headers.authorization);
  if (credential.kind !== 'token') throw new ProblemError('permission_denied');
  if (!session) {
    // Only the local, explicitly injected verifier can supply this. Hosted verifiers resolve the access token's sub.
    const local = invitationAddress.safeParse(principal.verifiedEmail);
    if (!local.success) throw new ProblemError('verified_email_required');
    return { subject: principal.subject, email: local.data };
  }
  try {
    const response = await (session.fetch ?? fetch)(new URL('/oauth2/userInfo', session.domain), {
      headers: { Authorization: `Bearer ${credential.value}` }, redirect: 'error', signal: AbortSignal.timeout(4000),
    });
    if (response.status === 401 || response.status === 403) throw new ProblemError('session_expired');
    if (!response.ok) throw new Error('User information unavailable');
    const info = claims.safeParse(await response.json());
    if (!info.success || info.data.sub !== principal.subject) throw new ProblemError('verified_email_required');
    return { subject: principal.subject, email: info.data.email };
  } catch (error) {
    if (error instanceof ProblemError) throw error;
    throw new ProblemError('service_unavailable', { headers: { 'Retry-After': '10' } });
  }
}
