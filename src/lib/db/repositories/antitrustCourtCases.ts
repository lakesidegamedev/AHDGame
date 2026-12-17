import type { Collection } from "mongodb";
import type { AntitrustCourtCase } from "@/lib/countries/us/antitrustCourt/types";
import type { CollectionSource } from "./source";

export function antitrustCourtCasesCollection(
  db: CollectionSource
): Collection<AntitrustCourtCase> {
  return db.collection<AntitrustCourtCase>("antitrustCourtCases");
}
