import { withSessionDb } from "@/lib/db/sessionDb";
/**
 * Immediately apply whip-influenced NPP votes to bills, leadership
 * elections, and confidence votes. Called from both national and state
 * party whip routes so that NPP votes are cast at whip-issuance time
 * rather than waiting for the next turn.
 */

import type { Db } from "@/lib/mongodb";
import { ObjectId } from "mongodb";
import { resolveBillVoteField } from "@/lib/congress/billVoteField";
import { getOfficeTypeForChamber } from "@/lib/legislature/chamberOfficeType";
import type { CountryId } from "@/lib/constants/countries";
import type { CabinetNomination } from "@/lib/db/types/cabinet";
import type { StateDemographics } from "@/lib/db/types/demographics";
import type { SpeakerNomination } from "@/lib/db/types/leadership";
import type { Bill, LegislationType } from "@/lib/db/types/legislation";
import type { NPP, NppMemoryEvent } from "@/lib/db/types/npp";
import type { ElectedOfficial } from "@/lib/db/types/officials";
import type { StateBill } from "@/lib/db/types/stateBill";
import {
  loadVacateSpeakerContext,
  nppStance,
  nppVacateMotionVote,
} from "@/lib/congress/speaker/nppVacateVote";
import { loadImpeachmentFallbackContext, nppImpeachmentVote } from "@/lib/impeachment/autoVoteNpps";
import type { ImpeachmentVoteValue } from "@/lib/db/types/impeachment";
import type { GovernmentFormation } from "@/lib/db/types/governmentFormation";
import { computeCrossPressureForces, verdictFromForces } from "@/lib/turn/npp/crossPressure";
import {
  getGovernmentFormationsCollection,
  getPMAppointmentVotesCollection,
  getNoConfidenceVotesCollection,
} from "@/lib/db/collections/governmentFormation";
import {
  castLeadershipVoteBatch,
  type LeadershipVoteIntent,
} from "@/lib/turn/npp/leadershipVoting";
import { resolveNppWhipSuccess, type NppWhipMode } from "@/lib/partyWhips/whipSuccess";
import {
  loadCabinetDiscipline,
  cabinetDisciplineForParty,
} from "@/lib/resetCabinet/loadDiscipline";
import { billsCollection } from "@/lib/db/repositories/bills";
import { stateBillsCollection } from "@/lib/db/repositories/stateBills";
import { impeachmentsCollection } from "@/lib/db/repositories/impeachments";
import { speakerVacateMotionsCollection } from "@/lib/db/repositories/speakerVacateMotions";
import { nppVotePredictionsCollection } from "@/lib/db/repositories/nppVotePredictions";
import { nppRelationshipsCollection } from "@/lib/db/repositories/nppRelationships";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { nppAutonomyAtLeast } from "@/lib/nppAutonomy/featureFlag";
import { NPP_ENGINE_LEVEL } from "@/lib/nppAutonomy/engineVersion";
import {
  V7_WHIP_MIN_SUCCESS_CHANCE,
  buildHardWhipStrainEvent,
  computeWhipTrustContext,
  shouldRecordHardWhipStrain,
} from "@/lib/nppAutonomy/v7/rules/whipperTrust";
import { NPP_MEMORY_MAX_EVENTS } from "@/lib/nppAutonomy/v7/rules/politicalMemory";
import { loadSwayOffersForVoting } from "@/lib/pacs/commands/sway";
import { consolidateSwayForce } from "@/lib/pacs/rules/sway";
import { loadUnionBillPulls } from "@/lib/unions/billStancePressure";
import { unionPullOnNpp } from "@/lib/unions/rules/billStancePressure";
import { pacRulesForCountry } from "@/lib/pacs/rules/config";

interface ApplyWhipResult {
  fellInLine: number;
  ignored: number;
}

function pickFallbackLeadershipNomination(
  npp: NPP,
  nominations: SpeakerNomination[]
): SpeakerNomination | null {
  let best: { nomination: SpeakerNomination; score: number } | null = null;

  for (const nomination of nominations) {
    let score = 0;
    if (nomination.nomineeParty && nomination.nomineeParty === npp.party) score += 100;
    if (
      nomination.nomineeCountryId &&
      npp.countryId &&
      nomination.nomineeCountryId === npp.countryId
    ) {
      score += 10;
    }
    if (nomination.nomineeState && nomination.nomineeState === npp.homeState) score += 5;

    if (!best || score > best.score) {
      best = { nomination, score };
    }
  }

  return best?.nomination ?? null;
}

function pickFallbackGovernmentVote(
  targetType: "pmAppointmentVote" | "noConfidenceVote",
  voteDoc: { nomineePartyId?: string | null; coalitionPartyIds?: string[] | null } | undefined,
  npp: NPP,
  governmentFormation: GovernmentFormation | null
): "aye" | "nay" {
  const coalitionPartyIds =
    targetType === "pmAppointmentVote"
      ? (voteDoc?.coalitionPartyIds ?? [])
      : (governmentFormation?.coalitionPartyIds ?? []);
  const governingPartyId =
    targetType === "pmAppointmentVote"
      ? (voteDoc?.nomineePartyId ?? null)
      : (governmentFormation?.governingPartyId ?? null);
  const backsGovernment =
    !!npp.party && (npp.party === governingPartyId || coalitionPartyIds.includes(npp.party));

  if (targetType === "pmAppointmentVote") {
    return backsGovernment ? "aye" : "nay";
  }
  return backsGovernment ? "nay" : "aye";
}

function pickFallbackCabinetVote(
  npp: NPP,
  nomination: Pick<CabinetNomination, "nomineeParty">
): "for" | "against" | "abstain" {
  if (!npp.party) return "abstain";
  if (nomination.nomineeParty && nomination.nomineeParty === npp.party) return "for";
  if (nomination.nomineeParty) return "against";
  return "abstain";
}

/**
 * Cross-pressure inputs needed by `applyWhipVotesToBill` to resolve NPP votes
 * deterministically (Phase 4 of party-npp-rework). Callers are responsible for
 * loading these — the function does no DB lookups for the resolver inputs.
 */
export interface ApplyBillWhipResolverContext {
  /** Looked up by `bill.legislationTypeId`. May be null on legacy / non-policy bills. */
  legislationType: LegislationType | null;
  /** Map of stateId -> StateDemographics, used to compute the district force per NPP. */
  stateDemographicsByState: Map<string, StateDemographics>;
  /** Current game turn for the persisted prediction snapshot. */
  currentTurn: number;
  /** Character who issued this whip (used by engine 7 personal-trust compliance). */
  whipperCharacterId?: ObjectId;
  /** World reset preset so district census lookup uses the active era bundle. */
  preset?: string;
  /** Kill switch for affinity-derived district pressure; omitted means enabled (`!== false`). */
  districtPressureEnabled?: boolean;
}

const LOCAL_BILL_FORCE_WEIGHTS = {
  ideology: 1,
  whip: 1,
  district: 1.35,
  donors: 0.65,
} as const;

/**
 * Cast votes for NPPs who haven't voted yet on the given bill, using the whip
 * direction the chair is currently issuing. The whip first runs a hidden
 * loyalty/stubbornness roll; on success the NPP falls in line, and on failure
 * the vote falls back to the deterministic cross-pressure verdict.
 *
 * Returns counts of NPPs whose verdict aligned with the whip (`fellInLine`) and
 * NPPs whose cross-pressure resisted it (`ignored`).
 */
export async function applyWhipVotesToBill(
  db: Db,
  bill: Bill,
  direction: "for" | "against",
  nppOfficials: ElectedOfficial[],
  nppMap: Map<string, NPP>,
  resolverCtx: ApplyBillWhipResolverContext,
  mode: NppWhipMode = "hard",
  statecraftBonus = 0
): Promise<ApplyWhipResult> {
  // Soft NPP bill whips are advisory only: they persist on the whip document
  // so autonomous turn-time cross-pressure can see them later, but they do not
  // immediately write votes when the chair clicks the button.
  if (mode === "soft") {
    return { fellInLine: 0, ignored: 0 };
  }

  const isOtherChamber = bill.status === "active_other";
  // US veto override uses dedicated vetoOverride* fields; JP Shūgiin override
  // reuses the main `votes` field but otherwise behaves like a US override
  // (abstain not allowed). Treat them separately for the vote-field choice
  // and together for the abstain-coercion rule.
  const isUsOverride = bill.status === "veto_override";
  const isJpOverride = bill.status === "override_shugiin";
  const overrideForbidsAbstain = isUsOverride || isJpOverride;

  const voteField = isOtherChamber
    ? "otherChamberVotes"
    : isUsOverride
      ? "vetoOverrideVotes"
      : "votes";

  /**
   * On a CONCURRENT bill these forks are per-OFFICIAL, not per-bill.
   *
   * Each official is routed to their own chamber tally. This function writes
   * no `whippedFromVote`. Routing an upper-chamber official through the lower branch
   * would put their vote and weight in the lower tally, letting the bill pass on the
   * other house's votes.
   */
  const isConcurrent = bill.status === "active_both";
  const lowerOfficeType = isConcurrent
    ? getOfficeTypeForChamber(
        (bill.countryId ?? "US") as CountryId,
        bill.originChamber === "joint" ? (bill.currentChamber ?? "") : bill.originChamber
      )
    : "";
  const fieldForOfficial = (officeType: string) =>
    isConcurrent
      ? resolveBillVoteField(bill, { voterOfficeType: officeType, lowerOfficeType })
      : voteField;
  const votesInField = (field: string) =>
    (field === "otherChamberVotes"
      ? bill.otherChamberVotes
      : field === "vetoOverrideVotes"
        ? bill.vetoOverrideVotes
        : bill.votes) ?? {};

  /** Net per-field deltas — one bucket for every non-concurrent status. */
  const byField = new Map<
    string,
    { updates: Record<string, "for" | "against" | "abstain">; f: number; a: number; ab: number }
  >();
  const bucket = (field: string) => {
    let b = byField.get(field);
    if (!b) {
      b = { updates: {}, f: 0, a: 0, ab: 0 };
      byField.set(field, b);
    }
    return b;
  };

  const whipDirective = { direction };
  const cabinetDiscipline = await loadCabinetDiscipline(db, undefined, resolverCtx.currentTurn);
  let fellInLine = 0;
  let ignored = 0;

  // Snapshot of cross-pressure forces per NPP — persisted at the end so the
  // prediction surface reflects the post-whip state.
  const predictionOps: Array<{
    nppId: ObjectId;
    forces: {
      ideology: number;
      whip: number;
      district: number;
      donors: number;
      lobbying?: number;
    };
    donorsLabel: string;
    verdict: "for" | "against" | "abstain";
    resolvedVote: "for" | "against" | "abstain";
  }> = [];
  const [swayByBill, unionPullByBill] = await Promise.all([
    loadSwayOffersForVoting(db, [bill]),
    loadUnionBillPulls(db, [bill]),
  ]);
  const unionPull = unionPullByBill.get(bill._id.toString());
  const swayOffersForBill = swayByBill.get(bill._id.toString());

  // Engine 7 (v7): load the whipper's relationships in ONE batched query so
  // immediate whip compliance reflects personal trust, political memory, and
  // ideological/district clash (zero extra queries on v6 worlds).
  const billCountry = (bill.countryId ?? "US") as CountryId;
  const { isV7Whip, whipperIdStr, relByNpp } = await loadV7WhipTrustSetup(
    db,
    billCountry,
    resolverCtx.whipperCharacterId,
    nppOfficials
  );
  const v7MemoryWrites: Array<{ nppId: ObjectId; event: NppMemoryEvent }> = [];

  const seenNppIds = new Set<string>();
  for (const official of nppOfficials) {
    if (!official.nppId) continue;
    if ((official.countryId ?? "US") !== (bill.countryId ?? "US")) continue;
    const nppIdStr = official.nppId.toString();
    if (seenNppIds.has(nppIdStr)) continue;
    seenNppIds.add(nppIdStr);
    const nppKey = `npp_${nppIdStr}`;
    // Read this official's OWN map: on a concurrent bill the two chambers are separate.
    const officialField = fieldForOfficial(official.officeType);
    const previousVote = votesInField(officialField)[nppKey];

    // Already voting in the whip direction — leave them alone
    if (previousVote === direction) {
      fellInLine++;
      continue;
    }

    const npp = nppMap.get(official.nppId.toString());
    if (!npp) continue;

    // Country guard: an NPP may only be whipped onto its own country's bill.
    // Keeps the invariant local to the writer even though callers country-scope.
    if ((npp.countryId ?? "US") !== (bill.countryId ?? "US")) continue;

    // Re-resolve the NPP's vote with the new whip applied via cross-pressure.
    const homeStateDemographics = resolverCtx.stateDemographicsByState.get(npp.homeState) ?? null;
    const { forces, donorsLabel } = computeCrossPressureForces(npp, bill, {
      legislationType: resolverCtx.legislationType,
      homeStateDemographics,
      preset: resolverCtx.preset,
      districtPressureEnabled: resolverCtx.districtPressureEnabled,
      whips: {
        partyWhip: {
          ...whipDirective,
          cabinetDiscipline: cabinetDisciplineForParty(
            cabinetDiscipline,
            bill.countryId ?? "US",
            npp.party
          ),
        },
        caucusWhip: null,
      },
    });
    const offersForNpp = swayOffersForBill
      ?.get(nppIdStr)
      ?.filter((offer) => offer.ballotField === officialField);
    if (offersForNpp?.length) {
      const lobbyingForce = consolidateSwayForce(
        offersForNpp,
        forces.whip,
        pacRulesForCountry(bill.countryId ?? "US").maxSwayForce
      );
      if (lobbyingForce !== 0) forces.lobbying = lobbyingForce;
    }
    if (unionPull) {
      forces.lobbying = (forces.lobbying ?? 0) + unionPullOnNpp(unionPull, npp.policies?.economic);
    }
    const rawVerdict = verdictFromForces(forces);
    const whipTrust = isV7Whip
      ? computeWhipTrustContext({
          npp,
          whipDirection: direction,
          ideologyForce: forces.ideology,
          districtForce: forces.district,
          whipperRelationshipScore: whipperIdStr ? (relByNpp.get(nppIdStr) ?? 0) : null,
          whipperCharacterId: whipperIdStr,
          currentTurn: resolverCtx.currentTurn,
        })
      : null;
    if (whipTrust) {
      forces.whip = Math.max(
        -100,
        Math.min(100, Math.round(forces.whip * whipTrust.crossPressureTrustMultiplier))
      );
    }
    const whipSuccess = resolveNppWhipSuccess(
      npp,
      mode,
      statecraftBonus,
      whipTrust
        ? {
            trustAdjustment: whipTrust.immediateWhipAdjustment,
            minChance: V7_WHIP_MIN_SUCCESS_CHANCE,
          }
        : undefined
    );
    let vote: "for" | "against" | "abstain" = whipSuccess.success ? direction : rawVerdict;
    if (
      isV7Whip &&
      shouldRecordHardWhipStrain({
        mode,
        whipDirection: direction,
        ideologyForce: forces.ideology,
        districtForce: forces.district,
        resolvedVote: vote,
      })
    ) {
      v7MemoryWrites.push({
        nppId: official.nppId,
        event: buildHardWhipStrainEvent({
          whipperCharacterId: whipperIdStr,
          partyId: npp.party,
          billTitle: bill.title ?? "a bill",
          turn: resolverCtx.currentTurn,
        }),
      });
    }

    // Override votes don't allow abstain (US veto override or JP Shūgiin override)
    if (overrideForbidsAbstain && vote === "abstain") {
      vote = "against";
    }

    // If recalculated vote matches their existing vote, nothing to change
    if (previousVote === vote) {
      if (vote === direction) fellInLine++;
      else ignored++;
      continue;
    }

    // Track compliance
    if (vote === direction) {
      fellInLine++;
    } else {
      ignored++;
    }

    const weight = official.seatsHeld ?? 1;
    const b = bucket(officialField);
    b.updates[nppKey] = vote;

    // Subtract old vote tally if overriding a previous vote
    if (previousVote) {
      if (previousVote === "for") b.f -= weight;
      else if (previousVote === "against") b.a -= weight;
      else b.ab -= weight;
    }

    // Add new vote tally
    if (vote === "for") b.f += weight;
    else if (vote === "against") b.a += weight;
    else b.ab += weight;

    predictionOps.push({
      nppId: official.nppId,
      forces,
      donorsLabel,
      verdict: rawVerdict,
      resolvedVote: vote,
    });
  }

  if (byField.size === 0) {
    return { fellInLine, ignored };
  }

  /** Counter names per vote field. Override carries no abstain counter. */
  const TALLY: Record<string, [string, string, string | null]> = {
    votes: ["votesFor", "votesAgainst", "votesAbstain"],
    otherChamberVotes: [
      "otherChamberVotesFor",
      "otherChamberVotesAgainst",
      "otherChamberVotesAbstain",
    ],
    vetoOverrideVotes: ["vetoOverrideVotesFor", "vetoOverrideVotesAgainst", null],
  };

  // Build DB update
  const setFields: Record<string, unknown> = { updatedAt: new Date() };
  const incFields: Record<string, number> = {};
  for (const [field, b] of byField) {
    for (const [k, v] of Object.entries(b.updates)) {
      setFields[`${field}.${k}`] = v;
    }
    const [forKey, againstKey, abstainKey] = TALLY[field]!;
    incFields[forKey] = b.f;
    incFields[againstKey] = b.a;
    if (abstainKey) incFields[abstainKey] = b.ab;
  }

  await billsCollection(db).updateOne(
    { _id: bill._id, status: bill.status },
    {
      $set: setFields,
      $inc: incFields,
    }
  );

  // Persist cross-pressure prediction snapshots so the prediction surface
  // reflects the post-whip state. One upsert per NPP per bill.
  if (predictionOps.length > 0) {
    const now = new Date();
    await nppVotePredictionsCollection(db).bulkWrite(
      predictionOps.map((op) => ({
        updateOne: {
          filter: { nppId: op.nppId, billId: bill._id },
          update: {
            $set: {
              computedAtTurn: resolverCtx.currentTurn,
              forces: op.forces,
              donorsLabel: op.donorsLabel,
              verdict: op.verdict,
              resolvedVote: op.resolvedVote,
              updatedAt: now,
            },
            $setOnInsert: {
              nppId: op.nppId,
              billId: bill._id,
              createdAt: now,
            },
          },
          upsert: true,
        },
      }))
    );
  }

  if (v7MemoryWrites.length > 0 && nppsCollection(db)) {
    const now = new Date();
    await nppsCollection(db).bulkWrite(
      v7MemoryWrites.map((entry) => ({
        updateOne: {
          filter: { _id: entry.nppId },
          update: {
            $push: {
              politicalMemory: {
                $each: [entry.event],
                $slice: -NPP_MEMORY_MAX_EVENTS,
              },
            },
            $set: { updatedAt: now },
          },
        },
      })),
      { ordered: false }
    );
  }

  return { fellInLine, ignored };
}

async function loadV7WhipTrustSetup(
  db: Db,
  countryId: CountryId,
  whipperCharacterId: ObjectId | undefined,
  nppOfficials: Array<{ nppId?: ObjectId | null }>
): Promise<{
  isV7Whip: boolean;
  whipperIdStr: string | null;
  relByNpp: Map<string, number>;
}> {
  const relByNpp = new Map<string, number>();
  const whipperIdStr = whipperCharacterId?.toString() ?? null;
  if (!gameStateCollection(db)) {
    return { isV7Whip: false, whipperIdStr, relByNpp };
  }
  const isV7Whip = await nppAutonomyAtLeast(db, countryId, NPP_ENGINE_LEVEL);
  if (isV7Whip && whipperCharacterId && nppRelationshipsCollection(db)) {
    const targetNppIds = nppOfficials.map((o) => o.nppId).filter((id): id is ObjectId => !!id);
    if (targetNppIds.length > 0) {
      const relDocs = await nppRelationshipsCollection(db)
        .find(
          { characterId: whipperCharacterId, nppId: { $in: targetNppIds } },
          { projection: { nppId: 1, relationshipScore: 1 } }
        )
        .toArray();
      for (const doc of relDocs) {
        relByNpp.set(doc.nppId.toString(), doc.relationshipScore ?? 0);
      }
    }
  }
  return { isV7Whip, whipperIdStr, relByNpp };
}

/**
 * Local-bill sibling to `applyWhipVotesToBill`. Keeps state / regional hard
 * whips as immediate hidden-roll directives while soft whips remain advisory
 * pressure that the turn-time local resolver will consume later.
 */
export async function applyWhipVotesToStateBill(
  db: Db,
  bill: StateBill,
  direction: "for" | "against",
  nppOfficials: ElectedOfficial[],
  nppMap: Map<string, NPP>,
  resolverCtx: ApplyBillWhipResolverContext,
  mode: NppWhipMode = "hard",
  statecraftBonus = 0
): Promise<ApplyWhipResult> {
  if (mode === "soft") {
    return { fellInLine: 0, ignored: 0 };
  }

  const isOverride = bill.status === "veto_override";
  const existingVotes = isOverride ? (bill.overrideVotes ?? {}) : (bill.votes ?? {});

  const whipDirective = { direction, mode };
  const cabinetDiscipline = await loadCabinetDiscipline(db, undefined, resolverCtx.currentTurn);
  const voteUpdates: Record<string, "for" | "against" | "abstain"> = {};
  let incFor = 0;
  let incAgainst = 0;
  let incAbstain = 0;
  let fellInLine = 0;
  let ignored = 0;
  let decFor = 0;
  let decAgainst = 0;
  let decAbstain = 0;
  const predictionOps: Array<{
    nppId: ObjectId;
    forces: { ideology: number; whip: number; district: number; donors: number };
    donorsLabel: string;
    verdict: "for" | "against" | "abstain";
    resolvedVote: "for" | "against" | "abstain";
  }> = [];

  const billCountry = (bill.countryId ?? "US") as CountryId;
  const { isV7Whip, whipperIdStr, relByNpp } = await loadV7WhipTrustSetup(
    db,
    billCountry,
    resolverCtx.whipperCharacterId,
    nppOfficials
  );
  const v7MemoryWrites: Array<{ nppId: ObjectId; event: NppMemoryEvent }> = [];

  const seenNppIds = new Set<string>();
  for (const official of nppOfficials) {
    if (!official.nppId) continue;
    const nppIdStr = official.nppId.toString();
    if (seenNppIds.has(nppIdStr)) continue;
    seenNppIds.add(nppIdStr);
    const nppKey = `npp_${nppIdStr}`;
    const previousVote = existingVotes[nppKey];

    if (previousVote === direction) {
      fellInLine++;
      continue;
    }

    const npp = nppMap.get(official.nppId.toString());
    if (!npp) continue;

    const homeStateDemographics = resolverCtx.stateDemographicsByState.get(npp.homeState) ?? null;
    const { forces, donorsLabel } = computeCrossPressureForces(npp, bill, {
      legislationType: resolverCtx.legislationType,
      homeStateDemographics,
      preset: resolverCtx.preset,
      districtPressureEnabled: resolverCtx.districtPressureEnabled,
      whips: {
        partyWhip: {
          ...whipDirective,
          cabinetDiscipline: cabinetDisciplineForParty(
            cabinetDiscipline,
            npp.countryId ?? "US",
            npp.party
          ),
        },
        caucusWhip: null,
      },
      weights: LOCAL_BILL_FORCE_WEIGHTS,
    });
    const rawVerdict = verdictFromForces(forces);
    const whipTrust = isV7Whip
      ? computeWhipTrustContext({
          npp,
          whipDirection: direction,
          ideologyForce: forces.ideology,
          districtForce: forces.district,
          whipperRelationshipScore: whipperIdStr ? (relByNpp.get(nppIdStr) ?? 0) : null,
          whipperCharacterId: whipperIdStr,
          currentTurn: resolverCtx.currentTurn,
        })
      : null;
    if (whipTrust) {
      forces.whip = Math.max(
        -100,
        Math.min(100, Math.round(forces.whip * whipTrust.crossPressureTrustMultiplier))
      );
    }
    const whipSuccess = resolveNppWhipSuccess(
      npp,
      mode,
      statecraftBonus,
      whipTrust
        ? {
            trustAdjustment: whipTrust.immediateWhipAdjustment,
            minChance: V7_WHIP_MIN_SUCCESS_CHANCE,
          }
        : undefined
    );
    let vote: "for" | "against" | "abstain" = whipSuccess.success ? direction : rawVerdict;
    if (
      isV7Whip &&
      shouldRecordHardWhipStrain({
        mode,
        whipDirection: direction,
        ideologyForce: forces.ideology,
        districtForce: forces.district,
        resolvedVote: vote,
      })
    ) {
      v7MemoryWrites.push({
        nppId: official.nppId,
        event: buildHardWhipStrainEvent({
          whipperCharacterId: whipperIdStr,
          partyId: npp.party,
          billTitle: bill.title ?? "a bill",
          turn: resolverCtx.currentTurn,
        }),
      });
    }
    if (isOverride && vote === "abstain") {
      vote = "against";
    }

    if (previousVote === vote) {
      if (vote === direction) fellInLine++;
      else ignored++;
      continue;
    }

    if (vote === direction) fellInLine++;
    else ignored++;

    const weight = official.seatsHeld ?? 1;
    voteUpdates[nppKey] = vote;
    if (previousVote) {
      if (previousVote === "for") decFor += weight;
      else if (previousVote === "against") decAgainst += weight;
      else decAbstain += weight;
    }
    if (vote === "for") incFor += weight;
    else if (vote === "against") incAgainst += weight;
    else incAbstain += weight;

    predictionOps.push({
      nppId: official.nppId,
      forces,
      donorsLabel,
      verdict: rawVerdict,
      resolvedVote: vote,
    });
  }

  if (Object.keys(voteUpdates).length === 0) {
    return { fellInLine, ignored };
  }

  const setFields: Record<string, unknown> = { updatedAt: new Date() };
  for (const [key, value] of Object.entries(voteUpdates)) {
    const voteField = isOverride ? "overrideVotes" : "votes";
    setFields[`${voteField}.${key}`] = value;
  }

  const incFields: Record<string, number> = {};
  if (isOverride) {
    incFields.overrideVotesFor = incFor - decFor;
    incFields.overrideVotesAgainst = incAgainst - decAgainst;
  } else {
    incFields.votesFor = incFor - decFor;
    incFields.votesAgainst = incAgainst - decAgainst;
    incFields.votesAbstain = incAbstain - decAbstain;
  }

  await stateBillsCollection(db).updateOne(
    { _id: bill._id, status: bill.status },
    { $set: setFields, $inc: incFields }
  );

  if (predictionOps.length > 0) {
    const now = new Date();
    await nppVotePredictionsCollection(db).bulkWrite(
      predictionOps.map((op) => ({
        updateOne: {
          filter: { nppId: op.nppId, stateBillId: bill._id },
          update: {
            $set: {
              computedAtTurn: resolverCtx.currentTurn,
              forces: op.forces,
              donorsLabel: op.donorsLabel,
              verdict: op.verdict,
              resolvedVote: op.resolvedVote,
              updatedAt: now,
            },
            $setOnInsert: {
              nppId: op.nppId,
              stateBillId: bill._id,
              createdAt: now,
            },
          },
          upsert: true,
        },
      }))
    );
  }

  if (v7MemoryWrites.length > 0 && nppsCollection(db)) {
    const now = new Date();
    await nppsCollection(db).bulkWrite(
      v7MemoryWrites.map((entry) => ({
        updateOne: {
          filter: { _id: entry.nppId },
          update: {
            $push: {
              politicalMemory: {
                $each: [entry.event],
                $slice: -NPP_MEMORY_MAX_EVENTS,
              },
            },
            $set: { updatedAt: now },
          },
        },
      })),
      { ordered: false }
    );
  }

  return { fellInLine, ignored };
}

/**
 * Cast votes for NPPs who haven't voted yet on a leadership nomination
 * (speaker, house leadership, or senate leadership).
 *
 * Leadership whips use the same hidden loyalty/stubbornness roll as bill
 * whips. On failure, the NPP defaults to their best same-party / same-state
 * leadership fit rather than being left unvoted.
 * Leadership elections increment votesFor by each official's seatsHeld.
 * Vote key format: `npp_${nppId}`. The whip's candidacyId determines
 * which nomination to vote for.
 */
export async function applyWhipVotesToLeadership(
  db: Db,
  candidacyId: ObjectId,
  nominationCollection: string,
  nppOfficials: ElectedOfficial[],
  nppMap: Map<string, NPP>,
  mode: NppWhipMode = "hard",
  statecraftBonus = 0
): Promise<ApplyWhipResult> {
  return withSessionDb(db, (db) =>
    settleWhipVotesToLeadership(
      db,
      candidacyId,
      nominationCollection,
      nppOfficials,
      nppMap,
      mode,
      statecraftBonus
    )
  );
}

async function settleWhipVotesToLeadership(
  db: Db,
  candidacyId: ObjectId,
  nominationCollection: string,
  nppOfficials: ElectedOfficial[],
  nppMap: Map<string, NPP>,
  mode: NppWhipMode = "hard",
  statecraftBonus = 0
): Promise<ApplyWhipResult> {
  // Fetch active nominations for re-vote handling. House/Senate leadership
  // nominations share one collection across roles — scope to the target's role
  // so whipping Majority Whip cannot steal Pro Tempore / Majority Leader votes
  //. Speaker nominations have no role and stay election-wide.
  const openNominations = await db
    .collection<SpeakerNomination>(nominationCollection)
    .find({ status: { $in: ["open", "voting"] } })
    .toArray();

  const targetNomination = openNominations.find((n) => n._id.equals(candidacyId));
  if (!targetNomination) return { fellInLine: 0, ignored: 0 };

  const targetRole = (targetNomination as SpeakerNomination & { role?: string }).role;
  const raceNominations =
    typeof targetRole === "string"
      ? openNominations.filter(
          (n) => (n as SpeakerNomination & { role?: string }).role === targetRole
        )
      : openNominations;

  let fellInLine = 0;
  let ignored = 0;
  const now = new Date();
  const intents: LeadershipVoteIntent[] = [];

  for (const official of nppOfficials) {
    if (!official.nppId) continue;

    const nppKey = `npp_${official.nppId.toString()}`;

    // Already voted for this candidate — skip
    if (targetNomination.votes?.[nppKey]) {
      fellInLine++;
      continue;
    }

    // Leadership votes (speaker / party leadership elections) are binding under
    // a hard whip: NPPs always follow the leadership directive and cannot defy
    // it. Only bill whips allow defiance. Soft leadership whips remain advisory
    // and keep the probabilistic compliance gate (Phase 9 / §11.1): NPPs at or
    // above the threshold "fall in line"; below it they fall back to their best
    // same-party / same-state fit.
    const npp = nppMap.get(official.nppId.toString());
    if (!npp) continue;
    const obeysWhip = mode === "hard" || resolveNppWhipSuccess(npp, mode, statecraftBonus).success;
    if (!obeysWhip) {
      const fallbackNomination = pickFallbackLeadershipNomination(npp, raceNominations);
      if (!fallbackNomination) {
        ignored++;
        continue;
      }

      intents.push({
        voterKey: nppKey,
        nominationId: fallbackNomination._id,
        seatWeight: official.seatsHeld ?? 1,
      });

      ignored++;
      continue;
    }

    intents.push({
      voterKey: nppKey,
      nominationId: candidacyId,
      seatWeight: official.seatsHeld ?? 1,
    });

    fellInLine++;
  }

  await castLeadershipVoteBatch(db, nominationCollection, intents, now);
  return { fellInLine, ignored };
}

/**
 * Cast votes for NPPs who haven't voted yet on a PM appointment vote or
 * no-confidence motion. These use the new pmAppointmentVotes /
 * noConfidenceVotes collections with `votes` field and "aye"/"nay" values.
 *
 * Whip direction "for" → "aye", "against" → "nay".
 * NPPs get a hidden loyalty/stubbornness whip roll first; if they resist,
 * they fall back to their normal government-position heuristic.
 */
export async function applyWhipVotesToGovernmentVote(
  db: Db,
  voteId: ObjectId,
  targetType: "pmAppointmentVote" | "noConfidenceVote",
  direction: "for" | "against",
  nppOfficials: ElectedOfficial[],
  nppMap: Map<string, NPP>,
  mode: NppWhipMode = "hard",
  statecraftBonus = 0
): Promise<ApplyWhipResult> {
  // Load the vote document from the correct collection — kept separate for TypeScript to narrow types
  const voteDoc =
    targetType === "pmAppointmentVote"
      ? await getPMAppointmentVotesCollection(db).findOne({ _id: voteId })
      : await getNoConfidenceVotesCollection(db).findOne({ _id: voteId });

  if (!voteDoc || voteDoc.status !== "active") return { fellInLine: 0, ignored: 0 };

  const governmentFormation =
    targetType === "noConfidenceVote"
      ? await getGovernmentFormationsCollection(db).findOne({ _id: voteDoc.countryId })
      : null;

  const voteChoice: "aye" | "nay" = direction === "for" ? "aye" : "nay";
  const votes = voteDoc.votes ?? {};

  let fellInLine = 0;
  let ignored = 0;
  let incFor = 0;
  let incAgainst = 0;
  let decFor = 0;
  let decAgainst = 0;
  const setFields: Record<string, unknown> = { updatedAt: new Date() };

  const seenNppIds = new Set<string>();
  for (const official of nppOfficials) {
    if (!official.nppId) continue;
    const nppIdStr = official.nppId.toString();
    if (seenNppIds.has(nppIdStr)) continue;
    seenNppIds.add(nppIdStr);

    const nppKey = `npp_${nppIdStr}`;
    const previousVote = votes[nppKey] as "aye" | "nay" | undefined;

    // Already voting in the whip direction
    if (previousVote === voteChoice) {
      fellInLine++;
      continue;
    }

    // Government votes (PM appointment / no-confidence) are binding under a hard
    // whip: NPPs always follow the leadership directive — no defiance. Only bill
    // whips allow defiance. Soft government whips remain advisory and keep the
    // probabilistic compliance gate (Phase 9 / §11.1): below-threshold NPPs
    // ignore the directive and fall back to their government-position heuristic.
    const npp = nppMap.get(official.nppId.toString());
    let pmFallbackContext:
      { nomineePartyId?: string | null; coalitionPartyIds?: string[] | null } | undefined;
    if (targetType === "pmAppointmentVote") {
      const pmVoteDoc = voteDoc as {
        nomineePartyId?: string | null;
        coalitionPartyIds?: string[] | null;
      };
      pmFallbackContext = {
        nomineePartyId: pmVoteDoc.nomineePartyId,
        coalitionPartyIds: pmVoteDoc.coalitionPartyIds,
      };
    }
    const resolvedVote =
      mode !== "hard" && npp && !resolveNppWhipSuccess(npp, mode, statecraftBonus).success
        ? pickFallbackGovernmentVote(targetType, pmFallbackContext, npp, governmentFormation)
        : voteChoice;

    if (previousVote === resolvedVote) {
      if (resolvedVote === voteChoice) fellInLine++;
      else ignored++;
      continue;
    }

    const weight = official.seatsHeld ?? 1;
    setFields[`votes.${nppKey}`] = resolvedVote;

    // Subtract old vote tally if overriding
    if (previousVote) {
      if (previousVote === "aye") decFor += weight;
      else decAgainst += weight;
    }

    if (resolvedVote === "aye") incFor += weight;
    else incAgainst += weight;

    if (resolvedVote === voteChoice) fellInLine++;
    else ignored++;
  }

  const changed = Object.keys(setFields).length > 1; // more than just updatedAt
  if (changed) {
    const incFields: Record<string, number> = {};
    const netFor = incFor - decFor;
    const netAgainst = incAgainst - decAgainst;
    if (netFor !== 0) incFields.votesFor = netFor;
    if (netAgainst !== 0) incFields.votesAgainst = netAgainst;

    const updateOp = {
      $set: setFields,
      ...(Object.keys(incFields).length > 0 ? { $inc: incFields } : {}),
    };
    // Update the correct collection — kept separate for TypeScript to narrow types
    if (targetType === "pmAppointmentVote") {
      await getPMAppointmentVotesCollection(db).updateOne({ _id: voteId }, updateOp);
    } else {
      await getNoConfidenceVotesCollection(db).updateOne({ _id: voteId }, updateOp);
    }
  }

  return { fellInLine, ignored };
}

/**
 * Casts NPP votes on an open vacate motion. Whip direction "for" means
 * vacate, matching ballot values, so no translation is needed. Overwrites
 * existing ballots (a whip must be able to move auto-cast votes); no tally
 * fields are cached, so there is no bookkeeping to keep in step. Hard whips
 * bind; soft whips use the probabilistic compliance gate and fall back to
 * the bloc's vacate heuristic.
 */
export async function applyWhipVotesToVacateMotion(
  db: Db,
  direction: "for" | "against",
  nppOfficials: ElectedOfficial[],
  nppMap: Map<string, NPP>,
  mode: NppWhipMode = "hard",
  statecraftBonus = 0
): Promise<ApplyWhipResult> {
  const motions = speakerVacateMotionsCollection(db);
  const motion = await motions.findOne({ _id: "current" });
  if (!motion || motion.status !== "voting") return { fellInLine: 0, ignored: 0 };

  const votes = motion.votes ?? {};
  // Only a soft whip can fall back to the bloc's own heuristic, and only the
  // heuristic needs the Speaker's party/stance, so a hard whip skips the three
  // reads entirely.
  const speakerContext = mode === "hard" ? null : await loadVacateSpeakerContext(db, motion);

  let fellInLine = 0;
  let ignored = 0;
  const setFields: Record<string, unknown> = { updatedAt: new Date() };

  const seenNppIds = new Set<string>();
  for (const official of nppOfficials) {
    if (!official.nppId) continue;
    const nppIdStr = official.nppId.toString();
    if (seenNppIds.has(nppIdStr)) continue;
    seenNppIds.add(nppIdStr);

    const nppKey = `npp_${nppIdStr}`;
    const previousVote = votes[nppKey];
    const npp = nppMap.get(nppIdStr);

    const resolvedVote =
      speakerContext && npp && !resolveNppWhipSuccess(npp, mode, statecraftBonus).success
        ? nppVacateMotionVote({
            nppParty: npp.party,
            nppStance: nppStance(npp),
            speakerParty: speakerContext.speakerParty,
            speakerStance: speakerContext.speakerStance,
            majorPartyIds: speakerContext.majorPartyIds,
            rng: Math.random,
          })
        : direction;

    if (previousVote === resolvedVote) {
      if (resolvedVote === direction) fellInLine++;
      else ignored++;
      continue;
    }

    setFields[`votes.${nppKey}`] = resolvedVote;
    if (resolvedVote === direction) fellInLine++;
    else ignored++;
  }

  if (Object.keys(setFields).length > 1) {
    await motions.updateOne({ _id: "current", status: "voting" }, { $set: setFields });
  }

  return { fellInLine, ignored };
}

/**
 * Cast votes for NPPs on an open impeachment, at whichever stage it is in.
 *
 * Whip "for" means remove ("aye"), "against" means acquit ("nay"). Whip never
 * directs "abstain".
 *
 * This OVERWRITES an existing NPP ballot: every bloc already has a graded vote
 * from processImpeachmentLifecycle, so skip-if-voted would make the whip a
 * near no-op. Cached *VotesFor/Against/Abstain counters are display-only
 * (resolution recomputes via tallyImpeachmentChamber) but kept in step.
 *
 * Hard whips are binding. Soft whips keep the probabilistic compliance gate and
 * fall back to the bloc's own impeachment heuristic on resistance.
 */
export async function applyWhipVotesToImpeachment(
  db: Db,
  impeachmentId: ObjectId,
  direction: "for" | "against",
  nppOfficials: ElectedOfficial[],
  nppMap: Map<string, NPP>,
  mode: NppWhipMode = "hard",
  statecraftBonus = 0
): Promise<ApplyWhipResult> {
  const impeachments = impeachmentsCollection(db);
  const impeachment = await impeachments.findOne({ _id: impeachmentId });
  if (!impeachment || (impeachment.stage !== "house" && impeachment.stage !== "senate")) {
    return { fellInLine: 0, ignored: 0 };
  }

  const stage = impeachment.stage;
  const voteField = stage === "house" ? "houseVotes" : "senateVotes";
  const forField = stage === "house" ? "houseVotesFor" : "senateVotesFor";
  const againstField = stage === "house" ? "houseVotesAgainst" : "senateVotesAgainst";
  const abstainField = stage === "house" ? "houseVotesAbstain" : "senateVotesAbstain";

  const voteChoice: ImpeachmentVoteValue = direction === "for" ? "aye" : "nay";
  const votes = impeachment[voteField] ?? {};

  // Only the soft-whip fallback needs the ideology signal, so a hard whip skips
  // loading the target's party and stance entirely.
  const fallbackContext =
    mode === "hard" ? null : await loadImpeachmentFallbackContext(db, impeachment);

  let fellInLine = 0;
  let ignored = 0;
  const setFields: Record<string, unknown> = { updatedAt: new Date() };
  const deltas: Record<ImpeachmentVoteValue, number> = { aye: 0, nay: 0, abstain: 0 };

  const seenNppIds = new Set<string>();
  for (const official of nppOfficials) {
    if (!official.nppId) continue;
    const nppIdStr = official.nppId.toString();
    if (seenNppIds.has(nppIdStr)) continue;
    seenNppIds.add(nppIdStr);

    const nppKey = `npp_${nppIdStr}`;
    const previousVote = votes[nppKey];
    const npp = nppMap.get(nppIdStr);

    const resolvedVote: ImpeachmentVoteValue =
      fallbackContext && npp && !resolveNppWhipSuccess(npp, mode, statecraftBonus).success
        ? nppImpeachmentVote({
            nppParty: npp.party,
            nppStance: npp.policies,
            targetParty: fallbackContext.targetParty,
            targetStance: fallbackContext.targetStance,
            majorPartyIds: fallbackContext.majorPartyIds,
            rng: Math.random,
          })
        : voteChoice;

    if (previousVote === resolvedVote) {
      if (resolvedVote === voteChoice) fellInLine++;
      else ignored++;
      continue;
    }

    const weight = official.seatsHeld ?? 1;
    setFields[`${voteField}.${nppKey}`] = resolvedVote;
    if (previousVote) deltas[previousVote] -= weight;
    deltas[resolvedVote] += weight;

    if (resolvedVote === voteChoice) fellInLine++;
    else ignored++;
  }

  if (Object.keys(setFields).length > 1) {
    const incFields: Record<string, number> = {};
    if (deltas.aye !== 0) incFields[forField] = deltas.aye;
    if (deltas.nay !== 0) incFields[againstField] = deltas.nay;
    if (deltas.abstain !== 0) incFields[abstainField] = deltas.abstain;

    await impeachments.updateOne(
      { _id: impeachmentId, stage },
      {
        $set: setFields,
        ...(Object.keys(incFields).length > 0 ? { $inc: incFields } : {}),
      }
    );
  }

  return { fellInLine, ignored };
}

/**
 * Apply NPP Senate confirmation whips to cabinet or Supreme Court nominations.
 *
 * Hard nomination whips are binding; soft whips use the existing compliance
 * roll and nomination party preference on resistance.
 * Uses seat weights. Vote key format: `npp_${nppId}`.
 */
export async function applyWhipVotesToCabinet(
  db: Db,
  nominationId: ObjectId,
  direction: "for" | "against",
  nppOfficials: ElectedOfficial[],
  nppMap: Map<string, NPP>,
  mode: NppWhipMode = "hard",
  statecraftBonus = 0,
  collectionName: "cabinetNominations" | "scotusNominations" = "cabinetNominations"
): Promise<ApplyWhipResult> {
  const nomination = await db
    .collection<Pick<CabinetNomination, "_id" | "status" | "votes" | "nomineeParty">>(
      collectionName
    )
    .findOne({ _id: nominationId });
  if (!nomination || nomination.status !== "active") return { fellInLine: 0, ignored: 0 };

  const existingVotes = nomination.votes ?? {};
  const voteValue: "for" | "against" = direction;

  let fellInLine = 0;
  let ignored = 0;
  let incFor = 0;
  let incAgainst = 0;
  let incAbstain = 0;
  let decFor = 0;
  let decAgainst = 0;
  let decAbstain = 0;
  const setFields: Record<string, unknown> = { updatedAt: new Date() };

  const seenNppIds = new Set<string>();
  for (const official of nppOfficials) {
    if (!official.nppId) continue;
    const nppIdStr = official.nppId.toString();
    if (seenNppIds.has(nppIdStr)) continue;
    seenNppIds.add(nppIdStr);

    const nppKey = `npp_${nppIdStr}`;
    const previousVote = existingVotes[nppKey] as "for" | "against" | "abstain" | undefined;

    // Already voting in the whip direction
    if (previousVote === direction) {
      fellInLine++;
      continue;
    }

    // Cabinet votes are binding under a hard whip: NPPs always follow the
    // leadership directive — no defiance. Only bill whips allow defiance. Soft
    // cabinet whips remain advisory and keep the probabilistic compliance gate
    // (Phase 9 / §11.1): below-threshold NPPs ignore the directive and fall back
    // to the normal cabinet heuristic.
    const npp = nppMap.get(official.nppId.toString());
    const resolvedVote =
      mode !== "hard" && npp && !resolveNppWhipSuccess(npp, mode, statecraftBonus).success
        ? pickFallbackCabinetVote(npp, nomination)
        : voteValue;

    if (previousVote === resolvedVote) {
      if (resolvedVote === voteValue) fellInLine++;
      else ignored++;
      continue;
    }

    const weight = official.seatsHeld ?? 1;
    setFields[`votes.${nppKey}`] = resolvedVote;

    // Subtract old vote tally if overriding
    if (previousVote) {
      if (previousVote === "for") decFor += weight;
      else if (previousVote === "against") decAgainst += weight;
      else decAbstain += weight;
    }

    if (resolvedVote === "for") incFor += weight;
    else if (resolvedVote === "against") incAgainst += weight;
    else incAbstain += weight;

    if (resolvedVote === voteValue) fellInLine++;
    else ignored++;
  }

  const changed = Object.keys(setFields).length > 1; // more than just updatedAt
  if (changed) {
    const incFields: Record<string, number> = {};
    const netFor = incFor - decFor;
    const netAgainst = incAgainst - decAgainst;
    const netAbstain = incAbstain - decAbstain;
    if (netFor !== 0) incFields.votesFor = netFor;
    if (netAgainst !== 0) incFields.votesAgainst = netAgainst;
    if (netAbstain !== 0) incFields.votesAbstain = netAbstain;

    await db
      .collection<Pick<CabinetNomination, "_id" | "status" | "votes" | "nomineeParty">>(
        collectionName
      )
      .updateOne(
        { _id: nominationId },
        { $set: setFields, ...(Object.keys(incFields).length > 0 ? { $inc: incFields } : {}) }
      );
  }

  return { fellInLine, ignored };
}
