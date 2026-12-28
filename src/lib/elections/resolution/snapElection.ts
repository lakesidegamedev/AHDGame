import { withSessionDb, afterCommit, unboundDb } from "@/lib/db/sessionDb";
/**
 * Shared snap-election trigger used by the player-facing PM route and the
 * turn-phase auto-snap watcher.
 *
 * A snap election:
 *   1. Cancels active/upcoming regular lower-chamber elections and live
 *      by-elections for that chamber.
 *   2. Fails in-progress bills in the lower chamber. Upper-chamber bills, JP
 *      cabinet review, and enrolled bills are preserved (chambers not
 *      dissolved).
 *   3. Spawns fresh `snap_${lowerChamberKey}` elections per region (48h window).
 *   4. Vacates every member of the dissolved lower chamber.
 *   5. Increments `snapElectionsUsed` and stamps `lastSnapElectionTurn`.
 *   6. Vacates the PM and unforms the government (96-turn vacancy clock).
 *   7. Updates government cycle/seat counters.
 *
 * Gates are enforced unless `bypassLimits: true` (automatic dissolutions and admin tools
 * bypass; PM-triggered snaps do not). PM snaps also fail if an active
 * `noConfidenceVotes` doc exists, and UK PM snaps wait for an active
 * post-Commons confidence motion.
 */

import { captureOfficeTransition } from "@/lib/analytics/officeTransitionAnalytics";
import { flushServerPosthog } from "@/lib/analytics/serverPosthog";
import { withCampaignRules } from "@/lib/campaignTargeting/rules";
import { getElectionMethod } from "@/lib/elections/electionMethod";

import type { Db } from "mongodb";
import {
  COUNTRY_CONFIGS,
  getCountryConfig,
  supportsSnapElections,
  type CountryId,
} from "@/lib/constants/countries";
import { getJpShugiinSeats } from "@/lib/constants/states";
import {
  getGovernmentFormationsCollection,
  getNoConfidenceVotesCollection,
  getPMAppointmentVotesCollection,
} from "@/lib/db/collections/governmentFormation";
import { getSeatIdFromElection } from "@/lib/seats/seatId";
import {
  resetParliamentaryGovernmentAfterElection,
  unformGovernmentAndVacatePM,
  failInProgressBills,
} from "@/lib/turn/parliamentaryGovernment";
import { DEFAULT_DURATIONS } from "@/lib/elections/scheduling";
import { sendCountryGameEvent, DISCORD_COLORS } from "@/lib/discordWebhooks";
import { createSystemNewsPost } from "@/lib/news";
import { cycleAnchorContextFromGameState } from "@/lib/elections/cycleAnchorContext";
import { byElectionTypesFor } from "@/lib/utils/electionLabels";
import type { Election, ElectionStatus } from "@/lib/db/types/election";
import { officialsCountryScope } from "@/lib/db/electedOfficialScope";
import { snapElectionResolutionYear, shouldStartVacancySnap } from "@/lib/turn/rules/snapElection";
import {
  DEFAULT_PARLIAMENTARY_TERM_TURNS,
  evaluatePostElectionFormationGuardrail,
  evaluateSnapLegitimacy,
  type ElectionSnapLegitimacy,
} from "@/lib/elections/rules/snapLegitimacy";
import { getLargestParty } from "@/lib/turn/parliamentary/rules/seats";
import { japanShugiinRulesForRegion } from "@/lib/countries/jp/rules/shugiinElectoralLaw";
import { getCharactersCollection } from "@/lib/db/collections/characters";
import { getElectedOfficialsCollection } from "@/lib/db/collections/electedOfficials";
import { getNppsCollection } from "@/lib/db/collections/npps";
import { getElectionsCollection } from "@/lib/db/collections/elections";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { governmentApprovalsCollection } from "@/lib/db/repositories/governmentApprovals";
import { statesCollection } from "@/lib/db/repositories/states";
import { electionCandidatesCollection } from "@/lib/db/repositories/electionCandidates";
import type { Document } from "mongodb";
import { countryGameStatesCollection } from "@/lib/db/repositories/countryGameStates";
import { seatsCollection } from "@/lib/db/repositories/seats";
import { BASE_APPROVAL } from "@/lib/utils/governmentApproval";

export const SNAP_ELECTION_LIMIT = 2;
export const SNAP_ELECTION_COOLDOWN_TURNS = 336;

/**
 * Why a snap was called.
 *
 * `regime-change` is the only reason not initiated from inside the country: a
 * peace settlement imposed it from outside. It clears the parliamentary-only
 * gate, spends none of the head of government's snap allowance, and leaves the
 * LARP calendar on its canonical dates.
 */
export type SnapReason = "pm-trigger" | "auto-snap" | "admin" | "regime-change" | "succession-law";

export interface TriggerSnapOptions {
  reason: SnapReason;
  /** Skip limit + cooldown checks. Used for auto-snap and admin tools. */
  bypassLimits?: boolean;
  /** Human-friendly name for Discord embed. Defaults to country config label. */
  actorName?: string;
  /** Post-conversion terms stamped on every race this snap opens. */
  conversionTerms?: Election["conversionTerms"];
}

export interface TriggerSnapResult {
  electionsSpawned: number;
  snapElectionsUsed: number;
  snapElectionsRemaining: number;
  snapElectionType: string;
  currentTurn: number;
  snapLegitimacy?: ElectionSnapLegitimacy;
}

export interface SnapElectionPreview {
  allowed: boolean;
  blockedReason: string | null;
  snapElectionsUsed: number;
  snapElectionsRemaining: number;
  cooldownTurnsRemaining: number;
  snapLegitimacy: ElectionSnapLegitimacy;
}

function resolveLastElectionResolvedTurn(elections: readonly Election[]): number | null {
  let latest: number | null = null;
  for (const election of elections) {
    const turn = election.endTurn;
    if (typeof turn === "number" && Number.isFinite(turn)) {
      if (latest == null || turn > latest) latest = turn;
    }
  }
  return latest;
}

function collectCallingPartyIds(gov: {
  governingPartyId?: string | null;
  coalitionPartyIds?: string[] | null;
}): string[] {
  const ids = new Set<string>();
  if (gov.governingPartyId) ids.add(String(gov.governingPartyId));
  if (Array.isArray(gov.coalitionPartyIds)) {
    for (const partyId of gov.coalitionPartyIds) {
      if (partyId) ids.add(String(partyId));
    }
  }
  return [...ids];
}

function resolveTermLengthTurns(config: ReturnType<typeof getCountryConfig>): number {
  const years = config.lowerElectionSystem?.termYears;
  if (typeof years === "number" && Number.isFinite(years) && years > 0) {
    return Math.round(years * 52);
  }
  return DEFAULT_PARLIAMENTARY_TERM_TURNS;
}

/**
 * Preview whether a PM-triggered snap election is currently permitted and the
 * expected legitimacy/opportunism campaign modifier before confirming dissolution.
 */
export async function previewSnapElection(
  db: Db,
  countryId: CountryId
): Promise<SnapElectionPreview> {
  if (!COUNTRY_CONFIGS[countryId]) {
    throw new SnapElectionError(`Invalid country: ${countryId}`);
  }
  const config = getCountryConfig(countryId);
  if (!supportsSnapElections(config)) {
    throw new SnapElectionError(`Snap elections are not allowed in ${countryId}`);
  }
  const lowerChamberKey = config.legislature.lowerChamber.key;
  const snapElectionType = `snap_${lowerChamberKey}`;

  const [gov, gameState, approvalDoc, lastElections, activeVonc, activeConfidenceMotion, liveSnap] =
    await Promise.all([
      getGovernmentFormationsCollection(db).findOne({ _id: countryId }),
      gameStateCollection(db).findOne({ _id: "current" }),
      governmentApprovalsCollection(db).findOne({ _id: countryId }),
      (await getElectionsCollection(db))
        .find(
          {
            countryId,
            electionType: { $in: [lowerChamberKey, snapElectionType] },
            status: { $in: ["completed", "resolved"] },
          },
          { projection: { state: 1, endTurn: 1, cycle: 1 } }
        )
        .sort({ updatedAt: -1 })
        .toArray(),
      getNoConfidenceVotesCollection(db).findOne({ countryId, status: "active" }),
      countryId === COUNTRY_CONFIGS.UK.id
        ? getPMAppointmentVotesCollection(db).findOne({
            countryId,
            status: "active",
            isConfidenceMotion: true,
          })
        : Promise.resolve(null),
      (await getElectionsCollection(db)).findOne(
        { countryId, electionType: snapElectionType, status: { $in: ["active", "upcoming"] } },
        { projection: { _id: 1 } }
      ),
    ]);

  const currentTurn = gameState?.currentTurn ?? 0;
  const snapUsed = gov?.snapElectionsUsed ?? 0;
  const snapRemaining = Math.max(0, SNAP_ELECTION_LIMIT - snapUsed);
  const lastSnap = gov?.lastSnapElectionTurn ?? 0;
  const cooldownTurnsRemaining =
    lastSnap > 0 ? Math.max(0, SNAP_ELECTION_COOLDOWN_TURNS - (currentTurn - lastSnap)) : 0;

  const lastElectionResolvedTurn = resolveLastElectionResolvedTurn(lastElections);
  const largestPartyId = gov?.seatsByParty ? getLargestParty(gov.seatsByParty) : null;
  const guardrail = evaluatePostElectionFormationGuardrail({
    reason: "pm-trigger",
    governmentStatus: gov?.status ?? "pending",
    hasActiveConfidenceMotion: Boolean(activeConfidenceMotion),
    hasActiveAppointmentVote: Boolean(gov?.activeVoteId),
    currentTurn,
    lastElectionResolvedTurn,
    governmentFormedTurn: gov?.formedTurn ?? null,
    governingPartyId: gov?.governingPartyId ?? null,
    largestPartyId,
    lostMajority: Boolean(gov?.lostMajority),
    totalSeatsSupporting: gov?.totalSeatsSupporting ?? 0,
    majorityThreshold: gov?.majorityThreshold ?? 0,
    pmVacancyDeadlineTurn: gov?.pmVacancyDeadlineTurn ?? null,
  });

  let blockedReason: string | null = null;
  if (!gov) {
    blockedReason = `No government formation record for ${countryId}`;
  } else if (guardrail.blocked) {
    blockedReason = guardrail.reason;
  } else if (snapUsed >= SNAP_ELECTION_LIMIT) {
    blockedReason = `Snap election limit reached (${SNAP_ELECTION_LIMIT} per appointment)`;
  } else if (cooldownTurnsRemaining > 0) {
    blockedReason = `Snap election cooldown active (${cooldownTurnsRemaining} turns remaining)`;
  } else if (activeVonc) {
    blockedReason = "Cannot trigger snap election while a vote of no confidence is active";
  } else if (liveSnap) {
    blockedReason = "A snap election is already in progress for this chamber";
  }

  const totalSeats = gov?.totalSeats && gov.totalSeats > 0 ? gov.totalSeats : 1;
  const seatShare = (gov?.totalSeatsSupporting ?? 0) / totalSeats;
  const majorityShare = gov?.majorityThreshold ? gov.majorityThreshold / totalSeats : 0.5;
  const turnsSinceLastElection =
    lastElectionResolvedTurn != null ? Math.max(0, currentTurn - lastElectionResolvedTurn) : null;
  const assessment = evaluateSnapLegitimacy({
    reason: "pm-trigger",
    turnsSinceLastElection,
    termLengthTurns: resolveTermLengthTurns(config),
    lostMajorityOrConfidence: Boolean(gov?.lostMajority),
    governmentApproval: approvalDoc?.approvalRating ?? BASE_APPROVAL,
    seatShare,
    majorityShare,
    coalitionPact: gov?.coalitionPact ?? null,
    worstPactPenaltyInTerm: gov?.worstPactPenaltyInTerm,
  });

  return {
    allowed: blockedReason === null,
    blockedReason,
    snapElectionsUsed: snapUsed,
    snapElectionsRemaining: snapRemaining,
    cooldownTurnsRemaining,
    snapLegitimacy: {
      ...assessment,
      callingPartyIds: gov ? collectCallingPartyIds(gov) : [],
    },
  };
}

export class SnapElectionError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SnapElectionError";
  }
}

/**
 * Remove every member of a lower chamber when it is dissolved. The shared
 * country scope includes only the countries with known legacy untagged rows.
 */
export async function vacateDissolvedLowerChamber(
  db: Db,
  countryId: CountryId,
  lowerChamberKey: string,
  now: Date,
  currentTurn = 0
): Promise<void> {
  const departing = await (
    await getCharactersCollection(db)
  )
    .find(
      { countryId, "currentOffice.type": lowerChamberKey },
      { projection: { _id: 1, party: 1 } }
    )
    .toArray()
    .catch(() => []);
  await (
    await getElectedOfficialsCollection(db)
  ).deleteMany({
    officeType: lowerChamberKey,
    ...officialsCountryScope(countryId),
  });

  await Promise.all([
    (await getCharactersCollection(db)).updateMany(
      {
        countryId,
        "currentOffice.type": lowerChamberKey,
      },
      { $set: { currentOffice: null, updatedAt: now } }
    ),
    (await getNppsCollection(db)).updateMany(
      {
        countryId,
        "currentOffice.type": lowerChamberKey,
      },
      { $set: { currentOffice: null, updatedAt: now } }
    ),
  ]);
  await Promise.all(
    departing.map((character) =>
      afterCommit(db, () =>
        captureOfficeTransition({
          db: unboundDb(db),
          officeType: lowerChamberKey,
          transitionType: "lost",
          partyId: character.party ?? undefined,
          selectionMethod: "removal",
          nationId: countryId,
          turn: currentTurn,
        })
      )
    )
  );
  await afterCommit(db, () => flushServerPosthog());
}

export async function triggerSnapElection(
  db: Db,
  countryId: CountryId,
  now: Date,
  opts: TriggerSnapOptions
): Promise<TriggerSnapResult> {
  return withSessionDb(db, (tx) => triggerSnapElectionInTransaction(tx, countryId, now, opts));
}

async function triggerSnapElectionInTransaction(
  db: Db,
  countryId: CountryId,
  now: Date,
  opts: TriggerSnapOptions
): Promise<TriggerSnapResult> {
  if (!COUNTRY_CONFIGS[countryId]) {
    throw new SnapElectionError(`Invalid country: ${countryId}`);
  }
  const config = getCountryConfig(countryId);
  // A regime change imposed by a peace settlement is not a strategic dissolution,
  // so the parliamentary-only rule does not apply to it. Scoped to the REASON and
  // deliberately NOT to `bypassLimits`: admin tools and the auto-snap watcher keep
  // obeying the shipped rule exactly as they do today.
  //
  // Note this reads the STATIC config, which still carries the pre-conversion
  // government type at the moment a settlement runs. That is why the override is
  // needed rather than something to fix: the check would otherwise refuse a country
  // that has already been converted, on the strength of what it used to be.
  const imposed = opts.reason === "regime-change";
  const statutory = opts.reason === "succession-law";
  if (!imposed && !supportsSnapElections(config)) {
    throw new SnapElectionError(`Snap elections are not allowed in ${countryId}`);
  }
  const lowerChamberKey = config.legislature.lowerChamber.key;
  const snapElectionType = `snap_${lowerChamberKey}`;

  const govCol = getGovernmentFormationsCollection(db);
  const gov = await govCol.findOne({ _id: countryId });
  if (!gov) {
    throw new SnapElectionError(`No government formation record for ${countryId}`);
  }

  const gameState = await gameStateCollection(db).findOne({ _id: "current" });
  const currentTurn = gameState?.currentTurn ?? 0;
  const ctx = cycleAnchorContextFromGameState(gameState);
  const snapUsed = gov.snapElectionsUsed ?? 0;

  // Confidence motions live in pmAppointmentVotes, not noConfidenceVotes.
  // Keep this before every dissolution write and independent of limit bypass:
  // the incumbent cannot preempt the new Commons' verdict on their government.
  if (countryId === COUNTRY_CONFIGS.UK.id && opts.reason === "pm-trigger") {
    const activeConfidenceMotion = await getPMAppointmentVotesCollection(db).findOne({
      countryId,
      status: "active",
      isConfidenceMotion: true,
    });
    if (activeConfidenceMotion) {
      throw new SnapElectionError(
        "Cannot call a snap election while the post-Commons election confidence vote is active. Wait for it to resolve."
      );
    }
  }

  if (!opts.bypassLimits) {
    if (snapUsed >= SNAP_ELECTION_LIMIT) {
      throw new SnapElectionError(
        `Snap election limit reached (${SNAP_ELECTION_LIMIT} per appointment)`
      );
    }
    const lastSnap = gov.lastSnapElectionTurn ?? 0;
    if (lastSnap > 0 && currentTurn - lastSnap < SNAP_ELECTION_COOLDOWN_TURNS) {
      const turnsRemaining = SNAP_ELECTION_COOLDOWN_TURNS - (currentTurn - lastSnap);
      throw new SnapElectionError(
        `Snap election cooldown active (${turnsRemaining} turns remaining)`
      );
    }
    // PM cannot preempt a pending VONC by calling snap. Admin bypasses.
    const activeVonc = await getNoConfidenceVotesCollection(db).findOne({
      countryId,
      status: "active",
    });
    if (activeVonc) {
      throw new SnapElectionError(
        "Cannot trigger snap election while a vote of no confidence is active"
      );
    }
  }

  // A dissolution without replacement races would strand the country with no
  // lower chamber. Validate the region set before cancelling elections,
  // failing bills, or vacating any offices.
  const regions = await statesCollection<{ _id: string }>(db)
    .find({ countryId }, { projection: { _id: 1 } })
    .toArray();
  if (regions.length === 0) {
    throw new SnapElectionError(`No election regions configured for ${countryId}`);
  }

  // An automatic retry must not dissolve the chamber or spawn races again.
  // Live races identify the same vacancy across turns and process restarts.
  const liveVacancySnap = await (
    await getElectionsCollection(db)
  ).findOne(
    { countryId, electionType: snapElectionType, status: { $in: ["active", "upcoming"] } },
    { projection: { _id: 1 } }
  );
  const unchanged = (): TriggerSnapResult => ({
    electionsSpawned: 0,
    snapElectionsUsed: snapUsed,
    snapElectionsRemaining: Math.max(0, SNAP_ELECTION_LIMIT - snapUsed),
    snapElectionType,
    currentTurn,
  });
  if (statutory && (!gov.pmSuccessionElectionRequired || liveVacancySnap)) return unchanged();

  if (liveVacancySnap && opts.reason !== "auto-snap")
    throw new SnapElectionError("A snap election is already in progress for this chamber");

  if (opts.reason === "auto-snap") {
    if (!shouldStartVacancySnap(!!liveVacancySnap, gov.lastSnapElectionTurn, currentTurn)) {
      return unchanged();
    }
    // Claim the existing stamp BEFORE any dissolution side effect. Two callers
    // that saw no live races cannot both create a batch. A failed pre-spawn
    // attempt can retry on a later turn without a permanent lock.
    const claimed = await govCol.findOneAndUpdate(
      {
        _id: countryId,
        status: gov.status,
        pmCharacterId: gov.pmCharacterId ?? null,
        pmNppId: gov.pmNppId ?? null,
        lastSnapElectionTurn: gov.lastSnapElectionTurn ?? null,
      },
      { $set: { lastSnapElectionTurn: currentTurn, updatedAt: now } },
      { returnDocument: "before", projection: { _id: 1 } }
    );
    if (!claimed) return unchanged();
  }

  // 1. Cancel active/upcoming regular lower-chamber elections for this country.
  //    Capture the affected election ids first so we can withdraw the candidate
  //    rows attached to them — leaving them `active` orphans the rows and
  //    blocks the same characters from being slated/entered into the snap race
  //    (see slate invitations / findBlockingActiveCandidacy guards).
  //    Live by-elections for the chamber go too: the members they would seat
  //    are dissolved below, and a by-election resolving after the snap would
  //    seat on top of the full delegation the snap elects. The by-election
  //    watcher reopens their vacancies, which the snap result then subsumes.
  const electionsToCancel = await (
    await getElectionsCollection(db)
  )
    .find(
      {
        countryId,
        electionType: { $in: [lowerChamberKey, ...byElectionTypesFor(lowerChamberKey)] },
        status: { $in: ["active", "upcoming"] as ElectionStatus[] },
      },
      { projection: { _id: 1 } }
    )
    .toArray();
  const cancelledElectionIds = electionsToCancel.map((e) => e._id);

  // Load recent completed lower-chamber elections before any dissolution write
  // so both the post-election formation guardrail and cycle inheritance read
  // the same authoritative election history.
  const lastElections = await (
    await getElectionsCollection(db)
  )
    .find(
      {
        countryId,
        electionType: { $in: [lowerChamberKey, snapElectionType] },
        status: { $in: ["completed", "resolved"] },
      },
      { projection: { state: 1, endTurn: 1, cycle: 1, totalSeats: 1 } }
    )
    .sort({ updatedAt: -1 })
    .toArray();
  const lastElectionResolvedTurn = resolveLastElectionResolvedTurn(lastElections);

  if (opts.reason === "pm-trigger" && !opts.bypassLimits) {
    const guardrail = evaluatePostElectionFormationGuardrail({
      reason: opts.reason,
      governmentStatus: gov.status,
      hasActiveConfidenceMotion: false,
      hasActiveAppointmentVote: Boolean(gov.activeVoteId),
      currentTurn,
      lastElectionResolvedTurn,
      governmentFormedTurn: gov.formedTurn ?? null,
      governingPartyId: gov.governingPartyId ?? null,
      largestPartyId: gov.seatsByParty ? getLargestParty(gov.seatsByParty) : null,
      lostMajority: Boolean(gov.lostMajority),
      totalSeatsSupporting: gov.totalSeatsSupporting ?? 0,
      majorityThreshold: gov.majorityThreshold ?? 0,
      pmVacancyDeadlineTurn: gov.pmVacancyDeadlineTurn ?? null,
    });
    if (guardrail.blocked && guardrail.reason) {
      throw new SnapElectionError(guardrail.reason);
    }
  }

  if (cancelledElectionIds.length > 0) {
    await (
      await getElectionsCollection(db)
    ).updateMany(
      { _id: { $in: cancelledElectionIds } },
      { $set: { status: "cancelled" as ElectionStatus, updatedAt: now } }
    );
    await electionCandidatesCollection<Document>(db).updateMany(
      { electionId: { $in: cancelledElectionIds }, status: "active" },
      { $set: { status: "withdrawn", withdrawnAt: now } }
    );
  }

  // 2. Fail in-progress bills whose currentChamber is the lower chamber.
  //    Upper-chamber bills, JP cabinet_review, and enrolled bills are
  //    preserved — their chambers are not dissolved.
  await failInProgressBills(db, countryId, now);

  // 3. Spawn fresh snap elections per region.
  const snapDur = DEFAULT_DURATIONS[snapElectionType] ?? DEFAULT_DURATIONS.snap_lowerChamber;
  const primaryEndTurn = currentTurn + snapDur.primaryDurationHours;
  const endTurn = currentTurn + snapDur.durationHours;
  const electionYear = snapElectionResolutionYear(endTurn, {
    startingYear: ctx.startingYear,
    preIterationActive: ctx.preIterationActive,
    preIterationTurns: ctx.preIterationTurns,
  });

  const seats = await seatsCollection(db)
    .find({ countryId, electionType: lowerChamberKey })
    .toArray();
  const seatsByRegion = new Map(seats.map((s) => [s.state, s.totalSeats ?? 1]));
  const jpCountryState =
    countryId === COUNTRY_CONFIGS.JP.id
      ? await countryGameStatesCollection(db).findOne(
          { _id: COUNTRY_CONFIGS.JP.id },
          { projection: { jpShugiinElectoralMandate: 1 } }
        )
      : null;
  const jpLegacySeats = gameState?.preset ? getJpShugiinSeats(gameState.preset) : {};

  // Inherit cycle number from most recent regular-or-snap election per region,
  // so snap elections slot into the same cycle sequence as regulars.
  const lastByRegion = new Map<string, Election>();
  for (const e of lastElections) {
    if (!lastByRegion.has(e.state)) lastByRegion.set(e.state, e);
  }

  const approvalDoc = await governmentApprovalsCollection(db)
    .findOne({ _id: countryId })
    .catch(() => null);
  const totalSeats = gov.totalSeats && gov.totalSeats > 0 ? gov.totalSeats : 1;
  const seatShare = (gov.totalSeatsSupporting ?? 0) / totalSeats;
  const majorityShare = gov.majorityThreshold ? gov.majorityThreshold / totalSeats : 0.5;
  const turnsSinceLastElection =
    lastElectionResolvedTurn != null ? Math.max(0, currentTurn - lastElectionResolvedTurn) : null;
  const legitimacyAssessment = evaluateSnapLegitimacy({
    reason: opts.reason,
    turnsSinceLastElection,
    termLengthTurns: resolveTermLengthTurns(config),
    lostMajorityOrConfidence: Boolean(gov.lostMajority),
    governmentApproval: approvalDoc?.approvalRating ?? BASE_APPROVAL,
    seatShare,
    majorityShare,
    coalitionPact: gov.coalitionPact ?? null,
    worstPactPenaltyInTerm: gov.worstPactPenaltyInTerm,
  });
  const snapLegitimacy: ElectionSnapLegitimacy = {
    ...legitimacyAssessment,
    callingPartyIds: collectCallingPartyIds(gov),
  };

  const snapElections: Omit<Election, "_id">[] = regions.map((r) => {
    const regionId = r._id as string;
    const prev = lastByRegion.get(regionId);
    const cycle = (prev?.cycle ?? 0) + 1;
    const japanRules =
      countryId === COUNTRY_CONFIGS.JP.id
        ? japanShugiinRulesForRegion(
            gameState?.preset,
            regionId,
            jpLegacySeats[regionId] ?? seatsByRegion.get(regionId) ?? 0,
            jpCountryState?.jpShugiinElectoralMandate
          )
        : null;
    return {
      countryId,
      electionType: snapElectionType,
      state: regionId,
      ...(japanRules?.law === "mixed-1994-v1"
        ? {}
        : { allocationMethod: getElectionMethod(countryId, snapElectionType, gameState?.preset) }),
      ...(japanRules
        ? {
            japanShugiinRules: {
              ruleVersion: japanRules.law,
              districtSeats: japanRules.districtSeats,
              listSeats: japanRules.listSeats,
              ...(japanRules.authorizedOnTurn != null
                ? { authorizedOnTurn: japanRules.authorizedOnTurn }
                : {}),
              ...(japanRules.reformBillId ? { reformBillId: japanRules.reformBillId } : {}),
            },
          }
        : {}),
      seatId: getSeatIdFromElection({
        countryId,
        electionType: lowerChamberKey,
        state: regionId,
      }),
      cycle,
      electionYear,
      status: "active" as ElectionStatus,
      // Read by the perpetual spawner. A PM snap drags the LARP calendar forward
      // for the next regular race; an imposed one must not, because dissolving a
      // chamber is the settlement's business and rescheduling every future
      // election is not.
      ...(imposed && { imposedSnap: true }),
      ...(opts.reason === "pm-trigger" ? { snapLegitimacy } : {}),
      ...(opts.conversionTerms && { conversionTerms: opts.conversionTerms }),
      // Most countries have no seat registry of their own, so the last race for
      // the region is what says how many seats it elects.
      totalSeats: japanRules?.totalSeats ?? seatsByRegion.get(regionId) ?? prev?.totalSeats ?? 1,
      startTime: now,
      primaryEndTime: new Date(now.getTime() + snapDur.primaryDurationHours * 3_600_000),
      endTime: new Date(now.getTime() + snapDur.durationHours * 3_600_000),
      startTurn: currentTurn,
      primaryEndTurn,
      endTurn,
      durationHours: snapDur.durationHours,
      primaryDurationHours: snapDur.primaryDurationHours,
      createdAt: now,
      updatedAt: now,
    };
  });

  if (snapElections.length > 0) {
    await (
      await getElectionsCollection(db)
    ).insertMany(snapElections.map(withCampaignRules) as Election[]);
  }

  // 4. Dissolution immediately ends every lower-chamber mandate. This must
  //    happen before government cleanup so cabinet members cannot be restored
  //    to seats that no longer exist.
  await vacateDissolvedLowerChamber(db, countryId, lowerChamberKey, now, currentTurn);

  // 5. Increment counters. Auto-snap still increments so operators can see
  //    that an auto-snap fired; the only difference is that the limit was
  //    not enforced on entry.
  //
  //    Constitutional succession and an imposed settlement use no personal
  //    snap allowance. Keep the turn stamp for both.
  const snapTrackingUpdate = {
    $set: {
      ...(imposed || statutory ? {} : { snapElectionsUsed: snapUsed + 1 }),
      lastSnapElectionTurn: currentTurn,
      updatedAt: now,
    },
  };
  await govCol.updateOne({ _id: countryId }, snapTrackingUpdate);

  // 6. Vacate the sitting PM and unform the government. Must run BEFORE the
  //    reset below so the reset takes the no-sitting-PM branch and only
  //    touches cycle/seat fields.
  await unformGovernmentAndVacatePM(db, countryId, now, { reason: "snap" });

  // 7. Reset government cycle/seat counters.
  await resetParliamentaryGovernmentAfterElection(db, countryId, now);

  const chamberName = config.legislature.lowerChamber.name;
  const pmLegitimacyLine = opts.reason === "pm-trigger" ? ` ${snapLegitimacy.summary}` : "";
  await afterCommit(db, async () => {
    if (opts.reason === "pm-trigger") {
      await createSystemNewsPost(
        `${opts.actorName ?? config.executiveTitle} dissolved the ${chamberName} in ${config.name} and called a snap election.${pmLegitimacyLine}`,
        "election"
      ).catch(() => {});
    }
    await sendCountryGameEvent(countryId, {
      // An imposed dissolution is not the executive's doing, and a headline
      // crediting them for it would misdescribe what happened to the country.
      title: imposed
        ? `${chamberName} Dissolved Under a Peace Settlement`
        : statutory
          ? `${chamberName} Dissolved After Prime Minister Succession`
          : `${config.executiveTitle} Dissolves ${chamberName}`,
      description: imposed
        ? `The terms of a peace settlement dissolve the ${chamberName} and call fresh elections. All active legislation has been cancelled.`
        : statutory
          ? `The succession law requires fresh ${chamberName} elections after a new prime minister takes office mid-term.`
          : opts.reason === "auto-snap"
            ? `**No ${config.executiveTitle}** was appointed within the ${chamberName} vacancy window. The ${chamberName} is automatically dissolved and a snap election called.`
            : `**${opts.actorName ?? config.executiveTitle}** has dissolved the ${chamberName} and called a snap election. All active legislation has been cancelled.${pmLegitimacyLine}`,
      color: DISCORD_COLORS.govCollapsed,
      footer: { text: "A House Divided" },
      timestamp: now.toISOString(),
    }).catch(() => {});
  });

  const usedAfter = imposed || statutory ? snapUsed : snapUsed + 1;
  return {
    electionsSpawned: snapElections.length,
    snapElectionsUsed: usedAfter,
    snapElectionsRemaining: Math.max(0, SNAP_ELECTION_LIMIT - usedAfter),
    snapElectionType,
    currentTurn,
    ...(opts.reason === "pm-trigger" ? { snapLegitimacy } : {}),
  };
}
