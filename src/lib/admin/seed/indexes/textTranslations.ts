import type { Db } from "mongodb";
import { TEXT_TRANSLATIONS_COLLECTION } from "@/lib/db/collections/textTranslations";
import { ensureIndex } from "./helpers";

export const TEXT_TRANSLATIONS_TTL_INDEX_NAME = "textTranslations_expiresAt_ttl";

export async function seedTextTranslationsIndexes(db: Db, log: (msg: string) => void) {
  log("Text translation cache indexes:");
  await ensureIndex(
    db,
    TEXT_TRANSLATIONS_COLLECTION,
    { expiresAt: 1 },
    { name: TEXT_TRANSLATIONS_TTL_INDEX_NAME, expireAfterSeconds: 0 },
    log
  );
  log("Text translation cache indexes ensured");
}
