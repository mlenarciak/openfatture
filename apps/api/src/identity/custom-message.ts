import type { CustomMessageTriggerEvent } from 'aws-lambda';
import { EMAILS, normaliseLocale, type EmailKind } from './messages.js';

/**
 * The custom-message trigger of `UsersV2` (plan §2.1.1, §4.7, PR-15): every email Cognito sends, in Italian or
 * English by the user's `locale` attribute (Italian when it is missing or another language). Cognito sends it from
 * `no-reply@<mail domain>` through SES (the pool's `DEVELOPER` email configuration). The only variable parts are
 * Cognito's own placeholders: the code and, for an administrator-created account, the username.
 */
const KINDS: Record<CustomMessageTriggerEvent['triggerSource'], EmailKind> = {
  CustomMessage_SignUp: 'sign_up',
  CustomMessage_ResendCode: 'sign_up',
  CustomMessage_ForgotPassword: 'forgot_password',
  CustomMessage_UpdateUserAttribute: 'new_email',
  // A code the user asked for, e.g. for an address an administrator set: not necessarily a change of address.
  CustomMessage_VerifyUserAttribute: 'confirm_email',
  CustomMessage_Authentication: 'sign_in_code',
  CustomMessage_AdminCreateUser: 'admin_invitation',
};

const escapeHtml = (text: string) => text.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');

export function customMessage(event: CustomMessageTriggerEvent): CustomMessageTriggerEvent {
  const kind = KINDS[event.triggerSource];
  if (!kind) return event;
  const { userAttributes, clientMetadata, codeParameter, usernameParameter } = event.request;
  const locale = normaliseLocale(userAttributes.locale) ?? normaliseLocale(clientMetadata?.locale) ?? 'it';
  const template = EMAILS[kind][locale];
  // Escape the copy, then insert Cognito's placeholders, which it replaces after the trigger returns.
  const paragraph = (line: string) => line === '{code}'
    ? `<p><strong>${codeParameter}</strong></p>`
    : `<p>${escapeHtml(line).replace('{username}', usernameParameter ?? '')}</p>`;
  event.response.emailSubject = template.subject;
  event.response.emailMessage = `<!doctype html><html lang="${locale}"><head><meta charset="utf-8"><title>${escapeHtml(template.subject)}</title></head><body>${template.lines.map(paragraph).join('')}<p>OpenFatture</p></body></html>`;
  return event;
}

export async function handler(event: CustomMessageTriggerEvent): Promise<CustomMessageTriggerEvent> {
  return customMessage(event);
}
