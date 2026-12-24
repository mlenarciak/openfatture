import { AdminGetUserCommand, CognitoIdentityProviderClient, UserNotFoundException } from '@aws-sdk/client-cognito-identity-provider';
import { SendEmailCommand, SESv2Client } from '@aws-sdk/client-sesv2';
import { z } from 'zod';
import { invitationAddress } from '../repo/team.js';
import type { AlertPorts } from '../repo/webhook-alerts.js';

type Clients = {
  identity: Pick<CognitoIdentityProviderClient, 'send'>;
  mail: Pick<SESv2Client, 'send'>;
};

const copy = {
  it: {
    title: 'OpenFatture · Webhook disattivato',
    body: 'Uno o più endpoint webhook sono stati disattivati. Accedi a OpenFatture e controlla la sezione Webhook in Sviluppatori. Verifica gli eventi mancanti prima di riattivare un endpoint.\n\nPuoi disattivare questi avvisi nella stessa sezione, per ciascuna azienda e ambiente.',
  },
  en: {
    title: 'OpenFatture · Webhook disabled',
    body: 'One or more webhook endpoints have been disabled. Sign in to OpenFatture and check Webhooks under Developers. Check for missed events before enabling a receiver again.\n\nYou can turn these alerts off in the same section for each business and mode.',
  },
} as const;

/** The worker only looks up the current pool-local owner. It accepts no address from a subscription. */
export function alertMail(env: NodeJS.ProcessEnv, clients?: Clients): Pick<AlertPorts, 'verified' | 'send'> {
  const { AWS_REGION: region, COGNITO_V2_USER_POOL_ID: pool, TEAM_MAIL_FROM: from, TEAM_MAIL_CONFIGURATION_SET: configuration } = env;
  if (!region || !pool || !pool.startsWith(region + '_') || !/^[a-z0-9-]+_[A-Za-z0-9]+$/.test(pool) ||
      !from || !z.email().safeParse(from).success || !configuration || !/^[a-zA-Z0-9_-]+$/.test(configuration)) {
    throw new Error('Invalid webhook notification configuration');
  }
  const identity = clients?.identity ?? new CognitoIdentityProviderClient({ region, maxAttempts: 1 });
  const mail = clients?.mail ?? new SESv2Client({ region, maxAttempts: 1 });
  return {
    async verified(subject) {
      if (!z.guid().safeParse(subject).success) return;
      try {
        const user = await identity.send(new AdminGetUserCommand({ UserPoolId: pool, Username: subject }),
          { abortSignal: AbortSignal.timeout(4500) });
        if (!user.Enabled || user.UserStatus !== 'CONFIRMED') return;
        function value(name: string) {
          const values = user.UserAttributes?.filter(attr => attr.Name === name);
          return values?.length === 1 ? values[0]?.Value : undefined;
        }
        if (value('sub') !== subject || value('email_verified') !== 'true') return;
        const email = invitationAddress.safeParse(value('email'));
        if (email.success) return email.data;
      } catch (error) {
        if (error instanceof UserNotFoundException) return;
        throw new Error('Webhook notification identity check failed');
      }
    },
    async send(address, locale) {
      const recipient = invitationAddress.safeParse(address);
      if (!recipient.success) return false;
      const message = copy[locale];
      try {
        const result = await mail.send(new SendEmailCommand({
          FromEmailAddress: `OpenFatture <${from}>`, ConfigurationSetName: configuration, Destination: { ToAddresses: [recipient.data] },
          Content: { Simple: { Subject: { Data: message.title, Charset: 'UTF-8' }, Body: { Text: { Data: message.body, Charset: 'UTF-8' } } } },
        }), { abortSignal: AbortSignal.timeout(4500) });
        return !!result.MessageId?.trim();
      } catch {
        // An ambiguous result must not produce either a duplicate attempt or a provider error in logs.
        return false;
      }
    },
  };
}
