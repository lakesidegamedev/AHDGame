import { ObjectId, type Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import type {
  ChallengeStandingRole,
  ConstitutionalChallenge,
  ConstitutionalChallengeTargetType,
  ConstitutionalChallengeVoteChoice,
} from "@/lib/db/types/constitutionalChallenge";
import type { SupremeCourtSeat } from "@/lib/db/types/scotus";
import { afterCommit } from "@/lib/db/sessionDb";
import { officialsCountryScope } from "@/lib/db/electedOfficialScope";
import { constitutionalChallengesCollection } from "@/lib/db/repositories/constitutionalChallenges";
import { supremeCourtSeatsCollection } from "@/lib/db/repositories/supremeCourtSeats";
import { governorExecutiveOrdersCollection } from "@/lib/db/repositories/governorExecutiveOrders";
import { legislationTypesCollection } from "@/lib/db/repositories/legislationTypes";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { politicalPartiesCollection } from "@/lib/db/repositories/politicalParties";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { congressLeadersCollection } from "@/lib/db/repositories/congressLeaders";
import {
  politicalGroupLedgerCollection,
  politicalGroupsCollection,
} from "@/lib/db/repositories/politicalGroups";
import type { GovernorExecutiveOrder } from "@/lib/db/types/governorExecutiveOrder";
import { makePoliticalLedgerEntry } from "@/lib/pacs/ledger";
import { pacRulesForCountry } from "@/lib/pacs/rules/config";
import { rescindOrder } from "@/lib/governorOffice/orders/rescindOrder";
import { getCurrentTurn } from "@/lib/turn/currentTurn";
import { createSystemNewsPost } from "@/lib/news";
import { sendNewsEvent, DISCORD_COLORS } from "@/lib/discordWebhooks";
import { isHexObjectIdString } from "@/lib/utils/objectIdHex";
import { describePacContributionLawProvision } from "@/lib/pacs/rules/contributionLaws";
import {
  CONSTITUTIONAL_CHALLENGE_FILING_COOLDOWN_TURNS,
  US_CONGRESSIONAL_LEADERSHIP_STANDING_ROLES,
  deriveGovernorOrderChallengeProfile,
  derivePacLawChallengeLean,
  challengeVotingClosed,
  challengeVotingCloseTurn,
  PAC_AUDIT_CHALLENGE_LEAN,
  isChallengeFilingOnCooldown,
  resolveChallengeStandingRole,
  tallyConstitutionalChallengeVotes,
  type ChallengeVoteSeatInput,
} from "@/lib/scotus/rules/constitutionalChallenge";

export interface ChallengeActor {
  _id: ObjectId;
  name?: string | null;
  countryId?: string | null;
}

export interface FileConstitutionalChallengeInput {
  targetType: ConstitutionalChallengeTargetType;
  /** Stringified ObjectId for an order or an audited PAC, or "US" for pac_contribution_law. */
  targetId: string;
}

export type ChallengeCommandResult<T = Record<string, never>> =
  ({ ok: true } & T) | { ok: false; status: 400 | 403 | 404 | 409; error: string };

export interface ChallengeableTargetOption {
  targetType: ConstitutionalChallengeTargetType;
  targetId: string;
  label: string;
  summary: string;
  alreadyChallenged: boolean;
}

function isSeatOccupied(seat: SupremeCourtSeat): boolean {
  return (
    Boolean(seat.justiceCharacterId) ||
    Boolean(seat.justiceNppId) ||
    seat.justiceMode === "historical"
  );
}

async function emitJudicialWire(title: string, body: string, db: Db): Promise<void> {
  await afterCommit(db, async () => {
    await Promise.all([
      createSystemNewsPost(body, "judicial", { title }).catch(() => {}),
      sendNewsEvent({ title, description: body, color: DISCORD_COLORS.scotusRuling }).catch(
        () => {}
      ),
    ]);
  }).catch(() => {});
}

/** How the docket describes an executive order, and which way it leans. */
export async function describeOrderTarget(db: Db, order: GovernorExecutiveOrder) {
  const legType = await legislationTypesCollection(db).findOne(
    { _id: order.legislationTypeId },
    { projection: { name: 1, policyOptions: 1, taxSlider: 1, taxRateChange: 1 } }
  );
  const beforeOpt = legType?.policyOptions?.[order.policyOptionIndexBefore];
  const afterOpt = legType?.policyOptions?.[order.policyOptionIndexAfter];
  const profile = deriveGovernorOrderChallengeProfile({
    effectDirection: order.effectDirection,
    economicBefore: order.economicBefore ?? beforeOpt?.economic,
    economicAfter: afterOpt?.economic,
    socialBefore: order.socialBefore ?? beforeOpt?.social,
    socialAfter: afterOpt?.social,
    isTaxOrder: Boolean(legType?.taxSlider || legType?.taxRateChange),
  });
  return {
    axis: profile.axis,
    targetLean: profile.targetLean,
    targetTitle: `${order.stateId} Executive Order: ${legType?.name ?? order.legislationTypeId}`,
    targetSummary: `Issued by ${order.issuedByName} on turn ${order.issuedAtTurn} (expires turn ${order.expiresAtTurn}).`,
  };
}

/** Put a challenge on the docket and announce it. */
export async function docketChallenge(
  db: Db,
  input: Omit<
    ConstitutionalChallenge,
    "_id" | "countryId" | "status" | "votes" | "createdAt" | "updatedAt"
  >
): Promise<ConstitutionalChallenge> {
  const now = new Date();
  const challenge: ConstitutionalChallenge = {
    _id: new ObjectId(),
    countryId: "US",
    ...input,
    status: "pending",
    votes: {},
    createdAt: now,
    updatedAt: now,
  };
  await constitutionalChallengesCollection(db).insertOne(challenge);
  await emitJudicialWire(
    `Constitutional Challenge Filed: ${challenge.targetTitle}`,
    `${challenge.filedByName} (${challenge.filedByRole.split("_").join(" ")}) petitioned the US Supreme Court to review ${challenge.targetTitle}. ${challenge.targetSummary}`,
    db
  );
  return challenge;
}

/** The PAC this character heads that is under an audit it can still appeal. */
async function appealableAudit(db: Db, characterId: ObjectId, currentTurn: number) {
  const group = await politicalGroupsCollection(db).findOne({
    countryId: "US",
    headCharacterId: characterId,
    restrictedUntilTurn: { $gt: currentTurn },
  });
  if (!group?.lastAudit || group.restrictedUntilTurn == null) return null;
  const earlier = await constitutionalChallengesCollection(db).findOne({
    countryId: "US",
    targetType: "pac_audit",
    targetId: group._id.toString(),
    auditTurn: group.lastAudit.turn,
  });
  return earlier
    ? null
    : { group, audit: group.lastAudit, restrictedUntilTurn: group.restrictedUntilTurn };
}

function auditTargetSummary(fineAmount: number, restrictedUntilTurn: number): string {
  const fine =
    fineAmount > 0 ? `Fined $${fineAmount.toLocaleString("en-US")} and barred` : "Barred";
  return `${fine} from buying ads or lobbying until turn ${restrictedUntilTurn}.`;
}

/**
 * Determine a character's standing role for filing a US constitutional challenge.
 * Returns `null` when the actor is outside the US or holds none of the standing offices.
 */
export async function resolveCharacterChallengeStanding(
  db: Db,
  character: ChallengeActor,
  countryId: string
): Promise<ChallengeStandingRole | null> {
  const cc = countryId.toUpperCase();
  if (!countryHasFeature("supremeCourtDocket", cc)) return null;
  if (character.countryId && character.countryId.toUpperCase() !== cc) return null;

  const [partyChair, governor, congressLeader, pacHead] = await Promise.all([
    politicalPartiesCollection(db).findOne(
      { countryId: "US", chairId: character._id },
      { projection: { _id: 1 } }
    ),
    electedOfficialsCollection(db).findOne(
      {
        characterId: character._id,
        ...officialsCountryScope("US"),
        officeType: "governor",
      },
      { projection: { _id: 1 } }
    ),
    congressLeadersCollection(db).findOne(
      {
        characterId: character._id,
        role: { $in: [...US_CONGRESSIONAL_LEADERSHIP_STANDING_ROLES] },
      },
      { projection: { _id: 1 } }
    ),
    politicalGroupsCollection(db).findOne(
      { countryId: "US", headCharacterId: character._id },
      { projection: { _id: 1 } }
    ),
  ]);

  return resolveChallengeStandingRole({
    countryId: cc,
    isPartyChair: Boolean(partyChair),
    isSittingGovernor: Boolean(governor),
    isCongressionalLeader: Boolean(congressLeader),
    isAffectedPacHead: Boolean(pacHead),
  });
}

/**
 * File a new constitutional challenge on the US Supreme Court docket against an
 * active governor executive order, the enacted US PAC contribution law, or an
 * audit of the PAC they head.
 */
export async function fileConstitutionalChallenge(
  db: Db,
  character: ChallengeActor,
  input: FileConstitutionalChallengeInput,
  countryId: CountryId = "US"
): Promise<ChallengeCommandResult<{ challenge: ConstitutionalChallenge }>> {
  const cc = countryId.toUpperCase();
  if (!countryHasFeature("supremeCourtDocket", cc)) {
    return { ok: false, status: 400, error: "Constitutional review is currently US-only." };
  }

  const standingRole = await resolveCharacterChallengeStanding(db, character, cc);
  if (!standingRole) {
    return {
      ok: false,
      status: 403,
      error:
        "Standing required: only a US party chair, sitting governor, congressional leader, or PAC head may file.",
    };
  }

  const currentTurn = await getCurrentTurn(db);
  const challengesCol = constitutionalChallengesCollection(db);

  const latestByFiler = await challengesCol.findOne(
    { countryId: "US", filedByCharacterId: character._id },
    { sort: { filedAtTurn: -1 }, projection: { filedAtTurn: 1 } }
  );
  if (isChallengeFilingOnCooldown(latestByFiler?.filedAtTurn, currentTurn)) {
    const readyTurn =
      (latestByFiler?.filedAtTurn ?? currentTurn) + CONSTITUTIONAL_CHALLENGE_FILING_COOLDOWN_TURNS;
    return {
      ok: false,
      status: 409,
      error: `Filing cooldown active. You may file another challenge on turn ${readyTurn}.`,
    };
  }

  let normalizedTargetId = input.targetId.trim();
  let targetTitle = "";
  let targetSummary = "";
  let stateId: string | undefined;
  let axis: "economic" | "social" = "economic";
  let targetLean = 0;
  let votingClosesAtTurn = challengeVotingCloseTurn(currentTurn);
  let auditTurn: number | undefined;
  let filedByRole = standingRole;

  if (input.targetType === "governor_executive_order") {
    if (!isHexObjectIdString(normalizedTargetId)) {
      return { ok: false, status: 400, error: "Invalid executive order ID." };
    }
    const order = await governorExecutiveOrdersCollection(db).findOne({
      _id: new ObjectId(normalizedTargetId),
      countryId: "US",
      status: "active",
    });
    if (!order || !order._id) {
      return { ok: false, status: 404, error: "Active US governor executive order not found." };
    }

    const described = await describeOrderTarget(db, order);
    normalizedTargetId = order._id.toString();
    stateId = order.stateId;
    votingClosesAtTurn = challengeVotingCloseTurn(currentTurn, order.expiresAtTurn);
    ({ axis, targetLean, targetTitle, targetSummary } = described);
  } else if (input.targetType === "pac_contribution_law") {
    normalizedTargetId = "US";
    const gameState = await gameStateCollection(db).findOne(
      { _id: "current" },
      { projection: { pacContributionLawsByCountry: 1 } }
    );
    const usPacLaw = gameState?.pacContributionLawsByCountry?.US;
    if (!usPacLaw) {
      return {
        ok: false,
        status: 404,
        error: "No enacted US PAC contribution law override is active to challenge.",
      };
    }

    axis = "economic";
    targetLean = derivePacLawChallengeLean(usPacLaw);
    targetTitle = "US Federal PAC Contribution Law";
    targetSummary = describePacContributionLawProvision({
      type: "pac_contribution_law",
      minContributionAnchor: usPacLaw.minContributionAnchor,
      maxContributionAnchor: usPacLaw.maxContributionAnchor,
      perCycleContributionCapAnchor: usPacLaw.perCycleContributionCapAnchor,
      allowPersonalPacContributions: usPacLaw.allowPersonalPacContributions,
      allowCampaignFundPacContributions: usPacLaw.allowCampaignFundPacContributions,
      allowCorporatePacContributions: usPacLaw.allowCorporatePacContributions,
      coolingOffTurns: usPacLaw.coolingOffTurns,
    });
  } else if (input.targetType === "pac_audit") {
    const appeal = await appealableAudit(db, character._id, currentTurn);
    if (!appeal || appeal.group._id.toString() !== normalizedTargetId) {
      return {
        ok: false,
        status: 404,
        error: "Only the head of a PAC under audit can appeal it, and only once per audit.",
      };
    }
    filedByRole = "pac_head";
    auditTurn = appeal.audit.turn;
    targetLean = PAC_AUDIT_CHALLENGE_LEAN;
    votingClosesAtTurn = challengeVotingCloseTurn(currentTurn, appeal.restrictedUntilTurn);
    targetTitle = `Campaign Finance Audit of ${appeal.group.name}`;
    targetSummary = auditTargetSummary(appeal.audit.fineAmount, appeal.restrictedUntilTurn);
  } else {
    return { ok: false, status: 400, error: "Unsupported constitutional challenge target type." };
  }

  const duplicate = await challengesCol.findOne({
    countryId: "US",
    targetType: input.targetType,
    targetId: normalizedTargetId,
    status: "pending",
  });
  if (duplicate) {
    return {
      ok: false,
      status: 409,
      error: "A pending constitutional challenge already exists for this target.",
    };
  }

  const challenge = await docketChallenge(db, {
    targetType: input.targetType,
    targetId: normalizedTargetId,
    targetTitle,
    targetSummary,
    ...(stateId ? { stateId } : {}),
    ...(auditTurn != null ? { auditTurn } : {}),
    axis,
    targetLean,
    filedByCharacterId: character._id,
    filedByName: character.name?.trim() || "Petitioner",
    filedByRole,
    filedAtTurn: currentTurn,
    votingClosesAtTurn,
  });

  return { ok: true, challenge };
}

/**
 * Record a sitting US Supreme Court justice's vote on a pending constitutional
 * challenge, settling and enforcing the ruling when a majority is reached.
 */
export async function castConstitutionalChallengeVote(
  db: Db,
  character: ChallengeActor,
  challengeId: string,
  vote: ConstitutionalChallengeVoteChoice
): Promise<ChallengeCommandResult<{ challenge: ConstitutionalChallenge }>> {
  if (!isHexObjectIdString(challengeId)) {
    return { ok: false, status: 400, error: "Invalid challenge ID." };
  }
  if (vote !== "uphold" && vote !== "strike_down") {
    return { ok: false, status: 400, error: "Vote must be uphold or strike_down." };
  }

  const seat = await supremeCourtSeatsCollection(db).findOne({
    countryId: "US",
    justiceCharacterId: character._id,
    justiceMode: "character",
  });
  if (!seat || !seat.seatedAt) {
    return {
      ok: false,
      status: 403,
      error: "Only a sitting US Supreme Court Justice can vote on constitutional challenges.",
    };
  }

  const challengeOid = new ObjectId(challengeId);
  const challengesCol = constitutionalChallengesCollection(db);
  const currentTurn = await getCurrentTurn(db);
  const now = new Date();
  const seatKey = String(seat.seatNumber);
  const tenureId = seat.seatedAt.toISOString();
  const justiceName =
    seat.justiceName?.trim() || character.name?.trim() || `Seat #${seat.seatNumber}`;

  const ballotUpdate = await challengesCol.updateOne(
    { _id: challengeOid, countryId: "US", status: "pending" },
    {
      $set: {
        [`votes.${seatKey}`]: {
          seatNumber: seat.seatNumber,
          characterId: character._id,
          tenureId,
          justiceName,
          vote,
          votedAtTurn: currentTurn,
        },
        updatedAt: now,
      },
    }
  );
  if (ballotUpdate.matchedCount !== 1) {
    const existing = await challengesCol.findOne({ _id: challengeOid, countryId: "US" });
    if (!existing) {
      return { ok: false, status: 404, error: "Constitutional challenge not found." };
    }
    return { ok: false, status: 409, error: `Challenge is already ${existing.status}.` };
  }

  const updated = await challengesCol.findOne({ _id: challengeOid, countryId: "US" });
  if (!updated) {
    return { ok: false, status: 404, error: "Constitutional challenge not found." };
  }

  return {
    ok: true,
    challenge: await settleConstitutionalChallenge(db, updated, character._id, currentTurn, now),
  };
}

/**
 * Counts the bench on a pending challenge and enforces the ruling once the votes
 * decide it. Returns the challenge as it stands afterwards.
 */
async function settleConstitutionalChallenge(
  db: Db,
  updated: ConstitutionalChallenge,
  decidedBy: ObjectId | undefined,
  currentTurn: number,
  now: Date
): Promise<ConstitutionalChallenge> {
  const challengesCol = constitutionalChallengesCollection(db);
  const allSeats = await supremeCourtSeatsCollection(db)
    .find({ countryId: "US" })
    .sort({ seatNumber: 1 })
    .toArray();
  const occupiedSeats = allSeats.filter(isSeatOccupied);

  const voteInputs: ChallengeVoteSeatInput[] = occupiedSeats.map((s) => {
    const isPlayerSeat = s.justiceMode === "character" && Boolean(s.justiceCharacterId);
    if (!isPlayerSeat) {
      return {
        seatNumber: s.seatNumber,
        automated: true,
        economicLean: s.economicLean,
        socialLean: s.socialLean,
      };
    }
    const ballot = updated.votes?.[String(s.seatNumber)];
    const validBallot =
      ballot &&
      s.justiceCharacterId &&
      ballot.characterId.toString() === s.justiceCharacterId.toString() &&
      s.seatedAt &&
      ballot.tenureId === s.seatedAt.toISOString();
    return {
      seatNumber: s.seatNumber,
      automated: false,
      economicLean: s.economicLean,
      socialLean: s.socialLean,
      playerVote: validBallot ? ballot.vote : undefined,
    };
  });

  const result = tallyConstitutionalChallengeVotes(
    voteInputs,
    {
      axis: updated.axis,
      targetLean: updated.targetLean,
    },
    challengeVotingClosed(updated, currentTurn)
  );

  if (result.outcome === "pending") {
    return { ...updated, tally: result.tally };
  }

  const settle = await challengesCol.updateOne(
    { _id: updated._id, countryId: "US", status: "pending" },
    {
      $set: {
        status: result.outcome,
        tally: result.tally,
        decidedAtTurn: currentTurn,
        decidedAt: now,
        updatedAt: now,
      },
    }
  );

  let enforcementFailedNote = "";
  if (settle.matchedCount === 1) {
    if (result.outcome === "struck_down") {
      if (updated.targetType === "governor_executive_order" && updated.stateId) {
        try {
          const rescindRes = await rescindOrder(db, {
            orderId: new ObjectId(updated.targetId),
            countryId: "US",
            stateId: updated.stateId,
            ...(decidedBy ? { rescindedByCharacterId: decidedBy } : {}),
          });
          if (rescindRes.status >= 400) {
            enforcementFailedNote = " (Order reversion requires administrative review.)";
          }
        } catch {
          enforcementFailedNote = " (Order reversion requires administrative review.)";
        }
      } else if (updated.targetType === "pac_audit") {
        await quashPacAudit(db, updated, currentTurn, now);
      } else if (updated.targetType === "pac_contribution_law") {
        // Only clear the override if it was already in effect when this challenge was filed.
        await gameStateCollection(db).updateOne(
          {
            _id: "current",
            $or: [
              { "pacContributionLawsByCountry.US.enactedAtTurn": { $lte: updated.filedAtTurn } },
              { "pacContributionLawsByCountry.US.enactedAtTurn": { $exists: false } },
            ],
          },
          { $unset: { "pacContributionLawsByCountry.US": "" } }
        );
      }
    }

    const rulingLabel = result.outcome === "struck_down" ? "Struck Down" : "Upheld";
    const enforcementText =
      result.outcome === "struck_down"
        ? updated.targetType === "governor_executive_order"
          ? enforcementFailedNote
            ? `The executive order was ruled unconstitutional.${enforcementFailedNote}`
            : "The executive order has been rescinded and prior state policy reverted."
          : updated.targetType === "pac_audit"
            ? "The fine is refunded and the group may spend again."
            : "The federal PAC contribution law override has been invalidated, restoring constitutional defaults."
        : "The challenged measure remains in force.";
    const wireTitle = `SCOTUS Ruling (${rulingLabel}): ${updated.targetTitle}`;
    const wireBody = `By a ${result.tally.uphold}-${result.tally.strikeDown} vote, the US Supreme Court ${
      result.outcome === "struck_down" ? "struck down" : "upheld"
    } ${updated.targetTitle}. ${enforcementText}`;
    await emitJudicialWire(wireTitle, wireBody, db);
  }

  const settled = await challengesCol.findOne({ _id: updated._id, countryId: "US" });
  return settled ?? { ...updated, status: result.outcome, tally: result.tally };
}

/** Refund the fine and lift the freeze, unless a newer audit has replaced this one. */
async function quashPacAudit(
  db: Db,
  challenge: ConstitutionalChallenge,
  turn: number,
  now: Date
): Promise<void> {
  const filter = {
    _id: new ObjectId(challenge.targetId),
    "lastAudit.turn": challenge.auditTurn,
  };
  const group = await politicalGroupsCollection(db).findOne(filter);
  if (!group?.lastAudit) return;
  const refund = group.lastAudit.fineAmount;
  const quashed = await politicalGroupsCollection(db).updateOne(filter, {
    $inc: { treasury: refund },
    // Scrutiny left at the limit would trigger a fresh audit on the next ad.
    $min: { scrutiny: Math.floor(pacRulesForCountry(group.countryId).scrutinyThreshold / 2) },
    $set: { restrictedUntilTurn: null, lastAudit: null, updatedAt: now },
  });
  if (quashed.modifiedCount !== 1 || refund <= 0) return;
  await politicalGroupLedgerCollection(db).insertOne(
    makePoliticalLedgerEntry({
      groupId: group._id,
      countryId: group.countryId,
      turn,
      createdAt: now,
      type: "audit_refund",
      direction: "credit",
      amount: refund,
      actorKind: "system",
      actorName: "US Supreme Court",
      memo: "The court quashed the audit",
    })
  );
}

/** Settles every pending challenge the bench can already decide, or whose voting has closed. */
export async function settlePendingConstitutionalChallenges(
  db: Db,
  currentTurn: number,
  now: Date
): Promise<number> {
  const pending = await constitutionalChallengesCollection(db)
    .find({ countryId: "US", status: "pending" })
    .toArray();
  let settled = 0;
  for (const challenge of pending) {
    const after = await settleConstitutionalChallenge(
      db,
      challenge,
      challenge.filedByCharacterId,
      currentTurn,
      now
    );
    if (after.status !== "pending") settled += 1;
  }
  return settled;
}

/**
 * List active (pending/stayed) and recent resolved constitutional challenges for a country.
 */
export async function listConstitutionalChallenges(
  db: Db,
  countryId: string,
  limit = 25
): Promise<ConstitutionalChallenge[]> {
  const cc = countryId.toUpperCase();
  if (!countryHasFeature("supremeCourtDocket", cc)) return [];
  const rows = await constitutionalChallengesCollection(db)
    .find({ countryId: "US" })
    .sort({ filedAtTurn: -1, createdAt: -1 })
    .limit(limit)
    .toArray();
  const pending = rows.filter((row) => row.status === "pending" || row.status === "stayed");
  const resolved = rows.filter((row) => row.status === "upheld" || row.status === "struck_down");
  return [...pending, ...resolved];
}

/**
 * Return active US executive orders and any enacted PAC law override that can
 * currently be challenged before SCOTUS.
 */
export async function listChallengeableTargets(
  db: Db,
  countryId: string,
  existingChallenges: readonly ConstitutionalChallenge[],
  characterId?: ObjectId
): Promise<ChallengeableTargetOption[]> {
  if (!countryHasFeature("supremeCourtDocket", countryId.toUpperCase())) return [];

  const pendingKeys = new Set(
    existingChallenges
      .filter((c) => c.status === "pending")
      .map((c) => `${c.targetType}:${c.targetId}`)
  );

  const [orders, gameState] = await Promise.all([
    governorExecutiveOrdersCollection(db)
      .find({ countryId: "US", status: "active" })
      .sort({ issuedAtTurn: -1 })
      .limit(20)
      .toArray(),
    gameStateCollection(db).findOne(
      { _id: "current" },
      { projection: { pacContributionLawsByCountry: 1 } }
    ),
  ]);

  const options: ChallengeableTargetOption[] = [];
  const appeal = characterId
    ? await appealableAudit(db, characterId, await getCurrentTurn(db))
    : null;
  if (appeal) {
    options.push({
      targetType: "pac_audit",
      targetId: appeal.group._id.toString(),
      label: `Campaign finance audit of ${appeal.group.name}`,
      summary: auditTargetSummary(appeal.audit.fineAmount, appeal.restrictedUntilTurn),
      alreadyChallenged: false,
    });
  }
  const usPacLaw = gameState?.pacContributionLawsByCountry?.US;
  if (usPacLaw) {
    options.push({
      targetType: "pac_contribution_law",
      targetId: "US",
      label: "US Federal PAC Contribution Law",
      summary: describePacContributionLawProvision({
        type: "pac_contribution_law",
        minContributionAnchor: usPacLaw.minContributionAnchor,
        maxContributionAnchor: usPacLaw.maxContributionAnchor,
        perCycleContributionCapAnchor: usPacLaw.perCycleContributionCapAnchor,
        allowPersonalPacContributions: usPacLaw.allowPersonalPacContributions,
        allowCampaignFundPacContributions: usPacLaw.allowCampaignFundPacContributions,
        allowCorporatePacContributions: usPacLaw.allowCorporatePacContributions,
        coolingOffTurns: usPacLaw.coolingOffTurns,
      }),
      alreadyChallenged: pendingKeys.has("pac_contribution_law:US"),
    });
  }

  for (const order of orders) {
    if (!order._id) continue;
    const id = order._id.toString();
    options.push({
      targetType: "governor_executive_order",
      targetId: id,
      label: `${order.stateId} Executive Order (${order.legislationTypeId})`,
      summary: `Issued by ${order.issuedByName} (T${order.issuedAtTurn}-T${order.expiresAtTurn})`,
      alreadyChallenged: pendingKeys.has(`governor_executive_order:${id}`),
    });
  }

  return options;
}
