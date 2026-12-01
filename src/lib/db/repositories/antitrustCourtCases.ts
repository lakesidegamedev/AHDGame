import type { Collection } from "mongodb";
import type { AntitrustCourtCase } from "@/lib/corporations/antitrustCourt/types";
import type { CollectionSource } from "./source";

export function antitrustCourtCasesCollection(
  db: CollectionSource
): Collection<AntitrustCourtCase> {
  return db.collection<AntitrustCourtCase>("antitrustCourtCases");
}
