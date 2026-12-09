import { timingSafeEqual } from "node:crypto";
import { timingSafeCompare } from "@/lib/api/timingSafeCompare";
import { servicesConfig } from "@/lib/config/services";

/**
 * Validates the X-Bot-Token header against configured bot API keys.
 *
 * @param request - The incoming Next.js request
 * @param access - Named scopes accept only their dedicated credentials.
 *   If true (default), also accepts PUBLIC_BOT_API_KEY in addition
 *   to DISCORD_BOT_API_KEY. Pass false for sensitive endpoints (e.g. blackjack) that
 *   should only be accessible with the full private key.
 * @returns true if the request carries a valid token, false otherwise
 */
export function requireBotToken(
  request: Request,
  access: boolean | "keir-controls" | "andy-unban" = true
): boolean {
  if (access === "andy-unban") {
    const secret = servicesConfig.andyUnbanToken() ?? "";
    const token = request.headers.get("authorization") ?? "";
    return (
      secret.length === 64 &&
      Buffer.from(secret, "hex").toString("hex") === secret &&
      timingSafeCompare(token, `Bearer ${secret}`)
    );
  }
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
