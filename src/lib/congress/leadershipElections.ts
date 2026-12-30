import { logger } from "@/lib/observability/logger";
import type { Document } from "mongodb";
import { withSessionDb, afterCommit, unboundDb } from "@/lib/db/sessionDb";
import { ObjectId } from "mongodb";
import type { Db, Filter } from "mongodb";
import { sendCountryGameEvent, DISCORD_COLORS } from "@/lib/discordWebhooks";
import { getPartyMap } from "@/lib/db/partyMap";
import { getSenateComposition } from "@/lib/congress/senateComposition";
import { getHouseComposition } from "@/lib/congress/houseComposition";
import { computeCongressLeadershipTally } from "@/lib/congress/governmentVoteBreakdown";
import { getGameTime } from "@/lib/time/gameTime";
import { claimStatusTransition } from "@/lib/turn/atomicClaim";
import {
  buildChamberLeadershipContext,
  isPartyEligible,
  POLICY_BY_ROLE,
  type ChamberLeadershipContext,
  type RoleEligibilityPolicy,
} from "@/lib/congress/leadership/rolePolicy";
import {
  houseElectionRoleToLeader,
  leadershipRoleLabel,
  senateElectionRoleToLeader,
} from "@/lib/congress/leadership/electionRoleMap";
import type {
  SenateLeadershipElection,
  SenateLeadershipElectionRole,
  HouseLeadershipElection,
  HouseLeadershipElectionRole,
  SenateLeadershipNomination,
  HouseLeadershipNomination,
  LeadershipRole,
} from "@/lib/db/types/leadership";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { congressLeadersCollection } from "@/lib/db/repositories/congressLeaders";
import { speakerElectionsCollection } from "@/lib/db/repositories/speakerElections";
import { speakerNominationsCollection } from "@/lib/db/repositories/speakerNominations";
import { houseLeadershipNominationsCollection } from "@/lib/db/repositories/houseLeadershipNominations";
import { senateLeadershipNominationsCollection } from "@/lib/db/repositories/senateLeadershipNominations";
import { bundestagspraesidentElectionsCollection } from "@/lib/db/repositories/bundestagspraesidentElections";
import { cppccChairElectionsCollection } from "@/lib/db/repositories/cppccChairElections";
import { npcscChairElectionsCollection } from "@/lib/db/repositories/npcscChairElections";
import { houseLeadershipElectionsCollection } from "@/lib/db/repositories/houseLeadershipElections";
import { senateLeadershipElectionsCollection } from "@/lib/db/repositories/senateLeadershipElections";

const LEADERSHIP_ELECTION_DURATION_MS = 24 * 60 * 60 * 1000; // 24 hours

/**
 * Whether a leadership election's voting window has closed. Prefers the
 * turn-based `endsOnTurn` (drift-immune, freezes on pause); falls back to the
 * legacy `endsAt` Date for docs not yet backfilled. The Date fallback is
 * retained as a permanent safety net for legacy/un-backfilled docs.
 */
export function isLeadershipElectionClosed(
  el: { endsOnTurn?: number | null; endsAt?: Date | null },
  currentTurn: number,
  effectiveNow: Date
): boolean {
  if (typeof el.endsOnTurn === "number") return currentTurn >= el.endsOnTurn;
  return !!el.endsAt && effectiveNow.getTime() >= new Date(el.endsAt).getTime();
}

type ChamberKind = "senate" | "house";

export async function vacateCongressLeadershipRole(
  db: Db,
  leaderRole: LeadershipRole,
  now: Date,
  /**
   * When set, only vacate if this character is still the seated holder, and
   * never upsert. Callers that follow a vacancy with a side effect (opening an
   * election, posting to the feed) pass it so overlapping requests cannot both
   * claim the same vacancy: the loser matches nothing and gets `false` back.
   */
  expectCharacterId?: ObjectId
): Promise<boolean> {
  const scoped = expectCharacterId !== undefined;
  const result = await congressLeadersCollection(db).updateOne(
    scoped ? { role: leaderRole, characterId: expectCharacterId } : { role: leaderRole },
    {
      $set: {
        role: leaderRole,
        characterId: null,
        characterName: "Vacant",
        updatedAt: now,
      },
      $unset: {
        party: "",
        nominatedBy: "",
        electedAt: "",
      },
      ...(scoped ? {} : { $setOnInsert: { createdAt: now } }),
    },
    { upsert: !scoped }
  );
  return !scoped || result.matchedCount > 0;
}

/**
 * Resolves a leadership election when voting ends.
 * Handles both cases: with candidates (declares winner) and without (vacates the role).
 */
export async function resolveLeadershipElection(
  db: Db,
  role: SenateLeadershipElectionRole | HouseLeadershipElectionRole,
  leaderRole: LeadershipRole,
  chamber: ChamberKind,
  force = false
): Promise<boolean> {
  return withSessionDb(db, (tx) =>
    resolveLeadershipElectionInTransaction(tx, role, leaderRole, chamber, force)
  );
}

async function resolveLeadershipElectionInTransaction(
  db: Db,
  role: SenateLeadershipElectionRole | HouseLeadershipElectionRole,
  leaderRole: LeadershipRole,
  chamber: ChamberKind,
  force: boolean
): Promise<boolean> {
  type ChamberNomination = SenateLeadershipNomination | HouseLeadershipNomination;

  const electionCollection =
    chamber === "senate" ? senateLeadershipElectionsCollection : houseLeadershipElectionsCollection;
  const nominationCollection =
    chamber === "senate"
      ? senateLeadershipNominationsCollection
      : houseLeadershipNominationsCollection;

  const nominationFilter = {
    role,
    status: { $in: ["open", "voting"] as const },
  } as Filter<ChamberNomination>;

  const election = await electionCollection<SenateLeadershipElection | HouseLeadershipElection>(
    db
  ).findOne({ _id: role });

  if (!election || election.status !== "voting") return false;
  if (!force) {
    const gameTime = await getGameTime();
    if (!isLeadershipElectionClosed(election, gameTime.currentTurn, gameTime.effectiveNow))
      return false;
  }

  const now = new Date();
  const candidacies = await nominationCollection<ChamberNomination>(db)
    .find(nominationFilter)
    .sort({ votesFor: -1 })
    .toArray();

  // No candidates: close the election and vacate the role.
  if (candidacies.length === 0) {
    await vacateCongressLeadershipRole(db, leaderRole, now);

    await electionCollection<SenateLeadershipElection | HouseLeadershipElection>(db).updateOne(
      { _id: role },
      { $set: { status: "closed", updatedAt: now } }
    );
    return true;
  }

  // Has candidates: declare the winner by the seat-scoped seat-weighted
  // count (not the cached `votesFor`, which can include de-seated voters), so
  // the resolved winner matches what the leadership page displays.
  const leadershipOfficeType = chamber === "senate" ? "senate" : "house";
  const countedCandidacies = await Promise.all(
    candidacies.map(async (c) => ({
      nom: c,
      count: (await computeCongressLeadershipTally(db, leadershipOfficeType, c.votes)).votesFor,
    }))
  );
  countedCandidacies.sort(
    (a, b) => b.count - a.count || a.nom.createdAt.getTime() - b.nom.createdAt.getTime()
  );
  const winner = countedCandidacies[0]!.nom;

  await nominationCollection<ChamberNomination>(db).updateOne(
    { _id: winner._id },
    { $set: { status: "confirmed", updatedAt: now } }
  );

  await nominationCollection<ChamberNomination>(db).updateMany(
    {
      role,
      _id: { $ne: winner._id },
      status: { $in: ["open", "voting"] },
    } as Filter<ChamberNomination>,
    {
      $set: { status: "failed", updatedAt: now },
    }
  );

  await congressLeadersCollection(db).updateOne(
    { role: leaderRole },
    {
      $set: {
        role: leaderRole,
        characterId: winner.nomineeId,
        characterName: winner.nomineeName,
        party: winner.nomineeParty,
        nominatedBy: winner.nominatedById,
        electedAt: now,
        updatedAt: now,
      },
      $setOnInsert: { createdAt: now },
    },
    { upsert: true }
  );

  await afterCommit(db, async () => {
    try {
      const { markCongressLeadershipHeld } = await import("@/lib/wiki/markCongressLeadership");
      await markCongressLeadershipHeld(unboundDb(db), winner.nomineeId.toString(), now);
    } catch (err) {
      logger.error("Turn", "Failed to mark leadership", err, {
        errorCode: "mark_leadership_failed",
        operation: "leadership_election_resolution",
        chamber,
        role,
        timestamp: now.toISOString(),
      });
    }
  });

  // Atomically claim the close so a concurrent resolver (turn phase racing a
  // real-time action, or two containers overlapping on redeploy) cannot also
  // announce this result. Only the caller that flips voting→closed posts.
  const claimed = await claimStatusTransition(
    db,
    chamber === "senate" ? "senateLeadershipElections" : "houseLeadershipElections",
    { _id: role, status: "voting" },
    { $set: { status: "closed", updatedAt: now } }
  );

  if (claimed) {
    const roleLabel = leadershipRoleLabel(leaderRole);
    const chamberLabel = chamber === "senate" ? "Senate" : "House";
    const nomineeAvatarUrl = (
      await charactersCollection(db).findOne(
        { _id: winner.nomineeId },
        { projection: { avatarUrl: 1 } }
      )
    )?.avatarUrl;
    await afterCommit(db, () =>
      sendCountryGameEvent("US", {
        title: `Leadership Election Result: ${roleLabel}`,
        description: `**${winner.nomineeName}** has been elected as **${roleLabel}** in the ${chamberLabel}.`,
        color: DISCORD_COLORS.leadership,
        footer: { text: "A House Divided" },
        timestamp: now.toISOString(),
        ...(nomineeAvatarUrl ? { thumbnail: { url: nomineeAvatarUrl } } : {}),
      }).catch(() => {})
    );
  }

  return true;
}

// ─── Auto-trigger leadership elections after chamber votes ────────────────────

/**
 * Auto-nominate the incumbent into a freshly-opened leadership election,
 * provided they are a player, still hold a seat in the correct chamber,
 * and remain eligible under the role's policy.
 */
async function autoNominateIncumbent(
  db: Db,
  role: SenateLeadershipElectionRole | HouseLeadershipElectionRole,
  leaderRole: LeadershipRole,
  officeType: "house" | "senate",
  policy: RoleEligibilityPolicy,
  ctx: ChamberLeadershipContext,
  now: Date
): Promise<void> {
  const leader = await congressLeadersCollection(db).findOne({ role: leaderRole });
  if (!leader?.characterId) return;

  const hasSeat = await electedOfficialsCollection(db).findOne({
    officeType,
    characterId: leader.characterId,
  });
  if (!hasSeat) return;

  const char = await charactersCollection(db).findOne(
    { _id: leader.characterId },
    { projection: { party: 1, homeState: 1 } }
  );
  if (!char) return;

  const incumbentParty = char.party ?? leader.party ?? null;
  if (!isPartyEligible(policy, incumbentParty, ctx)) return;

  const nominationCol =
    officeType === "senate"
      ? senateLeadershipNominationsCollection
      : houseLeadershipNominationsCollection;

  // Idempotent: runs once per resolved seat, so a single general election
  // triggers it multiple times with the same game-clock `now`; a bare insert
  // produced duplicate incumbent nominations. Upsert on the active
  // (role, nominee) so a second call is a no-op. A partial unique index on
  // {role, nomineeId} (status open/voting) is the concurrency backstop.
  await nominationCol<Document>(db).updateOne(
    { role, nomineeId: leader.characterId, status: { $in: ["open", "voting"] } },
    {
      $setOnInsert: {
        _id: new ObjectId(),
        role,
        nomineeId: leader.characterId,
        nomineeName: leader.characterName,
        nomineeParty: incumbentParty ?? undefined,
        nomineeState: char.homeState ?? undefined,
        nominatedById: leader.characterId,
        nominatedByName: "Incumbent",
        status: "voting",
        votesFor: 0,
        votesAgainst: 0,
        votes: {},
        createdAt: now,
        updatedAt: now,
      },
    },
    { upsert: true }
  );
}

/**
 * Auto-nominate the incumbent Speaker or President Pro Tempore into a
 * freshly-opened election. Mirrors {@link autoNominateIncumbent} but writes
 * to the singleton-style collections (`speakerNominations` /
 * `senateLeadershipNominations` keyed by `role: "pro_tempore"`).
 */
async function autoNominateStandingIncumbent(
  db: Db,
  leaderRole: LeadershipRole,
  officeType: "house" | "senate",
  nominationCollection: "speakerNominations" | "senateLeadershipNominations",
  role: "current" | "pro_tempore",
  policy: RoleEligibilityPolicy,
  ctx: ChamberLeadershipContext,
  now: Date
): Promise<void> {
  const speaker = await congressLeadersCollection(db).findOne({ role: leaderRole });
  if (!speaker?.characterId) return;

  const hasSeat = await electedOfficialsCollection(db).findOne({
    officeType,
    characterId: speaker.characterId,
  });
  if (!hasSeat) return;

  const char = await charactersCollection(db).findOne(
    { _id: speaker.characterId },
    { projection: { party: 1, homeState: 1 } }
  );
  if (!char) return;

  const incumbentParty = char.party ?? speaker.party ?? null;
  if (!isPartyEligible(policy, incumbentParty, ctx)) return;

  // Idempotent: dedup on the active nominee, scoped by `role` for
  // senateLeadershipNominations which shares the collection across roles.
  const roleFilter = nominationCollection === "senateLeadershipNominations" ? { role } : {};
  await (
    nominationCollection === "speakerNominations"
      ? speakerNominationsCollection<Document>(db)
      : senateLeadershipNominationsCollection<Document>(db)
  ).updateOne(
    { ...roleFilter, nomineeId: speaker.characterId, status: { $in: ["open", "voting"] } },
    {
      $setOnInsert: {
        _id: new ObjectId(),
        ...(nominationCollection === "senateLeadershipNominations" ? { role } : {}),
        nomineeId: speaker.characterId,
        nomineeName: speaker.characterName,
        nomineeParty: incumbentParty ?? undefined,
        nomineeState: char.homeState ?? undefined,
        nominatedById: speaker.characterId,
        nominatedByName: "Incumbent",
        status: "voting",
        votesFor: 0,
        votesAgainst: 0,
        votes: {},
        createdAt: now,
        updatedAt: now,
      },
    },
    { upsert: true }
  );
}

/**
 * Fails active House leadership nominations whose nominee is no longer
 * eligible under that role's policy. Called when chamber composition
 * changes so stale nominations from a prior alignment don't persist into
 * the next election cycle.
 */
export async function clearIneligibleHouseLeadershipNominations(
  db: Db,
  ctx: ChamberLeadershipContext,
  now: Date
): Promise<void> {
  const roles: HouseLeadershipElectionRole[] = [
    "majority_leader",
    "minority_leader",
    "majority_whip",
    "minority_whip",
  ];
  const policiesByRole = new Map<HouseLeadershipElectionRole, RoleEligibilityPolicy>();
  for (const role of roles) {
    const policy = POLICY_BY_ROLE[houseElectionRoleToLeader(role)];
    if (policy.kind !== "any-seated") policiesByRole.set(role, policy);
  }
  if (policiesByRole.size === 0) return;

  const activeStatuses: HouseLeadershipNomination["status"][] = ["open", "voting"];
  const nominations = houseLeadershipNominationsCollection(db);
  const activeNominations = await nominations
    .find({ role: { $in: [...policiesByRole.keys()] }, status: { $in: activeStatuses } })
    .toArray();

  const toFail = activeNominations
    .filter((nomination) => {
      const policy = policiesByRole.get(nomination.role);
      return policy !== undefined && !isPartyEligible(policy, nomination.nomineeParty ?? null, ctx);
    })
    .map((nomination) => nomination._id);
  if (toFail.length === 0) return;

  await nominations.updateMany(
    { _id: { $in: toFail }, status: { $in: activeStatuses } },
    { $set: { status: "failed", updatedAt: now } }
  );
}

/**
 * Called automatically when a house or senate general election resolves.
 * Opens a 24-hour leadership election window for each relevant role,
 * but only if no election for that role is already underway.
 *
 * House elections resolve → Speaker + Majority Leader + Minority Leader (House)
 * Senate elections resolve → Pro Tempore + Majority Leader + Minority Leader (Senate)
 */
/**
 * Whether who actually holds `leaderRole` differs from `expectedParty` under
 * current chamber composition, i.e. whether a new leadership election is
 * warranted. Without this gate, incidental House seat resolutions reopen a
 * Speaker/Leader/Whip cycle, re-electing the incumbent and spamming a
 * "Leadership Election Result" notice for an office that never changed hands.
 *
 * Returns true (election warranted) when `expectedParty` is null, when the
 * role is vacant, or when the seated holder's party no longer matches.
 */
async function hasControllingPartyChanged(
  db: Db,
  leaderRole: LeadershipRole,
  expectedParty: string | null
): Promise<boolean> {
  if (expectedParty == null) return true;
  const current = await congressLeadersCollection(db).findOne({ role: leaderRole });
  if (!current?.characterId) return true;
  return current.party !== expectedParty;
}

export async function triggerLeadershipElectionsAfterChamberVote(
  db: Db,
  chamber: "house" | "senate",
  now: Date
): Promise<void> {
  const partyMap = await getPartyMap(db, "US");
  // Turn-based close anchor, derived the same way the resolver reads it so the
  // window is exactly DURATION turns regardless of game-clock drift.
  const currentTurn = (await getGameTime()).currentTurn;
  const endsOnTurn = currentTurn + LEADERSHIP_ELECTION_DURATION_MS / 3_600_000;

  if (chamber === "house") {
    const house = await getHouseComposition(db, partyMap);
    const endsAt = new Date(now.getTime() + LEADERSHIP_ELECTION_DURATION_MS);
    const ctx = buildChamberLeadershipContext({
      composition: house.composition,
      majorityParty: house.majorityParty,
      majorityBloc: house.majorityBloc,
    });

    // Clear any nominations whose party is no longer eligible for that role.
    await clearIneligibleHouseLeadershipNominations(db, ctx, now);

    // ── House Majority / Minority Leader + Whip ──────────────────────────────
    const houseRoles: HouseLeadershipElectionRole[] = [
      "majority_leader",
      "minority_leader",
      "majority_whip",
      "minority_whip",
    ];
    const houseExistingByRole = new Map(
      (
        await houseLeadershipElectionsCollection(db)
          .find({ _id: { $in: houseRoles } })
          .toArray()
      ).map((el) => [el._id, el])
    );
    const houseRolesToOpen: Array<{
      role: HouseLeadershipElectionRole;
      leaderRole: LeadershipRole;
      policy: RoleEligibilityPolicy;
    }> = [];
    for (const role of houseRoles) {
      const leaderRole = houseElectionRoleToLeader(role);
      const policy = POLICY_BY_ROLE[leaderRole];
      const expectedParty =
        role === "majority_leader" || role === "majority_whip"
          ? house.majorityParty
          : house.minorityParty;
      if (!(await hasControllingPartyChanged(db, leaderRole, expectedParty))) continue;

      const existing = houseExistingByRole.get(role);
      if (existing?.status === "voting" && !isLeadershipElectionClosed(existing, currentTurn, now))
        continue;
      houseRolesToOpen.push({ role, leaderRole, policy });
    }
    if (houseRolesToOpen.length > 0) {
      const openRoleIds = houseRolesToOpen.map((r) => r.role);
      await houseLeadershipNominationsCollection(db).updateMany(
        { role: { $in: openRoleIds }, status: { $in: ["open", "voting"] } },
        { $set: { status: "failed", updatedAt: now } }
      );
      await houseLeadershipElectionsCollection(db).bulkWrite(
        openRoleIds.map((role) => ({
          updateOne: {
            filter: { _id: role },
            update: {
              $set: {
                _id: role,
                status: "voting",
                startedAt: now,
                endsAt,
                endsOnTurn,
                updatedAt: now,
              },
            },
            upsert: true,
          },
        })),
        { ordered: false }
      );
      for (const { role, leaderRole, policy } of houseRolesToOpen) {
        await autoNominateIncumbent(db, role, leaderRole, "house", policy, ctx, now);
        logger.info("Turn", "House leadership election opened", {
          role,
          endsAt: endsAt.toISOString(),
        });
      }
    }

    // ── Speaker ───────────────────────────────────────────────────────────────
    const speakerPolicy = POLICY_BY_ROLE.speaker_of_the_house;
    const speakerControlChanged = await hasControllingPartyChanged(
      db,
      "speaker_of_the_house",
      house.majorityParty
    );
    const speakerExisting = speakerControlChanged
      ? await speakerElectionsCollection(db).findOne({ _id: "current" })
      : null;
    if (
      speakerControlChanged &&
      !(
        speakerExisting?.status === "voting" &&
        !isLeadershipElectionClosed(speakerExisting, currentTurn, now)
      )
    ) {
      await speakerNominationsCollection(db).updateMany(
        { status: { $in: ["open", "voting"] } },
        { $set: { status: "failed", updatedAt: now } }
      );
      await speakerElectionsCollection(db).updateOne(
        { _id: "current" },
        {
          $set: {
            _id: "current",
            status: "voting",
            rejectionVotes: {},
            outcome: null,
            startedAt: now,
            endsAt,
            endsOnTurn,
            updatedAt: now,
          },
        },
        { upsert: true }
      );
      await autoNominateStandingIncumbent(
        db,
        "speaker_of_the_house",
        "house",
        "speakerNominations",
        "current",
        speakerPolicy,
        ctx,
        now
      );
      logger.info("Turn", "Speaker election opened", { endsAt: endsAt.toISOString() });
    }
  } else {
    // ── Senate Pro Tempore / Majority / Minority Leader / Whip ────────────────
    const senate = await getSenateComposition(db, partyMap);
    const endsAt = new Date(now.getTime() + LEADERSHIP_ELECTION_DURATION_MS);
    const ctx = buildChamberLeadershipContext({
      composition: senate.composition,
      majorityParty: senate.majorityParty,
      majorityBloc: senate.majorityBloc,
    });

    // Reopen Senate leadership roles when the party that should hold one (per
    // composition) differs from who holds it, same rule as the House loop.
    // The in-flight guard below keeps this idempotent across the per-seat
    // trigger calls a general election makes.
    const senateRoles: {
      role: SenateLeadershipElectionRole;
      autoNominateStanding?: boolean;
    }[] = [
      { role: "pro_tempore", autoNominateStanding: true },
      { role: "majority_leader" },
      { role: "minority_leader" },
      { role: "majority_whip" },
      { role: "minority_whip" },
    ];
    const senateExistingByRole = new Map(
      (
        await senateLeadershipElectionsCollection(db)
          .find({ _id: { $in: senateRoles.map((r) => r.role) } })
          .toArray()
      ).map((el) => [el._id, el])
    );
    const senateRolesToOpen: Array<{
      role: SenateLeadershipElectionRole;
      leaderRole: LeadershipRole;
      policy: RoleEligibilityPolicy;
      autoNominateStanding?: boolean;
    }> = [];
    for (const { role, autoNominateStanding } of senateRoles) {
      const leaderRole = senateElectionRoleToLeader(role);
      // Pro Tempore + the majority roles are majority-party held; the minority
      // roles are minority-party held. Compare each against the expected party.
      const expectedParty =
        role === "minority_leader" || role === "minority_whip"
          ? senate.minorityParty
          : senate.majorityParty;
      if (!(await hasControllingPartyChanged(db, leaderRole, expectedParty))) continue;

      const policy = POLICY_BY_ROLE[leaderRole];
      const existing = senateExistingByRole.get(role);
      if (existing?.status === "voting" && !isLeadershipElectionClosed(existing, currentTurn, now))
        continue;
      senateRolesToOpen.push({ role, leaderRole, policy, autoNominateStanding });
    }
    if (senateRolesToOpen.length > 0) {
      const openRoleIds = senateRolesToOpen.map((r) => r.role);
      await senateLeadershipNominationsCollection(db).updateMany(
        { role: { $in: openRoleIds }, status: { $in: ["open", "voting"] } },
        { $set: { status: "failed", updatedAt: now } }
      );
      await senateLeadershipElectionsCollection(db).bulkWrite(
        openRoleIds.map((role) => ({
          updateOne: {
            filter: { _id: role },
            update: {
              $set: {
                _id: role,
                status: "voting",
                startedAt: now,
                endsAt,
                endsOnTurn,
                updatedAt: now,
              },
            },
            upsert: true,
          },
        })),
        { ordered: false }
      );
      for (const { role, leaderRole, policy, autoNominateStanding } of senateRolesToOpen) {
        if (autoNominateStanding) {
          await autoNominateStandingIncumbent(
            db,
            "president_pro_tempore",
            "senate",
            "senateLeadershipNominations",
            "pro_tempore",
            policy,
            ctx,
            now
          );
        } else {
          await autoNominateIncumbent(db, role, leaderRole, "senate", policy, ctx, now);
        }
        logger.info("Turn", "Senate leadership election opened", {
          role,
          endsAt: endsAt.toISOString(),
        });
      }
    }
  }
}

/**
 * Auto-resolve any leadership elections whose voting window has expired.
 * Called each turn from turnSystem.ts — mirrors the admin "force_end" flow.
 *
 * Uses the game clock so the endsAt comparison matches turn-based resolution
 * even when real wall-time has drifted ahead of the last successful turn.
 */
export async function resolveExpiredLeadershipElections(db: Db): Promise<void> {
  const gameTime = await getGameTime();
  const now = gameTime.effectiveNow;
  const currentTurn = gameTime.currentTurn;

  // House leadership (leaders + whips)
  const houseRoleToLeader: Record<HouseLeadershipElectionRole, LeadershipRole> = {
    majority_leader: "majority_leader_house",
    minority_leader: "minority_leader_house",
    majority_whip: "majority_whip_house",
    minority_whip: "minority_whip_house",
  };
  const houseRoles = Object.keys(houseRoleToLeader) as HouseLeadershipElectionRole[];
  const openHouseByRole = new Map(
    (
      await houseLeadershipElectionsCollection(db)
        .find({ _id: { $in: houseRoles }, status: "voting" })
        .toArray()
    ).map((el) => [el._id, el])
  );
  for (const role of houseRoles) {
    const el = openHouseByRole.get(role);
    if (el && isLeadershipElectionClosed(el, currentTurn, now)) {
      await resolveLeadershipElection(db, role, houseRoleToLeader[role], "house", true);
      logger.info("Turn", "Auto-resolved house leadership election", { role });
    }
  }

  // Senate leadership (pro tempore + leaders + whips)
  const senateRoleToLeader: Record<SenateLeadershipElectionRole, LeadershipRole> = {
    pro_tempore: "president_pro_tempore",
    majority_leader: "majority_leader_senate",
    minority_leader: "minority_leader_senate",
    majority_whip: "majority_whip_senate",
    minority_whip: "minority_whip_senate",
  };
  const senateRoles = Object.keys(senateRoleToLeader) as SenateLeadershipElectionRole[];
  const openSenateByRole = new Map(
    (
      await senateLeadershipElectionsCollection(db)
        .find({ _id: { $in: senateRoles }, status: "voting" })
        .toArray()
    ).map((el) => [el._id, el])
  );
  for (const role of senateRoles) {
    const el = openSenateByRole.get(role);
    if (el && isLeadershipElectionClosed(el, currentTurn, now)) {
      await resolveLeadershipElection(db, role, senateRoleToLeader[role], "senate", true);
      logger.info("Turn", "Auto-resolved senate leadership election", { role });
    }
  }

  // Speaker (US House)
  const speakerEl = await speakerElectionsCollection(db).findOne({ _id: "current" });
  if (speakerEl?.status === "voting" && isLeadershipElectionClosed(speakerEl, currentTurn, now)) {
    const { resolveSpeakerElection } =
      await import("@/lib/congress/speaker/resolveSpeakerElection");
    const partyMap = await getPartyMap(db, "US");
    await resolveSpeakerElection(db, partyMap, true);
    logger.info("Turn", "Auto-resolved Speaker election");
  }

  // Bundestagspräsident (DE) — same auto-resolve pattern. Imported lazily
  // to keep the per-turn resolution path lean when no DE election is open.
  const bundestagspraesidentEl = await bundestagspraesidentElectionsCollection(db).findOne({
    _id: "current",
  });
  if (
    bundestagspraesidentEl?.status === "voting" &&
    isLeadershipElectionClosed(bundestagspraesidentEl, currentTurn, now)
  ) {
    const { resolveBundestagspraesidentElection } =
      await import("@/lib/congress/bundestagspraesident/resolveElection");
    const partyMap = await getPartyMap(db, "DE");
    await resolveBundestagspraesidentElection(db, partyMap, true);
    logger.info("Turn", "Auto-resolved Bundestagspräsident election");
  }

  // NPC Standing Committee Chairman (CN) — same auto-resolve pattern. Imported
  // lazily to keep the per-turn resolution path lean when no CN election is open.
  const npcscChairEl = await npcscChairElectionsCollection(db).findOne({ _id: "current" });
  if (
    npcscChairEl?.status === "voting" &&
    isLeadershipElectionClosed(npcscChairEl, currentTurn, now)
  ) {
    const { resolveNpcscChairElection } = await import("@/lib/congress/npcscChair/resolveElection");
    const partyMap = await getPartyMap(db, "CN");
    await resolveNpcscChairElection(db, partyMap, true);
    logger.info("Turn", "Auto-resolved NPC Standing Committee Chairman election");
  }

  // CPPCC Chairman (CN) — same auto-resolve pattern.
  const cppccChairEl = await cppccChairElectionsCollection(db).findOne({ _id: "current" });
  if (
    cppccChairEl?.status === "voting" &&
    isLeadershipElectionClosed(cppccChairEl, currentTurn, now)
  ) {
    const { resolveCppccChairElection } = await import("@/lib/congress/cppccChair/resolveElection");
    const partyMap = await getPartyMap(db, "CN");
    await resolveCppccChairElection(db, partyMap, true);
    logger.info("Turn", "Auto-resolved CPPCC Chairman election");
  }
}

/**
 * Vacate every Congress leadership office whose holder no longer sits in the
 * chamber it requires — lost re-election, withdrew from their race, changed
 * chambers, took a Governor's seat — and open the election to refill it.
 *
 * Runs every turn, not only when a general resolves. A seat can be given up at
 * any time, and the only other thing that noticed was a lazy check on the
 * congress page GETs, so a chair could stand empty for hours until somebody
 * happened to open the page.
 *
 * Safe to run every turn because it fires on the holder-loses-seat transition:
 * once the chair is vacant it is skipped, so it cannot re-open a race that a
 * previous one resolved into a vacancy.
 *
 * @returns how many chairs it actually emptied.
 */
export async function vacateLeadershipForLostSeats(db: Db): Promise<number> {
  const now = new Date();

  // All leadership roles and their required chamber. `bundestag` covers the
  // DE Bundestagspräsident — same shape as house/senate (one chamber → one
  // officeType → one membership set).
  const leadershipRoles: Array<{
    role: LeadershipRole;
    chamber: "house" | "senate" | "bundestag" | "npcDelegate";
  }> = [
    { role: "speaker_of_the_house", chamber: "house" },
    { role: "majority_leader_house", chamber: "house" },
    { role: "minority_leader_house", chamber: "house" },
    { role: "majority_whip_house", chamber: "house" },
    { role: "minority_whip_house", chamber: "house" },
    { role: "president_pro_tempore", chamber: "senate" },
    { role: "majority_leader_senate", chamber: "senate" },
    { role: "minority_leader_senate", chamber: "senate" },
    { role: "majority_whip_senate", chamber: "senate" },
    { role: "minority_whip_senate", chamber: "senate" },
    { role: "speaker_of_the_bundestag", chamber: "bundestag" },
    { role: "chair_npcsc", chamber: "npcDelegate" },
    { role: "chair_cppcc", chamber: "npcDelegate" },
  ];

  // Fetch all current leaders
  const leaderDocs = await congressLeadersCollection(db)
    .find({ role: { $in: leadershipRoles.map((r) => r.role) } })
    .toArray();

  const leaderRoleToDoc = new Map(leaderDocs.map((d) => [d.role, d]));

  // Only the seat rows of the thirteen people in question. This runs every turn
  // now, so reading every official of all four chambers to answer it (264 rows
  // on live today, unprojected, and unbounded as the world grows) is work worth
  // not doing hourly. Note a row can carry many seats — CN's 14 npcDelegate rows
  // stand for ~2,980 delegates — so row counts understate what a scan reads.
  // `nppId` is checked too: an NPP-held chair stores the NPP id in
  // `congressLeaders.characterId`, and its seat row keys that id under `nppId`.
  const seatedByChamber = new Map<string, Set<string>>();
  const holderIds = leaderDocs.flatMap((doc) => (doc.characterId ? [doc.characterId] : []));
  if (holderIds.length === 0) return 0;

  const seats = await electedOfficialsCollection(db)
    .find(
      {
        officeType: { $in: ["house", "senate", "bundestag", "npcDelegate"] },
        $or: [{ characterId: { $in: holderIds } }, { nppId: { $in: holderIds } }],
      },
      { projection: { characterId: 1, nppId: 1, officeType: 1 } }
    )
    .toArray();
  for (const seat of seats) {
    if (!seat.officeType) continue;
    const set = seatedByChamber.get(seat.officeType) ?? new Set<string>();
    // Both ids, not whichever is set first: a row can carry a character and an
    // NPP, and reading only one of them would leave a seated holder looking
    // seatless and vacate a chair that is filled.
    if (seat.characterId) set.add(seat.characterId.toString());
    if (seat.nppId) set.add(seat.nppId.toString());
    seatedByChamber.set(seat.officeType, set);
  }

  // A chamber with no seats at all is a failed or not-yet-seeded read, not a
  // chamber that lost every member. Without this one bad read would empty a
  // whole leadership slate and announce a race for every seat. Counted lazily
  // and once per chamber, so a normal turn — where every holder is still seated
  // — never issues it at all.
  const chamberSeatCounts = new Map<string, number>();
  const chamberHasSeats = async (chamber: string): Promise<boolean> => {
    const cached = chamberSeatCounts.get(chamber);
    if (cached !== undefined) return cached > 0;
    const count = await electedOfficialsCollection(db).countDocuments({ officeType: chamber });
    chamberSeatCounts.set(chamber, count);
    return count > 0;
  };

  const lostSeats: Array<{
    leaderRole: LeadershipRole;
    holderId: ObjectId;
    formerHolderName?: string;
  }> = [];

  for (const { role, chamber } of leadershipRoles) {
    const leaderDoc = leaderRoleToDoc.get(role);
    // An already-vacant chair is not a fresh vacancy. Keying on "the holder
    // lost their seat" rather than "the seat is empty" is what keeps this a
    // transition check instead of a poller: a race nobody enters resolves by
    // vacating the role and closing, which a poller would re-open forever.
    if (!leaderDoc?.characterId) continue;

    const charId = leaderDoc.characterId.toString();
    if (seatedByChamber.get(chamber)?.has(charId)) continue;
    if (!(await chamberHasSeats(chamber))) continue;

    logger.info("Turn", "Vacating leadership role because the leader no longer holds a seat", {
      role,
      chamber,
      characterName: leaderDoc.characterName,
    });
    lostSeats.push({
      leaderRole: role,
      holderId: leaderDoc.characterId,
      formerHolderName: leaderDoc.characterName,
    });
  }

  if (lostSeats.length === 0) return 0;

  // Vacate AND open the race to refill each chair. Vacating alone is what left
  // the House with no Speaker: the seat-loss sweep emptied the chair, and the
  // Speaker's own auto-open (`vacateSpeakerIfLostSeat`) then early-returned
  // because `characterId` was already null, so nothing ever refilled it.
  // Imported lazily because `reconcilePartyEligibility` imports this module.
  const { vacateAllLeadershipRoles } =
    await import("@/lib/congress/leadership/reconcilePartyEligibility");
  const vacated = await vacateAllLeadershipRoles(db, lostSeats, now);
  return vacated.length;
}
