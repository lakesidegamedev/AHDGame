import { timingSafeEqual } from "node:crypto";
import { timingSafeCompare } from "@/lib/api/timingSafeCompare";
import { servicesConfig } from "@/lib/config/services";

/**
 * Validates the X-Bot-Token header against configured bot API keys.
 *
 * @param request - The incoming Next.js request
 * @param access - The keir-controls scope exclusively accepts the delegated game-control credential.
 *   If true (default), also accepts PUBLIC_BOT_API_KEY in addition
 *   to DISCORD_BOT_API_KEY. Pass false for sensitive endpoints (e.g. blackjack) that
 *   should only be accessible with the full private key.
 * @returns true if the request carries a valid token, false otherwise
 */
export function requireBotToken(
  request: Request,
  access: boolean | "keir-controls" = true
): boolean {
  if (access === "keir-controls") {
    const secret = servicesConfig.keirControlToken();
    if (!secret || secret.length < 32) return false;
    const expected = Buffer.from(secret);
    const actual = Buffer.from(request.headers.get("x-keir-control-token") ?? "");
    return actual.length === expected.length && timingSafeEqual(actual, expected);
  }
  const token = request.headers.get("X-Bot-Token");
  if (!token) return false;

  const privateKey = servicesConfig.discordBotApiKey();
  if (privateKey && timingSafeCompare(token, privateKey)) return true;

  if (access) {
    const publicKey = servicesConfig.publicBotApiKey();
    if (publicKey && timingSafeCompare(token, publicKey)) return true;
  }

  return false;
}
