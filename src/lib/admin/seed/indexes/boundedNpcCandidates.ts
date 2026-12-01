/**
 * Bounded NPC nominees share a profile and player candidacies keep guarded limits.
 * ensureBoundedNpcCandidateGuards creates and verifies replacement guards before
 * removing the legacy guard, so a failed migration keeps existing protection.
 */
import type { Db } from "mongodb";
import type { IndexSpecTuple } from "./writeGuardSpecs";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import type { Document } from "mongodb";
const legacyName = "unique_active_election_candidate_per_character";
/** Complementary player guards admit the two specifically marked races. */
export const DUAL_CANDIDACY_GUARDS: IndexSpecTuple[] = [
  [
    "electionCandidates",
    { characterId: 1 },
    {
      name: "unique_active_candidate_except_presidential_primary",
      unique: true,
      partialFilterExpression: {
        status: "active",
        candidacyException: { $in: [null, "us_senate"] },
        $or: [{ isNPP: { $in: [false, null] } }, { boundedNpcNomineeId: null }],
      },
    },
  ],
  [
    "electionCandidates",
    { characterId: 1 },
    {
      name: "unique_active_candidate_except_us_senate",
      unique: true,
      partialFilterExpression: {
        status: "active",
        candidacyException: { $in: [null, "us_presidential_primary"] },
        $or: [{ isNPP: { $in: [false, null] } }, { boundedNpcNomineeId: null }],
      },
    },
  ],
];
export const BOUNDED_NPC_CANDIDATE_GUARDS: IndexSpecTuple[] = [
  ...DUAL_CANDIDACY_GUARDS,
  [
    "electionCandidates",
    { boundedNpcNomineeId: 1 },
    {
      name: "unique_active_bounded_npc_nominee",
      unique: true,
      partialFilterExpression: {
        status: "active",
        isNPP: true,
        boundedNpcNomineeId: { $type: "objectId" },
      },
    },
  ],
];
function canonical(value: unknown): string {
  if (Array.isArray(value)) return `[${value.map(canonical).join(",")}]`;
  if (value && typeof value === "object")
    return `{${Object.entries(value)
      .sort(([a], [b]) => a.localeCompare(b))
      .map(([key, entry]) => `${JSON.stringify(key)}:${canonical(entry)}`)
      .join(",")}}`;
  return JSON.stringify(value) ?? "undefined";
}
export async function ensureBoundedNpcCandidateGuards(db: Db): Promise<void> {
  const collection = electionCandidatesCollection<Document>(db);
  // Do not use tolerant ensureIndex here: its same-key fallback does not
  // establish that a partial filter protects the intended population.
  for (const [, key, options] of BOUNDED_NPC_CANDIDATE_GUARDS) {
    await collection.createIndex(key, options);
  }
  const indexes = await collection.indexes();
  for (const [, key, options] of BOUNDED_NPC_CANDIDATE_GUARDS) {
    const index = indexes.find((row) => row.name === options.name);
    if (
      !index ||
      index.unique !== true ||
      canonical(index.key) !== canonical(key) ||
      canonical(index.partialFilterExpression) !== canonical(options.partialFilterExpression)
    ) {
      throw new Error("Bounded NPC candidacy replacement guards were not verified");
    }
  }
  const older = [
    { name: legacyName, filter: { status: "active" } },
    {
      name: "unique_active_player_or_unbounded_npc_candidate",
      filter: {
        status: "active",
        $or: [{ isNPP: { $in: [false, null] } }, { boundedNpcNomineeId: null }],
      },
    },
  ];
  for (const { name, filter } of older) {
    const index = indexes.find((row) => row.name === name);
    if (!index) continue;
    if (
      index.unique !== true ||
      canonical(index.key) !== canonical({ characterId: 1 }) ||
      canonical(index.partialFilterExpression) !== canonical(filter)
    ) {
      throw new Error("Unexpected legacy candidacy guard; refusing to remove it");
    }
  }
  for (const { name } of older) {
    if (!indexes.some((row) => row.name === name)) continue;
    try {
      await collection.dropIndex(name);
    } catch (error) {
      if (!(typeof error === "object" && error !== null && "code" in error && error.code === 27))
        throw error;
    }
  }
}
