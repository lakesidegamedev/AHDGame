import type { Db } from "mongodb";
import { containsSlur } from "@/lib/moderation";
import { likelyMatchesTargetLocale } from "./rules";
import { translateTexts } from "./service";

/**
 * Checks text for blocked slurs directly and, for non-English text, also
 * screens its English translation. Fails open on translation errors so outages
 * do not block player posts.
 */
export async function containsSlurInTextOrTranslation(db: Db, text: string): Promise<boolean> {
  if (containsSlur(text)) return true;
  if (!text.trim() || likelyMatchesTargetLocale(text, "en", { requireStopwordMatch: true })) {
    return false;
  }

  try {
    const [result] = await translateTexts(db, [text], "en");
    if (!result || !result.translated) return false;
    return containsSlur(result.translatedText);
  } catch {
    return false;
  }
}
