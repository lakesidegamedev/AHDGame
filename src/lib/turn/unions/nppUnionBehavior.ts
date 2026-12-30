/**
 * Autonomous union and employer bargaining for NPP-run worlds.
 *
 * Leadership election remains NPP-specific. Every industrial-relations
 * decision after that uses the same campaign, offer, escalation, mediation,
 * settlement, and agreement services as player actions. Union dues v1
 * retired the recruitment drive this file used to run for NPP leaders, see
 * the comment above the leadership loop below.
 */
import { substepMarker } from "@/lib/observability/phaseSubsteps";
import type { AnyBulkWriteOperation, Db, ObjectId } from "mongodb";
import type { BargainingCampaign, CorporateSector, Union } from "@/lib/db/types";
import type { NPP } from "@/lib/db/types/npp";
import { getNppAutonomyLevel, nppAutonomyLevelAtLeast } from "@/lib/nppAutonomy/featureFlag";
import {
  activeCollectiveAgreementFilter,
  getBargainingMediationAvailability,
} from "@/lib/unions/bargaining";
import {
  bargainingMacroInputs,
  costOfLivingByState,
  loadBargainingLastEnded,
  openBargainingCampaignFromLiveConditions,
  type BargainingReadCache,
  persistBargainingCounters,
  persistBargainingMediationAction,
  persistBargainingSettlement,
  persistUnionBargainingEscalation,
} from "@/lib/unions/commands/bargaining";
import { STRIKE_CALL_MIN_UNIONIZATION } from "@/lib/unions/unionEconomy";
import {
  calculateNppSettlementWage,
  decideNppBargainingAction,
  industrialActionPressure,
} from "./nppBargainingPolicy";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { unionsCollection } from "@/lib/db/repositories/unions";
import { bargainingCampaignsCollection } from "@/lib/db/repositories/bargainingCampaigns";
import { collectiveAgreementsCollection } from "@/lib/db/repositories/collectiveAgreements";

/**
 * Minimum worker-weighted `unionization` (0-100) across an NPP union's scope
 * before its leader bothers opening a wage claim. Union dues v1 renamed this
 * from a `membershipPressure` proxy to the real coverage stat it always meant
 * to gate on.
 */
export const NPP_DEMAND_MIN_UNIONIZATION = 15;
export const NPP_DEMAND_PREMIUM = 0.12;
export const NPP_DEMAND_CEILING = 1.5;
export const NPP_CAMPAIGN_OPEN_LIMIT_PER_TURN = 24;
export interface NppUnionBehaviorResult {
  leadersElected: number;
  campaignsOpened: number;
  counteroffersMade: number;
  agreementsSettled: number;
  disputesEscalated: number;
  mediationsRequested: number;
  mediationResponses: number;
}

const EMPTY: NppUnionBehaviorResult = {
  leadersElected: 0,
  campaignsOpened: 0,
  counteroffersMade: 0,
  agreementsSettled: 0,
  disputesEscalated: 0,
  mediationsRequested: 0,
  mediationResponses: 0,
};

function pickDeterministic<T>(candidates: T[], seed: ObjectId): T {
  const hex = seed.toHexString();
  let accumulator = 0;
  for (let index = hex.length - 8; index < hex.length; index++) {
    accumulator = (accumulator * 31 + hex.charCodeAt(index)) >>> 0;
  }
  return candidates[accumulator % candidates.length];
}

function militancy(npp: Pick<NPP, "personality">): number {
  const ambition = npp.personality?.ambition ?? 50;
  const stubbornness = npp.personality?.stubbornness ?? 50;
  return Math.max(0, Math.min(1, (ambition * 0.6 + stubbornness * 0.4) / 100));
}

function weightedAverage(
  sectors: readonly CorporateSector[],
  read: (sector: CorporateSector) => number
): number {
  let weighted = 0;
  let totalWeight = 0;
  for (const sector of sectors) {
    const weight = Math.max(1, sector.workers ?? 0);
    weighted += read(sector) * weight;
    totalWeight += weight;
  }
  return totalWeight > 0 ? weighted / totalWeight : 0;
}

function campaignKey(unionId: ObjectId, employerId: ObjectId): string {
  return `${unionId.toHexString()}::${employerId.toHexString()}`;
}

function groupSectorsByScopeAndEmployer(sectors: readonly CorporateSector[]) {
  const groups = new Map<string, CorporateSector[]>();
  for (const sector of sectors) {
    const key = `${sector.countryId}::${sector.sectorType}::${sector.corporationId.toHexString()}`;
    const group = groups.get(key) ?? [];
    group.push(sector);
    groups.set(key, group);
  }
  return groups;
}

function campaignSectors(
  campaign: BargainingCampaign,
  sectorById: ReadonlyMap<string, CorporateSector>
): CorporateSector[] {
  return campaign.sectorIds
    .map((sectorId) => sectorById.get(sectorId.toHexString()))
    .filter((sector): sector is CorporateSector => sector != null);
}

export async function processNppUnionBehavior(
  db: Db,
  currentTurn: number
): Promise<NppUnionBehaviorResult> {
  const steps = substepMarker();
  const autonomy = await getNppAutonomyLevel(db);
  if (!nppAutonomyLevelAtLeast(autonomy, "v3")) return { ...EMPTY };

  const unions = await unionsCollection(db)
    .find(
      { suspended: { $ne: true } },
      {
        projection: {
          countryId: 1,
          sectorType: 1,
          ownerId: 1,
          ownerType: 1,
          demandedWageLevel: 1,
          treasury: 1,
          lastCalledStrikeTurn: 1,
        },
      }
    )
    .toArray();
  if (unions.length === 0) return { ...EMPTY };

  const result: NppUnionBehaviorResult = { ...EMPTY };
  const now = new Date();

  const led = unions.filter(
    (union): union is Union & { ownerId: ObjectId } =>
      union.ownerType === "npp" && union.ownerId != null
  );
  const vacant = unions.filter((union) => union.ownerId == null);
  const countries = [...new Set(vacant.map((union) => union.countryId))];
  const leaderIds = led.map((union) => union.ownerId);
  const leadershipNpps =
    leaderIds.length || countries.length
      ? await nppsCollection(db)
          .find(
            {
              $or: [{ _id: { $in: leaderIds } }, { countryId: { $in: countries } }],
              retiredAt: null,
            },
            { projection: { _id: 1, countryId: 1, personality: 1 } }
          )
          .toArray()
      : [];
  const leaderById = new Map(leadershipNpps.map((leader) => [leader._id.toHexString(), leader]));
  const leadershipOps: AnyBulkWriteOperation<Union>[] = [];
  if (vacant.length > 0) {
    const taken = new Set(
      unions
        .filter((union) => union.ownerType === "npp" && union.ownerId)
        .map((union) => union.ownerId!.toHexString())
    );
    const byCountry = new Map<string, NPP[]>();
    for (const candidate of leadershipNpps) {
      if (!candidate.countryId || taken.has(candidate._id.toHexString())) continue;
      const pool = byCountry.get(candidate.countryId) ?? [];
      pool.push(candidate);
      byCountry.set(candidate.countryId, pool);
    }
    for (const pool of byCountry.values()) {
      pool.sort(
        (left, right) =>
          militancy(right) - militancy(left) ||
          left._id.toHexString().localeCompare(right._id.toHexString())
      );
    }

    for (const union of [...vacant].sort((a, b) =>
      a._id.toHexString().localeCompare(b._id.toHexString())
    )) {
      const pool = byCountry.get(union.countryId);
      if (!pool?.length) continue;
      const shortlist = pool.slice(0, Math.max(1, Math.ceil(pool.length / 2)));
      const chosen = pickDeterministic(shortlist, union._id);
      pool.splice(
        pool.findIndex((candidate) => candidate._id.equals(chosen._id)),
        1
      );
      leadershipOps.push({
        updateOne: {
          filter: { _id: union._id, ownerId: null },
          update: {
            $set: {
              ownerId: chosen._id,
              ownerType: "npp",
              updatedAt: now,
              ...(union.demandedWageLevel != null && { demandedWageLevel: null }),
            },
            $unset: { pendingLeaderCharacterId: "" as const },
          },
        },
      });
      union.ownerId = chosen._id;
      union.ownerType = "npp";
      union.demandedWageLevel = null;
      led.push({ ...union, ownerId: chosen._id });
      result.leadersElected++;
    }
  }

  steps.mark("vacancyElections");
  const activeLed = led.filter((union) => {
    const leader = leaderById.get(union.ownerId.toHexString());
    if (!leader) {
      leadershipOps.push({
        updateOne: {
          filter: { _id: union._id, ownerId: union.ownerId, ownerType: "npp" },
          update: { $set: { ownerId: null, updatedAt: now }, $unset: { ownerType: "" } },
        },
      });
      return false;
    }
    if (union.demandedWageLevel != null) {
      leadershipOps.push({
        updateOne: {
          filter: { _id: union._id, ownerId: union.ownerId, ownerType: "npp" },
          update: { $set: { demandedWageLevel: null, updatedAt: now } },
        },
      });
    }
    return true;
  });
  const leadershipResult =
    leadershipOps.length > 0
      ? unionsCollection(db).bulkWrite(leadershipOps, { ordered: false })
      : null;

  steps.mark("leadershipCleanup");
  const [sectors, corporations, campaignSnapshot, activeAgreements, lastEndedAtTurn] =
    await Promise.all([
      // Union behaviour needs the employer/scope key plus the worker-weighted
      // bargaining signals below. A broad exclusion projection decodes unrelated
      // plant and market telemetry for every sector, even though this phase only
      // reads the bargaining inputs and the employer/scope key.
      corporateSectorsCollection(db)
        .find(
          {},
          {
            projection: {
              _id: 1,
              corporationId: 1,
              countryId: 1,
              sectorType: 1,
              workers: 1,
              unionization: 1,
              wageLevel: 1,
              profitMargin: 1,
              workerExpectationIndex: 1,
              stateId: 1,
            },
          }
        )
        .toArray(),
      corporationsCollection(db)
        .find({ isDefunct: { $ne: true } }, { projection: { _id: 1, ceoId: 1, ceoType: 1 } })
        .toArray(),
      bargainingCampaignsCollection(db)
        .find({ status: { $in: ["negotiating", "dispute"] } })
        .toArray(),
      collectiveAgreementsCollection(db)
        .find(activeCollectiveAgreementFilter(currentTurn), {
          projection: { unionId: 1, employerCorporationId: 1 },
        })
        .toArray(),
      loadBargainingLastEnded(
        db,
        activeLed.map((union) => union._id)
      ),
      leadershipResult,
    ]);
  const corporationById = new Map(
    corporations.map((corporation) => [corporation._id.toHexString(), corporation])
  );
  const sectorById = new Map(sectors.map((sector) => [sector._id.toHexString(), sector]));
  const sectorGroups = groupSectorsByScopeAndEmployer(sectors);
  const unavailable = new Set([
    ...campaignSnapshot.map((campaign) =>
      campaignKey(campaign.unionId, campaign.employerCorporationId)
    ),
    ...activeAgreements.map((agreement) =>
      campaignKey(agreement.unionId, agreement.employerCorporationId)
    ),
  ]);

  const openings = [];
  for (const union of [...activeLed].sort((a, b) =>
    a._id.toHexString().localeCompare(b._id.toHexString())
  )) {
    const leader = leaderById.get(union.ownerId.toHexString());
    if (!leader) continue;
    const scopeLocals = sectors.filter(
      (sector) => sector.countryId === union.countryId && sector.sectorType === union.sectorType
    );
    if (scopeLocals.length === 0) continue;
    // Union dues v1: membershipPressure retired, coverage within scope, read
    // directly off the same sectors' own `unionization`, is what "is this
    // industry organized enough to bother demanding" now means.
    const scopeAverageUnionization = weightedAverage(
      scopeLocals,
      (local) => local.unionization ?? 0
    );
    if (scopeAverageUnionization < NPP_DEMAND_MIN_UNIONIZATION) continue;
    const scopeAverageWage = weightedAverage(scopeLocals, (local) => local.wageLevel ?? 1);
    const claim =
      Math.round(
        Math.min(
          NPP_DEMAND_CEILING,
          scopeAverageWage * (1 + NPP_DEMAND_PREMIUM * (0.5 + militancy(leader)))
        ) * 100
      ) / 100;
    const candidates = [...sectorGroups.entries()]
      .filter(([key, locals]) => {
        const [countryId, sectorType, employerId] = key.split("::");
        return (
          countryId === union.countryId &&
          sectorType === union.sectorType &&
          corporationById.has(employerId) &&
          !unavailable.has(campaignKey(union._id, locals[0].corporationId)) &&
          locals.some((local) => (local.unionization ?? 0) >= STRIKE_CALL_MIN_UNIONIZATION)
        );
      })
      .map(([, locals]) => {
        const grievance = weightedAverage(locals, (local) =>
          Math.max(0, claim - (local.wageLevel ?? 1))
        );
        const workers = locals.reduce((sum, local) => sum + Math.max(0, local.workers ?? 0), 0);
        return { employerId: locals[0].corporationId, locals, claim, grievance, workers };
      })
      // An employer already paying at or above the union's claim has no raise
      // to bargain for. Opening here only creates a campaign that can never
      // move pay and floods employers with pointless counters.
      .filter((candidate) => candidate.grievance > 0)
      .sort(
        (left, right) =>
          right.grievance - left.grievance ||
          right.workers - left.workers ||
          left.employerId.toHexString().localeCompare(right.employerId.toHexString())
      );
    const candidate = candidates[0];
    if (candidate) openings.push({ union, candidate });
  }

  const bargainingReads: BargainingReadCache = new Map();
  const openingCountries = [...new Set(openings.map(({ union }) => union.countryId))];
  const [openingCostOfLiving, macroEntries] = await Promise.all([
    costOfLivingByState(
      db,
      openings.flatMap(({ candidate }) => candidate.locals)
    ),
    Promise.all(
      openingCountries.map(
        async (countryId) =>
          [`macro:${countryId}`, await bargainingMacroInputs(db, countryId)] as const
      )
    ),
  ]);
  for (const [key, macro] of macroEntries) bargainingReads.set(key, Promise.resolve(macro));

  for (const { union, candidate } of openings) {
    if (result.campaignsOpened >= NPP_CAMPAIGN_OPEN_LIMIT_PER_TURN) break;
    const opened = await openBargainingCampaignFromLiveConditions(
      db,
      union,
      candidate.employerId.toHexString(),
      {
        wageLevel: Math.round(candidate.claim * 100) / 100,
        agreementDurationTurns: 48,
        noStrikeTurns: 24,
      },
      currentTurn,
      bargainingReads,
      {
        employerKnownToExist: true,
        noActiveAgreement: true,
        lastEndedAtTurn,
        locals: candidate.locals,
        costOfLivingByState: openingCostOfLiving,
      }
    );
    if (opened.ok) result.campaignsOpened++;
  }

  steps.mark("loadAndOpenCampaigns");
  const activeLeaderUnionIds = new Set(activeLed.map((union) => union._id.toHexString()));
  const unionById = new Map(unions.map((union) => [union._id.toHexString(), union]));
  const counters: Parameters<typeof persistBargainingCounters>[1][number][] = [];
  for (const campaign of campaignSnapshot) {
    if (campaign.lastActionTurn >= currentTurn) continue;
    const union = unionById.get(campaign.unionId.toHexString());
    const employer = corporationById.get(campaign.employerCorporationId.toHexString());
    const locals = campaignSectors(campaign, sectorById);
    if (!union || !employer || locals.length === 0) continue;
    const employerWageLevel = weightedAverage(locals, (local) => local.wageLevel ?? 1);
    const employerProfitMargin = weightedAverage(locals, (local) => local.profitMargin ?? 0);
    const unionIsNpp = activeLeaderUnionIds.has(union._id.toHexString());
    const employerIsNpp = employer.ceoType === "npp" && employer.ceoId != null;

    if (campaign.mediation?.status === "pending") {
      const party =
        !campaign.mediation.unionAccepted && unionIsNpp
          ? "union"
          : !campaign.mediation.employerAccepted && employerIsNpp
            ? "employer"
            : null;
      if (!party) continue;
      const opening = campaign.offers.find((offer) => offer.proposedBy === "union");
      if (!opening) continue;
      const settlementWage = calculateNppSettlementWage({
        openingUnionWage: opening.wageLevel,
        employerWageLevel,
        unionLeverage: campaign.mandate.leverage,
        employerProfitMargin,
        actionPressure: industrialActionPressure({
          escalationLevel: campaign.escalationLevel,
          ...(campaign.escalationStartedAtTurn != null && {
            escalationStartedAtTurn: campaign.escalationStartedAtTurn,
          }),
          currentTurn,
        }),
      });
      const accepts =
        party === "union"
          ? campaign.mediation.wageLevel >= settlementWage
          : campaign.mediation.wageLevel <= settlementWage;
      const response = await persistBargainingMediationAction(
        db,
        campaign,
        party,
        accepts ? "accept_mediation" : "reject_mediation",
        currentTurn
      );
      if (response.ok) {
        result.mediationResponses++;
        if (response.campaignStatus === "settled") result.agreementsSettled++;
      }
      continue;
    }

    const responseParty =
      campaign.currentOffer.proposedBy === "union" && employerIsNpp
        ? "employer"
        : campaign.currentOffer.proposedBy === "employer" && unionIsNpp
          ? "union"
          : null;
    if (responseParty) {
      const decision = decideNppBargainingAction({
        campaign,
        party: responseParty,
        currentTurn,
        employerWageLevel,
        employerProfitMargin,
      });
      if (decision.action === "accept") {
        const accepted = await persistBargainingSettlement(
          db,
          campaign,
          responseParty,
          currentTurn
        );
        if (accepted.ok) result.agreementsSettled++;
        continue;
      }
      if (decision.action === "counter") {
        counters.push({ campaign, proposedBy: responseParty, terms: decision.terms });
        continue;
      }
    }
    if (campaign.status !== "dispute") continue;

    // Industrial action belongs to the union, not to whichever side authored
    // the current offer. This keeps an NPP union active after a player CEO makes
    // a direct hardline rejection with no employer counteroffer.
    const disputeParty = unionIsNpp ? "union" : employerIsNpp ? "employer" : null;
    if (!disputeParty) continue;

    const mediationAvailability = getBargainingMediationAvailability(campaign, currentTurn);
    if (mediationAvailability.available) {
      const requested = await persistBargainingMediationAction(
        db,
        campaign,
        disputeParty,
        "request_mediation",
        currentTurn
      );
      if (requested.ok) result.mediationsRequested++;
    } else if (disputeParty === "union") {
      const escalated = await persistUnionBargainingEscalation(
        db,
        union,
        campaign,
        currentTurn,
        bargainingReads
      );
      if (escalated.ok) result.disputesEscalated++;
    }
  }

  result.counteroffersMade = await persistBargainingCounters(db, counters, currentTurn);
  steps.mark("campaignResponses");
  return result;
}
