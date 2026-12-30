import { boundSession, withSessionDb } from "@/lib/db/sessionDb";
/**
 * Alignment turn phase — the only per-turn write path for country alignment.
 *
 * Runs AFTER the international-organizations batch: drift reads the memberships
 * that phase writes, so it must not join it.
 *
 * Order within a country: cross the era first (so everything below is expressed
 * in the poles the world actually has), then gather the turn's whole pull —
 * membership channels, queued influence plays, and the counter-ops those plays
 * provoke — into ONE vector, then drift once. Routing plays through the same
 * vector is what makes them share the per-nation cap with drift instead of
 * stacking on top of it. Finally snapshot the pre-drift shares, so the Ledger's
 * Trend column measures this turn's movement.
 */
import {
  loadOrganizationCashContext,
  withOrganizationCashBatch,
  type OrganizationCashContext,
} from "@/lib/internationalOrganizations/cashLedger";
import { ObjectId, type AnyBulkWriteOperation, type Db } from "mongodb";
import { applyEraCrossing } from "@/lib/alignment/crossing";
import { computeDrift, membershipPullForTurn } from "@/lib/alignment/drift";
import { pointsForSpend, pullForPlay } from "@/lib/alignment/influence";
import {
  effectivePlayPoints,
  type PlayContribution,
} from "@/lib/alignment/rules/effectivePlayPoints";
import { loadGdpUsdMillionsByEntity } from "@/lib/internationalOrganizations/entityGdp";
import { GDP_MILLIONS_TO_USD } from "@/lib/constants/internationalOrganizations";
import { closeDueCrises, openCrisisTargets, openDueCrises } from "@/lib/alignment/crisisTurn";
import { JOIN_SHARE, SUSTAIN_TURNS, standingFor } from "@/lib/alignment/membershipEligibility";
import { resolveOpeningShares } from "@/lib/alignment/seedAlignment";
import { getDissolvedCountryIds } from "@/lib/country/registeredCountries";
import { applyAlignmentToMembership } from "@/lib/alignment/sphereProjection";
import { leadFor } from "@/lib/alignment/project";
import {
  ALIGNMENT_GATES,
  CRISIS_TURN_CAP,
  type AlignmentPoleId,
} from "@/lib/constants/alignmentEras";
import { ROSTER_BY_KEY, type AlignmentCountryKey } from "@/lib/constants/alignmentRoster";
import type { CountryId } from "@/lib/constants/countries";
import { getAlignmentPlaysCollection, getCountryAlignmentsCollection } from "@/lib/db/collections";
import type { GameState } from "@/lib/db/types";
import type { AlignmentPlay } from "@/lib/db/types/alignmentPlay";
import {
  blocPlayEffectiveness,
  computeBlocStress,
  type BlocStressBreakdown,
} from "@/lib/alignment/blocStress";
import { loadWorldPreset } from "@/lib/currency/gdpAnchorRate";
import { resolveGameYear } from "@/lib/era/era";
import { getAllCountryAccess } from "@/lib/countryAccess";
import {
  getOrganizationLegislationCollection,
  getOrganizationMembershipsCollection,
} from "@/lib/db/collections";
import { removeOrganizationMembership } from "@/lib/internationalOrganizations/withdrawalBills";
import { creditOrganizationFund } from "@/lib/internationalOrganizations/organizationFund";
import { loadOrganizationDef } from "@/lib/internationalOrganizations/service";
import { isOrganizationFoundedLive } from "@/lib/internationalOrganizations/founding";
import { getOrganizationProposalsCollection } from "@/lib/db/collections";
import { ORG_PROPOSAL_VOTING_TURNS } from "@/lib/constants/internationalOrganizations";
import {
  saveSphereMembership,
  type PersistedSphereMembership,
} from "@/lib/world/spheres/membershipStore";
import { KeyedQueue, runInLanes } from "./settlementLanes";
import { assertValidSphereMembership } from "@/lib/world/spheres/relationships";
import { loadAlignmentTopology } from "@/lib/alignment/topology";
import { loadBackgroundStancePulls } from "@/lib/alignment/backgroundStancePulls";
import { getGameStateCollection } from "@/lib/db/collections/gameState";
import { organizationMembershipsCollection } from "@/lib/db/repositories/organizationMemberships";
import { sphereMembershipsCollection } from "@/lib/db/repositories/sphereMemberships";

// Membership pull lives in `drift.ts` as `membershipPullForTurn`, alongside the
// ceiling it is bounded by.
/**
 * Share points a bloc loses per turn in a nation it is sanctioning.
 *
 * Sanctions were a free hit: a bloc could embargo a country with no political
 * consequence at all. Now the coercion costs the coercer standing in the very
 * country it is squeezing — the historical pattern, and something a rival can
 * bait an opponent into.
 *
 * Deliberately smaller than `MEMBERSHIP_PULL`, so a bloc sanctioning its own
 * member sours the relationship without expelling it by accident: the tie still
 * nets positive, just far less than an unsanctioned member's would.
 */
const SANCTIONS_ALIGNMENT_EROSION = 1;

export interface AlignmentPhaseResult {
  countriesDrifted: number;
  erasCrossed: number;
  /** Sphere memberships re-pointed because alignment moved. */
  spheresSynced: number;
  /** Rows created for entities that came into existence after the world was seeded. */
  rowsHealed: number;
  /** Queued influence plays consumed this turn. */
  playsResolved: number;
  /**
   * Plays that bought nothing and had their spend returned to the org fund —
   * the target locked or lost its row between commit and resolve.
   */
  playsRefunded: number;
  /**
   * Bloc stress by channel organisation, 0-1. Reported rather than hidden: it
   * dampens the bloc's own plays, and a player who cannot see why their spending
   * bought less would read that as the game cheating rather than as pressure.
   */
  blocStress: Record<string, number>;
  /** Members that left a bloc because their alignment collapsed. */
  defections: number;
  /** Player-controlled members flagged as wobbling but left alone. */
  defectionWarnings: number;
  /** Non-player nations that asked to join a bloc they have swung toward. */
  joinRequests: number;
  /** Flashpoints opened this turn. */
  crisesOpened: number;
  /** Flashpoints settled this turn. */
  crisesResolved: number;
}

export async function processAlignmentTurn(
  db: Db,
  currentTurn: number
): Promise<AlignmentPhaseResult> {
  const gs = await (
    await getGameStateCollection(db)
  ).findOne(
    { _id: "current" },
    {
      projection: {
        currentYear: 1,
        currentTurn: 1,
        startingYear: 1,
      },
    }
  );

  const cashContext = await loadOrganizationCashContext(db, currentTurn);
  return withOrganizationCashBatch(db, cashContext, (batch) =>
    processEnabledAlignmentTurn(db, currentTurn, gs, batch)
  );
}

async function processEnabledAlignmentTurn(
  db: Db,
  currentTurn: number,
  gs: GameState | null,
  cashContext: OrganizationCashContext | null
): Promise<AlignmentPhaseResult> {
  const year = (gs ? resolveGameYear(gs) : null) ?? new Date().getFullYear();
  const topology = await loadAlignmentTopology(db, year);
  const { poles } = topology;

  const col = await getCountryAlignmentsCollection(db);
  const [allDocs, memberships, dissolved, stancePulls] = await Promise.all([
    col.find({}).toArray(),
    organizationMembershipsCollection(db)
      .find({})
      .project<{
        organizationId: string;
        countryId: CountryId;
        wantsOutSinceTurn?: number | null;
        joinedTurn?: number | null;
      }>({
        organizationId: 1,
        countryId: 1,
        wantsOutSinceTurn: 1,
        joinedTurn: 1,
      })
      .toArray(),
    getDissolvedCountryIds(db),
    loadBackgroundStancePulls(db, poles),
  ]);

  // A country absorbed into another keeps its alignment row, and that row keeps
  // whatever join-ready clock was running when it died. Dropping the row here,
  // at the one place every later loop reads from, retires the dead state from
  // drift, accession and the self-heal together — a state that no longer exists
  // does not lean toward a bloc, and must not go on asking to join one.
  //
  // The test is dissolution, NOT registry membership: most entities the world
  // models (Canada, the Benelux, Albania, the Soviet republics) have no
  // countryGameStates row at all and are perfectly alive. Gating on the registry
  // would freeze out the very population accession exists for.
  const docs = allDocs.filter((d) => !dissolved.has(d.entityId));

  const orgsByCountry = new Map<CountryId, Set<string>>();
  for (const m of memberships) {
    const set = orgsByCountry.get(m.countryId) ?? new Set<string>();
    set.add(m.organizationId);
    orgsByCountry.set(m.countryId, set);
  }

  // Bloc stress — one gauge per channel org, computed from the memberships and
  // alignment docs already in hand, so it costs no extra round-trip. See
  // `blocStress.ts`: a bloc whose members are contested, heading for the door,
  // or freshly acceded pushes less hard everywhere until it settles.
  const sharesByEntity = new Map(docs.map((d) => [d.entityId, d.shares ?? {}]));
  const stressByOrg = new Map<string, BlocStressBreakdown>();
  for (const channel of topology.channels) {
    const orgMembers = memberships.filter((m) => m.organizationId === channel.organizationId);
    stressByOrg.set(
      channel.organizationId,
      computeBlocStress(
        orgMembers.map((m) => {
          const memberShares = sharesByEntity.get(m.countryId) ?? {};
          // Largest share any OTHER pole holds — what makes a member contested.
          const rivalShare = poles
            .filter((p) => p !== channel.poleId)
            .reduce((max, p) => Math.max(max, memberShares[p] ?? 0), 0);
          return {
            entityId: m.countryId,
            share: memberShares[channel.poleId] ?? 0,
            rivalShare,
            wantsOutSinceTurn: m.wantsOutSinceTurn,
            joinedTurn: m.joinedTurn,
          };
        }),
        currentTurn
      )
    );
  }

  // The world's own preset, for healing an org member that has no sphere doc to
  // carry one. Read once here rather than inside the heal loop, which would make
  // it a round-trip per missing row.
  const worldPreset = await loadWorldPreset(db);

  // Sphere memberships exist for macro-tier entities, every one of which
  // alignment now seeds. Loaded once rather than per row.
  const sphereDocs = await sphereMembershipsCollection<PersistedSphereMembership>(db)
    .find({})
    .toArray();
  const sphereByEntity = new Map(sphereDocs.map((d) => [d.entityId, d]));

  // Plays queued since the last turn. Grouped by target so one nation's whole
  // turn — memberships, every play against it, and every answer — lands in a
  // single pull vector.
  const playsCol = await getAlignmentPlaysCollection(db);
  const pendingPlays = await playsCol.find({ resolvedTurn: null }).toArray();
  const playsByTarget = new Map<string, AlignmentPlay[]>();
  for (const p of pendingPlays) {
    const list = playsByTarget.get(p.targetEntityId) ?? [];
    list.push(p);
    playsByTarget.set(p.targetEntityId, list);
  }
  // Active sanctions, grouped by who is being squeezed. Loaded once: the loop
  // below runs per nation and would otherwise re-query for each.
  const sanctionsByTarget = new Map<string, Set<string>>();
  const sanctionsRows = await (
    await getOrganizationLegislationCollection(db)
  )
    .find({ type: "sanctions", status: "active" })
    .toArray();
  for (const row of sanctionsRows) {
    const target = row.sanctionsTargetCountryId;
    if (!target) continue;
    const set = sanctionsByTarget.get(target) ?? new Set<string>();
    set.add(row.organizationId);
    sanctionsByTarget.set(target, set);
  }

  // Influence is priced against the target's live economy, so load every target
  // once rather than per play. USD *millions* — scaled to absolute USD at use.
  const targetGdpMillions = await loadGdpUsdMillionsByEntity(db, [...playsByTarget.keys()]);
  const channelFor = (organizationId: string) =>
    topology.channels.find((c) => c.organizationId === organizationId);

  // Declared here rather than with the counters below because `resolvePlay`
  // closes over it and is defined above them.
  let playsRefunded = 0;

  /**
   * Stamp a play as consumed. Resolved rows are kept for the audit trail.
   *
   * A play that bought nothing is refunded. The fund is debited when the play is
   * committed, a turn before it resolves, and `commitInfluencePlay` already
   * refuses a locked target up front — so a zero here means the board changed
   * inside that window (the target locked, or it has no alignment row at all),
   * not that the sponsor gambled and lost. Keeping the money would charge a bloc
   * full price for a push the engine declined to apply, with nothing in the UI
   * to explain where it went.
   *
   * Only an exact zero refunds. A play that was scaled down by the per-nation
   * cap did move the nation and is not a refund case.
   *
   * AID ROWS ARE NEVER REFUNDED. An aid package's money has already left for the
   * recipient's treasury; the row here only records the political half of that
   * bargain, and no org fund was debited to create it. Crediting the fund for a
   * zero-resolve aid row would mint the amount outright — the recipient keeps
   * the aid and the bloc gets the same sum back.
   */
  const refundable = (playDoc: AlignmentPlay) => playDoc.source !== "aid";

  const resolvePlay = async (
    playDoc: AlignmentPlay,
    appliedPoints: number,
    effectivePoints = 0,
    transactionDb: Db = db
  ) =>
    withSessionDb(transactionDb, async (tx) => {
      const refunded = appliedPoints === 0 && refundable(playDoc) && playDoc.amountLocal > 0;
      const effectivePoleId = channelFor(playDoc.organizationId)?.poleId;
      const resolved = await (
        await getAlignmentPlaysCollection(tx)
      ).updateOne(
        { _id: playDoc._id, resolvedTurn: null },
        {
          $set: {
            resolvedTurn: currentTurn,
            appliedPoints,
            effectivePoints,
            refunded,
            ...(effectivePoleId ? { effectivePoleId } : {}),
          },
        }
      );
      if (resolved.matchedCount !== 1) return { applied: false, refunded: false };
      if (refunded) {
        await creditOrganizationFund(tx, playDoc.organizationId, playDoc.amountLocal, {
          context: cashContext,
        });
      }
      return { applied: true, refunded };
    });

  // Close finished crises first, then read which targets are still in one: a
  // nation with an open crisis moves under a raised ceiling this turn.
  const closed = await closeDueCrises(db, { currentTurn });
  const crisisTargets = await openCrisisTargets(db);

  let countriesDrifted = 0;
  let erasCrossed = 0;
  let spheresSynced = 0;
  let rowsHealed = 0;
  let playsResolved = 0;
  let defections = 0;
  let defectionWarnings = 0;
  let joinRequests = 0;
  let crisesOpened = 0;
  const now = new Date();

  // Post-drift shares per entity, so defection is judged on THIS turn's numbers
  // rather than last turn's — a nation that recovered this very turn must not
  // then be shown the door on stale figures.
  const joinReadyByEntity = new Map<string, Partial<Record<AlignmentPoleId, number>>>();
  const sharedAfterDrift = new Map<
    string,
    { shares: Partial<Record<AlignmentPoleId, number>>; nonAligned: number }
  >();

  // Self-heal. Seeding only runs at world creation, so anything that acquires
  // alignment-relevant standing afterwards needs a row written for it here.
  //
  // Two populations, for two different reasons:
  //
  // - **Sphere members.** Decolonisation brings new entities into existence
  //   mid-game — Ghana in 1957, Algeria in 1962, Angola and Mozambique in 1975.
  //   Each gets a sphere membership when it emerges, and without a row its
  //   alignment would be frozen for good.
  // - **Organization members.** Membership is entity-wide, so a bloc can seat a
  //   Background Nation that has no sphere doc and never met the seeder's tier
  //   test — NATO seats Canada, the Benelux, Norway, Denmark, Portugal and
  //   Iceland; the Warsaw Pact seats Albania. Those nine were absent from the
  //   Influence tab's own member roster, and no row meant nothing could ever
  //   measure them against the leave gate: a bloc could not lose a member it
  //   had no standing for.
  //
  // A sphere doc carries the preset that its shares should be authored against;
  // an org member has no such doc, so the world's own preset stands in.
  const haveRows = new Set(docs.map((d) => d.entityId));
  const healCandidates: { key: AlignmentCountryKey; preset: string }[] = [
    ...sphereDocs.map((d) => ({ key: d.entityId as AlignmentCountryKey, preset: d.presetId })),
    ...[...orgsByCountry.keys()].map((countryId) => ({
      key: countryId as AlignmentCountryKey,
      preset: worldPreset,
    })),
  ];
  const healedDocs: Array<{
    _id: ObjectId;
    entityId: AlignmentCountryKey;
    eraKey: ReturnType<typeof resolveOpeningShares>["eraKey"];
    shares: ReturnType<typeof resolveOpeningShares>["shares"]["shares"];
    nonAligned: number;
    previous: null;
    turn: number;
    updatedAt: Date;
  }> = [];
  for (const candidate of healCandidates) {
    const key = candidate.key;
    if (haveRows.has(key) || !(key in ROSTER_BY_KEY)) continue;
    // A dissolved country whose membership rows have not been cleaned up yet
    // would otherwise be healed a BRAND NEW alignment row here, undoing the
    // filter above on the very same turn.
    if (dissolved.has(key)) continue;

    // Stamp the era the opening shares are actually expressed in — the preset's,
    // which is NOT the live era once a 1953 world has run past 1991. The loop
    // below then crosses the row into the current era on this same turn.
    const { shares, eraKey } = resolveOpeningShares({ key, preset: candidate.preset });
    const healed = {
      _id: new ObjectId(),
      entityId: key,
      eraKey,
      shares: shares.shares,
      nonAligned: shares.nonAligned,
      previous: null,
      turn: currentTurn - 1,
      updatedAt: now,
    };
    healedDocs.push(healed);
    docs.push(healed);
    haveRows.add(key);
    rowsHealed++;
  }
  if (healedDocs.length > 0) {
    await col.insertMany(healedDocs, { ordered: false });
  }

  const alignmentOps: AnyBulkWriteOperation<(typeof docs)[number]>[] = [];
  const sphereOps: AnyBulkWriteOperation<PersistedSphereMembership>[] = [];
  const drift = async (doc: (typeof docs)[number], transactionDb?: Db) => {
    let countriesDrifted = 0,
      erasCrossed = 0,
      playsResolved = 0,
      playsRefunded = 0,
      spheresSynced = 0;
    if ((doc.turn ?? -1) >= currentTurn)
      return {
        countriesDrifted,
        erasCrossed,
        playsResolved,
        playsRefunded,
        spheresSynced,
        drifted: { shares: doc.shares, nonAligned: doc.nonAligned },
        nextJoinReady: doc.joinReadySince ?? {},
      };

    const before = { shares: doc.shares, nonAligned: doc.nonAligned };
    const crossing = applyEraCrossing({
      shares: before,
      storedEraKey: doc.eraKey,
      year,
      poles,
    });
    if (crossing.crossed) erasCrossed++;

    // Belonging to a bloc's channel org pulls a nation toward that bloc. A
    // de-aligning channel is deliberately NOT special-cased here, unlike in
    // pullForPlay: joining the Non-Aligned Movement is a nation's own posture,
    // so it builds the NAM share directly. A NAM *play* is pressure applied to
    // someone else, which prises them off whichever bloc holds them instead.
    const orgIds = orgsByCountry.get(doc.entityId as CountryId);
    const pull: Partial<Record<AlignmentPoleId, number>> = {};
    if (orgIds) {
      for (const channel of topology.channels) {
        if (!orgIds.has(channel.organizationId)) continue;
        // Read against the POST-crossing shares, which is what computeDrift is
        // handed - a nation whose era just changed is measured in the pole it
        // now has.
        pull[channel.poleId] =
          (pull[channel.poleId] ?? 0) +
          membershipPullForTurn({
            weight: channel.weight,
            currentShare: crossing.shares.shares[channel.poleId] ?? 0,
          });
      }
    }

    // Sanctioning a nation erodes the sanctioning bloc's OWN standing there.
    // Expressed as negative pull rather than a push toward some rival, because
    // where the resentment goes is not ours to decide - computeDrift lets the
    // uncommitted remainder absorb it, and a rival only gains by acting.
    const sanctioningOrgs = sanctionsByTarget.get(doc.entityId);
    if (sanctioningOrgs) {
      for (const channel of topology.channels) {
        if (!sanctioningOrgs.has(channel.organizationId)) continue;
        pull[channel.poleId] =
          (pull[channel.poleId] ?? 0) - SANCTIONS_ALIGNMENT_EROSION * channel.weight;
      }
    }

    // A background country's government leans it (#5702). The pull is small,
    // on the scale of a membership's, and joins the same capped vector.
    const stancePull = stancePulls.get(doc.entityId);
    if (stancePull) {
      for (const [poleId, value] of Object.entries(stancePull) as [AlignmentPoleId, number][]) {
        pull[poleId] = (pull[poleId] ?? 0) + value;
      }
    }

    // Plays and their answers join the same vector as the membership pull, so
    // computeDrift's cap, non-aligned resistance and locked gate bound the
    // nation's whole turn rather than drift alone.
    const inCrisis = crisisTargets.has(doc.entityId);
    const targetPlays = playsByTarget.get(doc.entityId) ?? [];
    const targetGdpUsd = (targetGdpMillions.get(doc.entityId) ?? 0) * GDP_MILLIONS_TO_USD;
    const settled: Array<{ doc: AlignmentPlay; points: number }> = [];
    const background = { ...pull };
    const contributions: PlayContribution[] = [];
    for (const playDoc of targetPlays) {
      const channel = channelFor(playDoc.organizationId);
      if (!channel) {
        // The org lost its channel between commit and resolution (an era
        // crossing). Resolve at zero rather than leaving it pending forever.
        settled.push({ doc: playDoc, points: 0 });
        continue;
      }
      const playPull = pullForPlay({
        channel,
        amountUsd: playDoc.amountUsd,
        targetGdpUsd,
        shares: crossing.shares,
        poles,
      });
      // An overextended bloc pushes less hard everywhere. Applied to the pull
      // AND to the recorded points, so the audit trail shows what the play
      // actually bought rather than what it would have bought from a settled
      // alliance.
      const effectiveness = blocPlayEffectiveness(
        stressByOrg.get(playDoc.organizationId)?.stress ?? 0
      );
      for (const [poleId, value] of Object.entries(playPull) as [AlignmentPoleId, number][]) {
        pull[poleId] = (pull[poleId] ?? 0) + value * effectiveness;
      }

      const points =
        pointsForSpend(playDoc.amountUsd, targetGdpUsd) * channel.weight * effectiveness;
      settled.push({ doc: playDoc, points });
      contributions.push({ id: String(playDoc._id), poleId: channel.poleId, points });
    }

    // A flashpoint lifts the brake on its target - it grants nothing by itself,
    // so a crisis nobody acts on changes nothing.
    const drifted = computeDrift({
      shares: crossing.shares,
      poles,
      pull,
      cap: inCrisis ? CRISIS_TURN_CAP : undefined,
    });
    countriesDrifted++;

    // A nation can lock between a play being committed and resolved. The
    // command refuses a locked target up front, but drift no-ops this one, so
    // the play bought nothing and must not be stamped as though it had.
    const moved = leadFor(crossing.shares) < ALIGNMENT_GATES.locked;
    const effective = effectivePlayPoints({
      before: crossing.shares,
      after: drifted,
      background,
      plays: contributions,
    });

    for (const { doc: playDoc, points } of settled) {
      // The points this play contributed BEFORE the per-nation cap scaled the
      // combined vector - what it bought, not what survived the crowd.
      const resolution = await resolvePlay(
        playDoc,
        moved ? Math.round(points * 100) / 100 : 0,
        effective.get(String(playDoc._id)) ?? 0,
        transactionDb
      );
      if (resolution.refunded) playsRefunded++;
      if (resolution.applied) playsResolved++;
    }

    // Per-pole accession clock, computed before the write below consumes it.
    const priorJoinReady = doc.joinReadySince ?? {};
    const nextJoinReady: Partial<Record<AlignmentPoleId, number>> = {};
    for (const pole of poles) {
      if ((drifted.shares[pole] ?? 0) >= JOIN_SHARE) {
        nextJoinReady[pole] = priorJoinReady[pole] ?? currentTurn;
      }
    }

    const alignmentUpdate = {
      $set: {
        eraKey: crossing.eraKey,
        shares: drifted.shares,
        nonAligned: drifted.nonAligned,
        // A crossing changes the vocabulary the shares are expressed in, so a
        // trend measured across it would compare two different things. Clear
        // it and let the next turn establish a new baseline.
        previous: crossing.crossed ? null : before,
        // Per-pole accession clock. Set the first turn a share reaches the
        // join threshold and cleared the moment it slips, so an accession
        // needs a sustained run rather than one lucky turn.
        joinReadySince: nextJoinReady,
        turn: currentTurn,
        updatedAt: now,
      },
    };
    if (transactionDb) {
      await (
        await getCountryAlignmentsCollection(transactionDb)
      ).updateOne({ entityId: doc.entityId }, alignmentUpdate);
    } else {
      alignmentOps.push({
        updateOne: {
          filter: {
            entityId: doc.entityId,
            turn: doc.turn === undefined ? { $exists: false } : doc.turn,
          },
          update: alignmentUpdate,
        },
      });
    }

    // The seam: alignment is the cause, the sphere is the effect. A nation whose
    // shares crossed the join gate migrates to that patron here.
    const sphere = sphereByEntity.get(doc.entityId);
    if (sphere) {
      const next = applyAlignmentToMembership({
        membership: {
          entityId: sphere.entityId,
          presetId: sphere.presetId,
          primarySphereId: sphere.primarySphereId,
          relationships: sphere.relationships,
        },
        shares: drifted,
        year,
        poles,
        poleDefinitions: topology.poleDefinitions,
      });
      if (transactionDb) {
        await saveSphereMembership(transactionDb, next, currentTurn);
      } else {
        assertValidSphereMembership(next);
        sphereOps.push({
          updateOne: {
            filter: { _id: next.entityId, presetId: sphere.presetId },
            update: { $set: { ...next, lastSponsorTickTurn: currentTurn, updatedAt: now } },
          },
        });
      }
      spheresSynced++;
    }

    return {
      countriesDrifted,
      erasCrossed,
      playsResolved,
      playsRefunded,
      spheresSynced,
      drifted,
      nextJoinReady,
    };
  };
  const outcomes = new Map<string, Awaited<ReturnType<typeof drift>>>();
  const pending = docs.filter((doc) => playsByTarget.has(doc.entityId));
  for (const doc of docs) {
    if (!playsByTarget.has(doc.entityId)) outcomes.set(doc.entityId, await drift(doc));
  }
  if (alignmentOps.length > 0) {
    await withSessionDb(db, async (tx) => {
      const alignments = await getCountryAlignmentsCollection(tx);
      const aligned = await alignments.bulkWrite(alignmentOps, { ordered: false });
      if (aligned.matchedCount !== alignmentOps.length)
        throw new Error("Alignment changed while settling drift");
      if (sphereOps.length > 0) {
        const synced = await sphereMembershipsCollection<PersistedSphereMembership>(tx).bulkWrite(
          sphereOps,
          { ordered: false }
        );
        if (synced.matchedCount !== sphereOps.length)
          throw new Error("Sphere membership changed while settling drift");
      }
    });
  }
  const refundQueue = new KeyedQueue();
  await runInLanes(pending, boundSession(db) ? 1 : 12, async (snapshot) => {
    const refundKeys = (playsByTarget.get(snapshot.entityId) ?? [])
      .filter(refundable)
      .map((play) => play.organizationId);
    const outcome = await refundQueue.run(refundKeys, () =>
      withSessionDb(db, async (tx) => {
        const doc = await (
          await getCountryAlignmentsCollection(tx)
        ).findOne({ entityId: snapshot.entityId });
        return doc ? drift(doc, tx) : undefined;
      })
    );
    if (outcome) outcomes.set(snapshot.entityId, outcome);
  });
  for (const snapshot of docs) {
    const outcome = outcomes.get(snapshot.entityId);
    if (!outcome) continue;
    countriesDrifted += outcome.countriesDrifted;
    erasCrossed += outcome.erasCrossed;
    playsResolved += outcome.playsResolved;
    playsRefunded += outcome.playsRefunded;
    spheresSynced += outcome.spheresSynced;
    sharedAfterDrift.set(snapshot.entityId, outcome.drifted);
    joinReadyByEntity.set(snapshot.entityId, outcome.nextJoinReady);
    playsByTarget.delete(snapshot.entityId);
  }

  // Open new flashpoints on this turn's settled state, so a crisis reflects
  // where the world actually is rather than where it was.
  // Read once and share: both the crisis desk and the defection sweep below need
  // the live memberships, and re-reading would be a second trip for the same rows.
  const membershipsCol = await getOrganizationMembershipsCollection(db);
  const access = await getAllCountryAccess(db);
  const liveMemberships = await membershipsCol.find({}).toArray();

  const openedResult = await openDueCrises(db, {
    currentTurn,
    year,
    rows: [...sharedAfterDrift].map(([entityId, shares]) => ({ entityId, shares })),
    memberships: liveMemberships,
    poles,
  });
  crisesOpened = openedResult.crisesOpened;

  // Defection. Judged after every row has drifted, so a member is measured on
  // the turn it actually just had. Only orgs WITH a channel can lose a member
  // this way — nobody defects from the UN on alignment grounds.

  const clearWantsOutIds: ObjectId[] = [];
  const setWantsOutIds: ObjectId[] = [];
  for (const membership of liveMemberships) {
    const shares = sharedAfterDrift.get(membership.countryId);
    if (!shares) continue;

    // Founding status is NOT tenure. This used to skip founders outright, on the
    // reasoning that a founder's seeded alignment can legitimately sit below its
    // own bloc's bar — Nigeria founds the Commonwealth while still a colony, with
    // a colony's damped metropole alignment. But that case is already covered two
    // guards below: the Commonwealth carries no channel in either era, so
    // `standingFor` returns null and alignment has no opinion about it at all.
    //
    // The only orgs alignment does govern are the bloc alliances, and there the
    // skip meant a seed founder could never be shown the door however far it
    // drifted — no clock was even stamped on it. Greece rode that all the way into
    // holding NATO and Warsaw Pact rows at once (ticket #1285).

    const standing = standingFor({
      shares,
      year,
      organizationId: membership.organizationId,
      channels: topology.channels,
    });
    if (!standing) continue; // no channel — alignment has no opinion
    // The Commonwealth and the EU carry influence but are not left because a
    // nation stopped being Western: their membership answers to history and to
    // their own accession rules.
    if (!standing.governsMembership) continue;

    // Defection is an act of foreign policy by a state that exists. A dissolved
    // country's leftover membership rows are the merge's to clean up, not the
    // drift engine's to walk out of the building.
    if (dissolved.has(membership.countryId)) continue;

    if (!standing.wantsOut) {
      // Recovered, or sitting in the 41-59 deadband: clear the run so leaving
      // must be sustained, not cumulative.
      if (membership.wantsOutSinceTurn != null) {
        clearWantsOutIds.push(membership._id);
      }
      continue;
    }

    const since = membership.wantsOutSinceTurn ?? currentTurn;
    if (membership.wantsOutSinceTurn == null) {
      setWantsOutIds.push(membership._id);
    }
    if (currentTurn - since < SUSTAIN_TURNS) continue;

    // A player is steering this country: warn, never act. Matches how
    // nppAutonomy treats playerControlled — the engine does not pull a player's
    // nation out of its alliance without them.
    if (access[membership.countryId as CountryId]?.enabledForPlayers) {
      defectionWarnings++;
      continue;
    }

    // Leave through the same path a withdrawal bill uses, so the tombstone is
    // written and the founding-member self-heal cannot re-add the defector.
    const def = await loadOrganizationDef(db, membership.organizationId);
    await removeOrganizationMembership(
      db,
      membership.countryId as CountryId,
      membership.organizationId,
      def?.name ?? membership.organizationId,
      currentTurn,
      now
    );
    defections++;
  }
  if (clearWantsOutIds.length > 0) {
    await membershipsCol.updateMany(
      { _id: { $in: clearWantsOutIds } },
      { $set: { wantsOutSinceTurn: null } }
    );
  }
  if (setWantsOutIds.length > 0) {
    await membershipsCol.updateMany(
      { _id: { $in: setWantsOutIds } },
      { $set: { wantsOutSinceTurn: currentTurn } }
    );
  }

  // Accession. A non-player nation that has held the join share in a bloc's pole
  // for a sustained run asks to be let in. It only ASKS: the org's unanimous
  // member vote still decides, which is the part players actually play.
  const proposalsCol = await getOrganizationProposalsCollection(db);
  const accessionOrgs = topology.channels.filter((channel) => channel.alignmentAccession);
  const recentProposals =
    joinReadyByEntity.size && accessionOrgs.length
      ? await proposalsCol
          .find(
            {
              organizationId: { $in: accessionOrgs.map((channel) => channel.organizationId) },
              $or: [
                { status: "pending" },
                { resolvedOnTurn: { $gt: currentTurn - SUSTAIN_TURNS } },
              ],
            },
            { projection: { organizationId: 1, proposingCountryId: 1 } }
          )
          .toArray()
      : [];
  const blockedProposals = new Set(
    recentProposals.map((proposal) => `${proposal.organizationId}:${proposal.proposingCountryId}`)
  );
  const newProposals: Array<Record<string, unknown>> = [];
  for (const [entityId, ready] of joinReadyByEntity) {
    const countryId = entityId as CountryId;
    // Players choose their own alliances; this is the NPP's autonomy only.
    if (access[countryId]?.enabledForPlayers) continue;

    for (const channel of accessionOrgs) {
      const readySince = ready[channel.poleId];
      if (readySince == null || currentTurn - readySince < SUSTAIN_TURNS) continue;
      if (orgsByCountry.get(countryId)?.has(channel.organizationId)) continue;

      const proposalKey = `${channel.organizationId}:${countryId}`;
      if (blockedProposals.has(proposalKey)) continue;
      const def = await loadOrganizationDef(db, channel.organizationId);
      if (!def || !(await isOrganizationFoundedLive(db, def))) continue;

      newProposals.push({
        _id: new ObjectId(),
        organizationId: channel.organizationId,
        proposingCountryId: countryId,
        status: "pending",
        votes: [],
        proposedAt: now,
        proposedOnTurn: currentTurn,
        closesOnTurn: currentTurn + ORG_PROPOSAL_VOTING_TURNS,
        // An NPP government's own legislature is abstracted, and the sustained
        // run IS its decision — so the domestic gate is pre-satisfied and the
        // org's member vote is left as the only live gate.
        domesticApproved: true,
      });
      blockedProposals.add(proposalKey);
      joinRequests++;
    }
  }
  if (newProposals.length > 0) {
    await proposalsCol.insertMany(newProposals as never[], { ordered: false });
  }

  // Plays whose target has no alignment row at all would otherwise sit pending
  // forever and accumulate as a queue leak.
  for (const orphans of playsByTarget.values()) {
    for (const playDoc of orphans) {
      const resolution = await resolvePlay(playDoc, 0);
      if (resolution.refunded) playsRefunded++;
      if (resolution.applied) playsResolved++;
    }
  }

  return {
    countriesDrifted,
    erasCrossed,
    spheresSynced,
    rowsHealed,
    playsResolved,
    playsRefunded,
    blocStress: Object.fromEntries(
      [...stressByOrg.entries()].map(([orgId, b]) => [orgId, Math.round(b.stress * 1000) / 1000])
    ),
    defections,
    defectionWarnings,
    joinRequests,
    crisesOpened,
    crisesResolved: closed.crisesResolved,
  };
}
