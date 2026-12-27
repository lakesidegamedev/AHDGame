import type { Collection, Db } from "mongodb";
import type { TextTranslationDoc } from "@/lib/translation/types";

export const TEXT_TRANSLATIONS_COLLECTION = "textTranslations";

export function textTranslationsCollection(db: Db): Collection<TextTranslationDoc> {
  return db.collection<TextTranslationDoc>(TEXT_TRANSLATIONS_COLLECTION);
}
