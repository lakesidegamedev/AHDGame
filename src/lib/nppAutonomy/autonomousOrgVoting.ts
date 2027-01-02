/**
 * Autonomous international-organization voting.
 *
 * Membership proposals and FTAs need UNANIMOUS yes; leadership elections need a simple
 * majority. In a disabled/econ-only country no player casts the vote, and no-vote counts
 * as non-approval, so a single autonomous member silently vetoes every proposal forever.
 * This casts a cooperative "yes" for each autonomy-active eligible voter that has not
 * voted, before the resolvers run.
 *
 * Safety rail: only autonomy-active countries (enabled AND NOT player-enabled) are
 * auto-voted; player-enabled members are never voted for.
 */

import { ObjectId, type AnyBulkWriteOperation, type Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import { COUNTRY_CONFIGS } from "@/lib/constants/countries";
import type { NppForeignPolicyMode } from "@/lib/db/types/gameState";
import type {
  OrganizationLeadershipElection,
  OrganizationLegislation,
  ProposalVoteRecord,
} from "@/lib/db/types/internationalOrganization";
import {
  getOrganizationLeadershipElectionsCollection,
  getOrganizationLegislationCollection,
} from "@/lib/db/collections";
import { getMembers } from "@/lib/internationalOrganizations/service";
import { pendingOrganizationVoteOp } from "@/lib/internationalOrganizations/voteWrite";
import { isNppAutonomyActive } from "./featureFlag";
import { foreignPolicyModeFrom } from "./foreignPolicyRollout";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { logger } from "@/lib/observability/logger";

/** Per-turn caches so we don't re-query autonomy state, members, or voter
 *  identity for the same country/org across multiple pending items. */
interface VotingCaches {
  autonomyByCountry: Map<string, boolean>;
  membersByOrg: Map<string, CountryId[]>;
  voterByCountry: Map<string, { characterId: ObjectId; characterName: string }>;
}

async function isAutonomyActiveCached(
  db: Db,
  caches: VotingCaches,
  countryId: CountryId
): Promise<boolean> {
  const key = String(countryId);
  const cached = caches.autonomyByCountry.get(key);
  if (cached !== undefined) return cached;
  const active = await isNppAutonomyActive(db, countryId);
  caches.autonomyByCountry.set(key, active);
  return active;
}

async function getMembersCached(
  db: Db,
  caches: VotingCaches,
  organizationId: string
): Promise<CountryId[]> {
  const cached = caches.membersByOrg.get(organizationId);
  if (cached !== undefined) return cached;
  // Autonomous voting speaks for countries the game models; a macro-tier member
  // has no government to cast a ballot on behalf of.
  const members = (await getMembers(db, organizationId as Parameters<typeof getMembers>[1])).filter(
    (id): id is CountryId => id in COUNTRY_CONFIGS
  );
  caches.membersByOrg.set(organizationId, members);
  return members;
}

async function preloadVoterIdentities(
  db: Db,
  caches: VotingCaches,
  countryIds: readonly CountryId[]
): Promise<void> {
  const missing = [...new Set(countryIds)].filter((cid) => !caches.voterByCountry.has(String(cid)));
  if (missing.length === 0) return;

  const npps = await nppsCollection(db)
    .find(
      { countryId: { $in: missing }, retiredAt: null, isTechnocrat: { $ne: true } },
      { projection: { _id: 1, countryId: 1, name: 1 } }
    )
    .toArray();
  const nppByCountry = new Map<string, { _id: ObjectId; name: string }>();
  for (const npp of npps) {
    const key = String(npp.countryId);
    if (!nppByCountry.has(key)) nppByCountry.set(key, npp);
  }
  for (const countryId of missing) {
    const key = String(countryId);
    const npp = nppByCountry.get(key);
    caches.voterByCountry.set(
      key,
      npp
        ? { characterId: npp._id, characterName: npp.name }
        : {
            characterId: new ObjectId(),
            characterName: `${COUNTRY_CONFIGS[countryId]?.name ?? countryId} Government`,
          }
    );
  }
}

function alreadyVoted(votes: ProposalVoteRecord[] | undefined, countryId: CountryId): boolean {
  return (votes ?? []).some((v) => v.countryId === countryId);
}

/**
 * Cast cooperative autonomous "yes" votes on all pending org items for
 * autonomy-active eligible voters. Returns the number of votes cast.
 */
export async function castAutonomousOrgVotes(
  db: Db,
  currentTurn: number,
  preloadedMembersByOrg?: ReadonlyMap<string, CountryId[]>
): Promise<number> {
  const rollout = await gameStateCollection<{
    _id: string;
    nppForeignPolicyMode?: NppForeignPolicyMode;
  }>(db).findOne({ _id: "current" }, { projection: { nppForeignPolicyMode: 1 } });
  if (foreignPolicyModeFrom(rollout?.nppForeignPolicyMode) === "active") {
    // The opinion-driven planner owns autonomous ballots in active mode. Keep
    // the legacy cooperative voter only as the shadow-mode comparison baseline.
    return 0;
  }

  const caches: VotingCaches = {
    autonomyByCountry: new Map(),
    membersByOrg: new Map(preloadedMembersByOrg),
    voterByCountry: new Map(),
  };

  // Membership proposals are NOT voted on here (player-only ballots).
  const [legislationCol, electionsCol] = await Promise.all([
    getOrganizationLegislationCollection(db),
    getOrganizationLeadershipElectionsCollection(db),
  ]);
  const [pendingLegislation, pendingElections] = await Promise.all([
    legislationCol.find({ status: "pending" }).toArray(),
    electionsCol.find({ status: "pending" }).toArray(),
  ]);
  if (pendingLegislation.length === 0 && pendingElections.length === 0) return 0;

  const electionOrgIds = [...new Set(pendingElections.map((election) => election.organizationId))];
  await Promise.all(electionOrgIds.map((orgId) => getMembersCached(db, caches, orgId)));

  const legCandidates: Array<{ id: ObjectId; countryId: CountryId }> = [];
  for (const item of pendingLegislation) {
    for (const party of item.parties as CountryId[]) {
      if (!alreadyVoted(item.votes as ProposalVoteRecord[], party)) {
        legCandidates.push({ id: item._id, countryId: party });
      }
    }
  }
  const elecCandidates: Array<{ id: ObjectId; countryId: CountryId }> = [];
  for (const election of pendingElections) {
    const members = caches.membersByOrg.get(election.organizationId) ?? [];
    for (const member of members) {
      if (!alreadyVoted(election.votes as ProposalVoteRecord[], member)) {
        elecCandidates.push({ id: election._id, countryId: member });
      }
    }
  }

  const uniqueCountries = [
    ...new Set([...legCandidates, ...elecCandidates].map((entry) => entry.countryId)),
  ];
  await Promise.all(uniqueCountries.map((cid) => isAutonomyActiveCached(db, caches, cid)));
  const activeCountries = uniqueCountries.filter((cid) =>
    caches.autonomyByCountry.get(String(cid))
  );
  if (activeCountries.length === 0) return 0;

  await preloadVoterIdentities(db, caches, activeCountries);

  const now = new Date();
  const buildVote = (countryId: CountryId): ProposalVoteRecord => {
    const identity = caches.voterByCountry.get(String(countryId))!;
    return {
      countryId,
      characterId: identity.characterId,
      characterName: identity.characterName,
      vote: "yes",
      castAt: now,
      castOnTurn: currentTurn,
    };
  };

  const legOps: AnyBulkWriteOperation<OrganizationLegislation>[] = [];
  for (const { id, countryId } of legCandidates) {
    if (caches.autonomyByCountry.get(String(countryId))) {
      legOps.push(pendingOrganizationVoteOp<OrganizationLegislation>(id, buildVote(countryId)));
    }
  }
  const elecOps: AnyBulkWriteOperation<OrganizationLeadershipElection>[] = [];
  for (const { id, countryId } of elecCandidates) {
    if (caches.autonomyByCountry.get(String(countryId))) {
      elecOps.push(
        pendingOrganizationVoteOp<OrganizationLeadershipElection>(id, buildVote(countryId))
      );
    }
  }

  const [legRes, elecRes] = await Promise.all([
    legOps.length > 0 ? legislationCol.bulkWrite(legOps) : null,
    elecOps.length > 0 ? electionsCol.bulkWrite(elecOps) : null,
  ]);
  const votesCast = (legRes?.matchedCount ?? 0) + (elecRes?.matchedCount ?? 0);

  if (votesCast > 0) {
    logger.info(
      "nppAutonomy",
      `cast ${votesCast} autonomous intl-org vote(s) on turn ${currentTurn}`
    );
  }
  return votesCast;
}
