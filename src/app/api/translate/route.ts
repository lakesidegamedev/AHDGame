import { NextResponse } from "next/server";
import { z } from "zod";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { errorResponse, handleRouteError } from "@/lib/api/errors";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import { getDb } from "@/lib/mongodb";
import { MAX_TRANSLATION_BATCH_SIZE, MAX_TRANSLATION_TEXT_LENGTH } from "@/lib/translation/rules";
import { translateTexts } from "@/lib/translation/service";

const SUPPORTED_TRANSLATION_LOCALES = [
  "en",
  "de",
  "es",
  "fr",
  "pt",
  "it",
  "ja",
  "ko",
  "zh",
  "zh-cn",
  "zh-tw",
  "ru",
  "ar",
  "pl",
  "nl",
  "tr",
  "sv",
  "da",
  "fi",
  "nb",
  "no",
  "cs",
  "hu",
  "ro",
  "uk",
  "el",
  "he",
  "hi",
  "id",
  "vi",
  "th",
] as const;

const translateRequestSchema = z.object({
  texts: z
    .array(z.string().max(MAX_TRANSLATION_TEXT_LENGTH))
    .min(1)
    .max(MAX_TRANSLATION_BATCH_SIZE),
  targetLocale: z
    .string()
    .trim()
    .toLowerCase()
    .refine(
      (loc) =>
        (SUPPORTED_TRANSLATION_LOCALES as readonly string[]).includes(loc) ||
        (SUPPORTED_TRANSLATION_LOCALES as readonly string[]).includes(loc.split("-")[0] ?? ""),
      { message: "Unsupported targetLocale." }
    ),
});

export async function POST(request: Request) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    const rateLimit = checkRateLimit(`translate:user:${auth.user.userId}`, 60, 60_000);
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const parsed = await parseJsonBody(request, translateRequestSchema);
    if (!parsed.success) return errorResponse(parsed.status, parsed.error);

    const db = await getDb();
    const results = await translateTexts(db, parsed.data.texts, parsed.data.targetLocale);
    return NextResponse.json({ results });
  } catch (err) {
    return handleRouteError(err, { request, route: "/api/translate" });
  }
}
