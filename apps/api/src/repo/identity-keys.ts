import type { Key } from '@openfatture/storage';
import { civilDate, hex, slug, subject } from './key-components.js';

/**
 * The legal-acceptance partition of a user (PR-24): `CONSENT#<sub>`, not `USER#<sub>`, so IAM can fence the pre-sign-up
 * trigger's writes to this prefix (`dynamodb:LeadingKeys`) away from the memberships.
 */
export const consentPartition = (sub: string) => `CONSENT#${subject(sub)}`;

/** The trigger needs just the two identity records. Changes to document indexes must stay out of its bundle. */
export const identityKeys = Object.freeze({
  inviteCode: (codeSha256: string): Key => ({ pk: `INVCODE#${hex(codeSha256)}`, sk: 'CODE' }),
  /** One acceptance of a legal text (PR-24): `<document>#<version>`, the version being the text's publication date. */
  consent: (sub: string, document: string, version: string): Key => ({ pk: consentPartition(sub), sk: `${slug(document)}#${civilDate(version)}` }),
});
