import { authConfig } from "@/lib/config/auth";
import { ApiError } from "@/lib/api/errors";
import { isSingleplayer } from "@/lib/singleplayer";

export function assertRegistrationVerificationAvailable(): void {
  if (
    process.env.NODE_ENV === "production" &&
    !isSingleplayer() &&
    !authConfig.turnstileSecretKey() &&
    process.env.AHD_ALLOW_UNPROTECTED_REGISTRATION !== "1"
  ) {
    throw new ApiError(503, "Registration is temporarily unavailable.");
  }
}

export interface TurnstileVerifyResult {
  ok: boolean;
  /** True only when the secret key isn't configured — caller may choose to
   *  log this differently from a real rejection. */
  skipped?: boolean;
}

export async function verifyTurnstileToken(
  token: string | undefined,
  remoteIp: string
): Promise<TurnstileVerifyResult> {
  const secret = authConfig.turnstileSecretKey();
  if (!secret) return { ok: true, skipped: true };

  if (!token) return { ok: false };

  try {
    const body = new URLSearchParams({ secret, response: token });
    if (remoteIp && remoteIp !== "unknown") body.set("remoteip", remoteIp);

    const res = await fetch("https://challenges.cloudflare.com/turnstile/v0/siteverify", {
      method: "POST",
      headers: { "Content-Type": "application/x-www-form-urlencoded" },
      body,
    });
    if (!res.ok) return { ok: false };

    const data = (await res.json()) as { success?: boolean };
    return { ok: data.success === true };
  } catch {
    // Network/Cloudflare-outage failure — fail closed, same as an invalid token.
    return { ok: false };
  }
}
