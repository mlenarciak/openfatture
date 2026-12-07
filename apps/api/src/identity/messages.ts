/**
 * Copy of the Cognito triggers (plan §2.1.1, "Language"): IT and EN, picked from the `locale` user attribute. Italian
 * is the default for the emails; a rejection with no known locale carries both languages, because managed login
 * shows it as it is.
 */
export type MessageLocale = 'it' | 'en';
export const MESSAGE_LOCALES: readonly MessageLocale[] = ['it', 'en'];

/** A BCP 47-style tag as browsers and apps write it (`it`, `it-IT`, `en_GB`), at most 35 characters. */
const TAG = /^[a-z]{2,3}(?:[-_][a-z0-9]{1,8})*$/i;

/** `it…` → it, `en…` → en; any other or malformed value → undefined. */
export function normaliseLocale(value: unknown): MessageLocale | undefined {
  if (typeof value !== 'string') return undefined;
  const tag = value.trim();
  if (tag.length > 35 || !TAG.test(tag)) return undefined;
  const language = tag.split(/[-_]/)[0]!.toLowerCase();
  return language === 'it' || language === 'en' ? language : undefined;
}

/** Why the pre-sign-up trigger refused a sign-up; the code leads the message so a client can map it to its own copy. */
export type SignUpRejection = 'invite_required' | 'invite_invalid' | 'email_disposable' | 'activation_link_invalid' | 'activation_link_not_allowed' | 'sign_up_method_unavailable';

export const SIGN_UP_REJECTIONS: Record<SignUpRejection, Record<MessageLocale, string>> = {
  invite_required: {
    it: 'Per registrarti serve un codice d\'invito: OpenFatture è in una fase pilota su invito.',
    en: 'You need an invite code to sign up: OpenFatture is in an invite-only pilot.',
  },
  invite_invalid: {
    it: 'Il codice d\'invito non è valido, è scaduto o è già stato usato.',
    en: 'The invite code is not valid, has expired or has already been used.',
  },
  email_disposable: {
    it: 'Usa un indirizzo e-mail permanente: gli indirizzi temporanei non sono accettati.',
    en: 'Use a permanent email address: temporary addresses are not accepted.',
  },
  activation_link_invalid: {
    it: 'Il link di attivazione non è valido o è scaduto.',
    en: 'The activation link is not valid or has expired.',
  },
  activation_link_not_allowed: {
    it: 'Questo link di attivazione non permette ancora di registrarsi: chiedi un codice d\'invito.',
    en: 'This activation link cannot be used to sign up yet: ask for an invite code.',
  },
  sign_up_method_unavailable: {
    it: 'Questo metodo di registrazione non è disponibile.',
    en: 'This sign-up method is not available.',
  },
};

/** `[code] text` in the locale, or `[code] IT text / EN text` when the locale is unknown. */
export function rejectionMessage(code: SignUpRejection, locale: MessageLocale | undefined): string {
  const text = SIGN_UP_REJECTIONS[code];
  return `[${code}] ${locale ? text[locale] : `${text.it} / ${text.en}`}`;
}

/** The emails Cognito sends, by trigger source. `{code}` and `{username}` are replaced by Cognito's placeholders. */
export type EmailKind = 'sign_up' | 'forgot_password' | 'verify_email' | 'sign_in_code' | 'admin_invitation';
export interface EmailTemplate { subject: string; lines: string[] }

export const EMAILS: Record<EmailKind, Record<MessageLocale, EmailTemplate>> = {
  sign_up: {
    it: { subject: 'OpenFatture: il tuo codice di verifica', lines: ['Il tuo codice per confermare l\'indirizzo e-mail è {code}.', 'Il codice scade tra 24 ore. Se non ti sei registrato tu, ignora questo messaggio.'] },
    en: { subject: 'OpenFatture: your verification code', lines: ['Your code to confirm your email address is {code}.', 'The code expires in 24 hours. If you did not sign up, ignore this message.'] },
  },
  forgot_password: {
    it: { subject: 'OpenFatture: reimposta la password', lines: ['Il tuo codice per reimpostare la password è {code}.', 'Se non l\'hai chiesto tu, ignora questo messaggio: la password resta quella di prima.'] },
    en: { subject: 'OpenFatture: reset your password', lines: ['Your code to reset your password is {code}.', 'If you did not ask for it, ignore this message: your password stays as it was.'] },
  },
  verify_email: {
    it: { subject: 'OpenFatture: conferma il nuovo indirizzo e-mail', lines: ['Il tuo codice per confermare il nuovo indirizzo e-mail è {code}.', 'Finché non lo confermi, resta valido l\'indirizzo precedente.'] },
    en: { subject: 'OpenFatture: confirm your new email address', lines: ['Your code to confirm your new email address is {code}.', 'Until you confirm it, your previous address stays in use.'] },
  },
  sign_in_code: {
    it: { subject: 'OpenFatture: il tuo codice di accesso', lines: ['Il tuo codice per accedere a OpenFatture è {code}.', 'Non condividerlo con nessuno. Se non stai accedendo tu, ignora questo messaggio.'] },
    en: { subject: 'OpenFatture: your sign-in code', lines: ['Your code to sign in to OpenFatture is {code}.', 'Do not share it with anyone. If you are not signing in, ignore this message.'] },
  },
  admin_invitation: {
    it: { subject: 'OpenFatture: il tuo account', lines: ['È stato creato un account OpenFatture per {username}.', 'La password temporanea è {code}: cambiala al primo accesso.'] },
    en: { subject: 'OpenFatture: your account', lines: ['An OpenFatture account was created for {username}.', 'Your temporary password is {code}: change it when you first sign in.'] },
  },
};
