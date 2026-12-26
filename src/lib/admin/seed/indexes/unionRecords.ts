import type { CreateIndexesOptions, Db, IndexSpecification } from "mongodb";
import { ensureIndex } from "./helpers";

const UNION_RECORDS_INDEXES: readonly {
  collection: string;
  key: IndexSpecification;
  options: CreateIndexesOptions & { name: string };
}[] = [
  // The union page lists endorsements in reverse creation order.
  {
    collection: "unionEndorsements",
    key: { unionId: 1, createdAt: -1 },
    options: { name: "unionEndorsements_unionId_createdAt" },
  },
  {
    collection: "unionEndorsements",
    key: { unionId: 1, electionId: 1, kind: 1 },
    options: {
      name: "unique_union_candidate_endorsement_per_election",
      unique: true,
      partialFilterExpression: { kind: "candidate" },
    },
  },
  // Vote counts load the union roster; the existing guard allows one vote per organizer.
  {
    collection: "unionLeaderVotes",
    key: { unionId: 1, voterCharacterId: 1 },
    options: { name: "unique_union_leader_vote_per_organizer", unique: true, background: true },
  },
  // Leadership and enforcement queries look up organizers by union and character.
  {
    collection: "unionOrganizers",
    key: { unionId: 1, characterId: 1 },
    options: { name: "unique_union_organizer_per_character", unique: true, background: true },
  },
  // The navigation lookup selects the character's strongest and latest membership.
  {
    collection: "unionOrganizers",
    key: { characterId: 1, strength: -1, updatedAt: -1 },
    options: { name: "unionOrganizers_character_strength_updatedAt" },
  },
];

export async function seedUnionRecordsIndexes(db: Db, log: (msg: string) => void) {
  for (const { collection, key, options } of UNION_RECORDS_INDEXES) {
    await ensureIndex(db, collection, key, options, log);
  }
}
