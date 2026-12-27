import type { Collection } from "mongodb";
import type { ConstitutionalChallenge } from "@/lib/db/types/constitutionalChallenge";
import type { CollectionSource } from "./source";

/**
 * Typed handle on the `constitutionalChallenges` collection.
 */
export function constitutionalChallengesCollection(
  db: CollectionSource
): Collection<ConstitutionalChallenge> {
  return db.collection<ConstitutionalChallenge>("constitutionalChallenges");
}
