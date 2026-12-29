import type { Db, ObjectId } from "mongodb";
import { getNationalBudgetId } from "@/lib/bonds/sovereign";
import { NATIONAL_TERMINAL_STATUSES } from "@/lib/congress/billProposalLimits";
import type { CountryId } from "@/lib/constants/countries";
import { loadRuntimeCountryOffices } from "@/lib/countries/runtimeOffices";
import { getFiscalCalendarConfig } from "@/lib/countrySystems/fiscalCalendar";
import { officialsCountryScope } from "@/lib/db/electedOfficialScope";
import { billsCollection } from "@/lib/db/repositories/bills";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import type { Bill } from "@/lib/db/types";
import { getGameStateCore } from "@/lib/gameState";
import { isVotingDeadlinePassed } from "@/lib/legislature/billVotingWindow";
import { getOfficeTypeForChamber } from "@/lib/legislature/chamberOfficeType";
import { checkOmnibusFloorAmendmentAuthority } from "./amendments";
import { resolveAppropriationsStartTurn } from "./runtimeFlag";
import { resolveNationalElectionCycle } from "./delegation";
import { supplyDocketUrl } from "./docketView";
import { supplyStatus, type SupplyState } from "./rules";
import { resolveNationalBudgetProfile, usesNationalOmnibus } from "./rules/countryBudgetProfile";
import {
  MAX_OMNIBUS_PING_PONG_ROUNDS,
  activeOmnibusAmendmentChamber,
  buildSupplyExpirationSummary,
  hasAmendedCurrentChamberRound,
  isNationalOmnibusBill,
  type SupplyExpirationSummary,
} from "./rules/amendments";

export async function loadNationalSupplyExpirationSummary(
  db: Db,
  countryId: CountryId,
  currentTurnOverride?: number,
  presetOverride?: string
): Promise<SupplyExpirationSummary | null> {
  const startTurn = await resolveAppropriationsStartTurn(db);
  if (startTurn === null || !usesNationalOmnibus({ countryId })) return null;
  const [world, budget, activeBill, cycle] = await Promise.all([
    currentTurnOverride === undefined || presetOverride === undefined ? getGameStateCore(db) : null,
    federalBudgetCollection<{ _id: string; legislativeSupply?: SupplyState }>(db).findOne(
      { _id: getNationalBudgetId(countryId) },
      { projection: { legislativeSupply: 1 } }
    ),
    billsCollection(db).findOne(
      {
        ...officialsCountryScope(countryId),
        category: "appropriations",
        "supplyPlan.kind": "omnibus",
        status: { $nin: NATIONAL_TERMINAL_STATUSES },
      },
      {
        projection: {
          _id: 1,
          title: 1,
          status: 1,
          currentChamber: 1,
          amendmentRevision: 1,
          pingPongRound: 1,
        },
        sort: { proposedAt: -1 },
      }
    ),
    resolveNationalElectionCycle(db, countryId, presetOverride),
  ]);
  const { profile } = cycle;
  const currentTurn = currentTurnOverride ?? world?.currentTurn ?? 0;
  const anchor = budget?.legislativeSupply?.presidentialAnchorTurn ?? cycle.anchorTurn;
  const cycleTurns = budget?.legislativeSupply?.electionCycleTurns ?? cycle.cycleTurns;
  const fiscalStart = getFiscalCalendarConfig(countryId).startTurnInYear;
  const live = supplyStatus(
    budget?.legislativeSupply,
    currentTurn,
    startTurn,
    fiscalStart,
    undefined,
    anchor,
    cycleTurns
  );
  const activeChamber = activeBill?.currentChamber ?? null;
  const activeChamberLabel =
    activeChamber === profile.originChamberKey
      ? profile.originChamberShortName
      : profile.upperChamberKey && activeChamber === profile.upperChamberKey
        ? (profile.upperChamberShortName ?? profile.upperChamberName ?? activeChamber)
        : activeChamber;

  return buildSupplyExpirationSummary({
    countryId,
    docketUrl: supplyDocketUrl(countryId),
    carryForwardOnLapse: budget?.legislativeSupply?.carryForwardOnLapse,
    scopeAdjective: profile.cosmetic.scopeAdjective,
    measureLabel: profile.cosmetic.measureLabel,
    legislatureName: profile.legislatureName,
    executiveTitle: profile.executiveTitle,
    status: live.status,
    currentTurn,
    fundedThrough: live.fundedThrough,
    activeOmnibus: activeBill
      ? {
          billId: activeBill._id.toString(),
          title: activeBill.title,
          chamber: activeChamber,
          chamberLabel: activeChamberLabel,
          amendmentRevision: activeBill.amendmentRevision ?? 0,
          pingPongRound: activeBill.pingPongRound ?? 0,
        }
      : null,
  });
}

export async function loadUsSupplyExpirationSummary(
  db: Db,
  currentTurnOverride?: number
): Promise<SupplyExpirationSummary | null> {
  return loadNationalSupplyExpirationSummary(db, "US", currentTurnOverride);
}

export async function resolveOmnibusBillDetailExtras(
  db: Db,
  bill: Bill,
  countryId: CountryId,
  viewerCharacterId: ObjectId | null,
  isAdmin = false
): Promise<{
  canAmendOmnibus: boolean;
  amendOmnibusBlockedReason: string | null;
  supplyExpiration: SupplyExpirationSummary | null;
}> {
  if (!usesNationalOmnibus({ countryId }) || !isNationalOmnibusBill(bill)) {
    return { canAmendOmnibus: false, amendOmnibusBlockedReason: null, supplyExpiration: null };
  }
  const world = await getGameStateCore(db);
  const preset = world?.preset;
  const { config } = await loadRuntimeCountryOffices(db, countryId, preset);
  const profile = resolveNationalBudgetProfile(countryId, config);
  const layout = {
    lowerChamberKey: profile.originChamberKey,
    upperChamberKey: profile.upperChamberKey,
  };
  const chamber = activeOmnibusAmendmentChamber(bill, layout);
  const [supplyExpiration, viewerChar] = await Promise.all([
    loadNationalSupplyExpirationSummary(db, countryId, world?.currentTurn, preset),
    viewerCharacterId
      ? charactersCollection(db).findOne({ _id: viewerCharacterId }, { projection: { party: 1 } })
      : Promise.resolve(null),
  ]);
  if (!chamber) {
    return { canAmendOmnibus: false, amendOmnibusBlockedReason: null, supplyExpiration };
  }
  const chamberOfficeType = getOfficeTypeForChamber(countryId, chamber, preset, config);
  const authority = await checkOmnibusFloorAmendmentAuthority(db, {
    countryId,
    profile,
    chamber,
    chamberOfficeType,
    characterId: viewerCharacterId,
    characterParty: viewerChar?.party ?? null,
    isAdmin,
    preset,
    fence: false,
  });
  if (!authority.authorized) {
    return { canAmendOmnibus: false, amendOmnibusBlockedReason: null, supplyExpiration };
  }
  const currentTurn = supplyExpiration?.currentTurn ?? world?.currentTurn ?? 0;
  const isLower = chamber === profile.originChamberKey;
  const endsAt = isLower ? bill.votingEndsAt : bill.otherChamberVotingEndsAt;
  const endsOnTurn = isLower ? bill.votingEndsOnTurn : bill.otherChamberVotingEndsOnTurn;
  if (isVotingDeadlinePassed(endsAt, new Date(), endsOnTurn, currentTurn)) {
    return {
      canAmendOmnibus: false,
      amendOmnibusBlockedReason: "Voting has closed in this chamber.",
      supplyExpiration,
    };
  }
  if ((bill.pingPongRound ?? 0) >= MAX_OMNIBUS_PING_PONG_ROUNDS) {
    return {
      canAmendOmnibus: false,
      amendOmnibusBlockedReason: `Maximum ${MAX_OMNIBUS_PING_PONG_ROUNDS} amendment rounds reached.`,
      supplyExpiration,
    };
  }
  const chamberLabel = isLower
    ? profile.originChamberShortName
    : (profile.upperChamberShortName ?? chamber);
  if (hasAmendedCurrentChamberRound(bill, layout)) {
    return {
      canAmendOmnibus: false,
      amendOmnibusBlockedReason: `Already amended in the ${chamberLabel} during this floor vote.`,
      supplyExpiration,
    };
  }
  return { canAmendOmnibus: true, amendOmnibusBlockedReason: null, supplyExpiration };
}
