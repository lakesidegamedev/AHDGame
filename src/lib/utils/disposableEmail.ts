/**
 * Known disposable/burner email providers. Shared between the registration gate
 * (blocking throwaway signups up front) and alt-detection scoring.
 */
export const DISPOSABLE_EMAIL_DOMAINS: ReadonlySet<string> = new Set([
  "mailinator.com",
  "guerrillamail.com",
  "guerrillamail.info",
  "10minutemail.com",
  "10minutemail.net",
  "tempmail.com",
  "temp-mail.org",
  "throwawaymail.com",
  "yopmail.com",
  "trashmail.com",
  "getnada.com",
  "sharklasers.com",
  "dispostable.com",
  "fakeinbox.com",
  "mintemail.com",
  "moakt.com",
  "maildrop.cc",
  "mailnesia.com",
  "spamgourmet.com",
  "discard.email",
  "mohmal.com",
]);

/** True when `domain` (case-insensitive) is a known disposable email provider. */
export function isDisposableEmailDomain(domain: string): boolean {
  return DISPOSABLE_EMAIL_DOMAINS.has(domain.trim().toLowerCase());
}

/** True when `email` belongs to a known disposable email provider. */
export function isDisposableEmail(email: string | null | undefined): boolean {
  if (!email) return false;
  const at = email.lastIndexOf("@");
  if (at < 0 || at === email.length - 1) return false;
  return isDisposableEmailDomain(email.slice(at + 1));
}
