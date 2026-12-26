/** Scalar key checks shared by the sign-up trigger and the application repository. */
export class InvalidKeyError extends Error { override name = 'InvalidKeyError'; }
export const matching = (pattern: RegExp, what: string) => (value: string | number) => {
  const text = String(value);
  if (!pattern.test(text)) throw new InvalidKeyError(`Invalid ${what} ${JSON.stringify(text.slice(0, 40))}`);
  return text;
};
export const hex = matching(/^[0-9a-f]{64}$/, 'sha256 hex digest');
/** A Cognito `sub` (UUID) or an operator-assigned subject. */
export const subject = matching(/^[0-9A-Za-z_-]{1,128}$/, 'subject');
export const civilDate = matching(/^\d{4}-(0[1-9]|1[0-2])-(0[1-9]|[12]\d|3[01])$/, 'date');
export const slug = matching(/^[a-z][a-z0-9_]{0,31}$/, 'name');
