/**
 * NPP extraction prospecting (prospectingEnabled).
 *
 * Player extraction CEOs launch geological surveys; NPP miners never did, so
 * 1953 extractables stay short while idle deposits sit unsurveyed. Cash-rich
 * private NPP miners on a stagger slot launch one survey per turn against the
 * resource their strategy actually produces in that state, through the same
 * `launchCorpProspect` command a player uses (cost, cap, ledger).
 */

import { boundSession } from "@/lib/db/sessionDb";
import { runInLanes } from "@/lib/turn/settlementLanes";
import type { Db } from "mongodb";
import type { CorporateSector } from "@/lib/db/types";
import type { CommodityPrice } from "@/lib/db/types/commodityPrice";
import type { ExtractableResource } from "@/lib/constants/commodities";
import { EXTRACTABLE_RESOURCES } from "@/lib/constants/commodities";
import { SECTOR_STRATEGIES } from "@/lib/constants/sectorStrategies";
import { getExtractionStrategyResources } from "@/lib/corporations/extractionStrategyAvailability";
import { launchCorpProspect } from "@/lib/extraction/commands/launchCorpProspect";
import { getStateResourceCapacityCollection } from "@/lib/db/collections/stateResourceCapacity";
import { isStateOwned } from "@/lib/nationalization/nationalCorporation";
import { glutStaggerEligible, glutStaggerFilter } from "@/lib/turn/npp/cohort";
import { operatorPermissionsFor } from "@/lib/turn/npp/operatorPermissions";
import { operatorMay } from "@/lib/corporations/rules/operatorPolicy";
import { getNppCashFloorAnchor } from "@/lib/turn/npp/nppCashReserve";
import { prospectCostAnchor } from "@/lib/constants/prospecting";
import {
  anchorToCorpCapital,
  resolveCorpLiquidCurrencyCode,
} from "@/lib/currency/corporationCapital";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { exchangeRatesCollection } from "@/lib/db/repositories/exchangeRates";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { commodityPricesCollection } from "@/lib/db/repositories/commodityPrices";
import { prospectingSurveysCollection } from "@/lib/db/repositories/prospectingSurveys";
import type { LawLevers } from "@/lib/resetLegislation/rules/lawLevers";
import { resolveProspectCostMult } from "@/lib/turn/corporation/lawLeverLookups";

/** Price ratio at or above this: the resource is short enough to survey. */
export const NPP_PROSPECT_SHORTAGE_RATIO = 1.15;
/** Never spend a survey that would drop the corp through this share of cash. */
export const NPP_PROSPECT_CASH_SHARE = 0.25;
/** Max concurrent active surveys per (state, resource) before NPP miners skip it. */
const NPP_PROSPECT_MAX_ACTIVE_PER_DEPOSIT = 3;
/** Minimum global demand/supply ratio for NPP prospecting (skips clear surpluses). */
const NPP_PROSPECT_MIN_DEMAND_SUPPLY_RATIO = 0.92;

export type NppProspectPick = {
  corpId: string;
  stateId: string;
  countryId?: string | null;
  resource: ExtractableResource;
};

export function pickNppProspect(args: {
  corpId: string;
  cashLocal: number;
  cashFloorLocal?: number;
  fxRate: number;
  currencyCode: string | undefined;
  sectors: Array<{
    sectorType: string;
    stateId: string;
    countryId?: string | null;
    mothballed?: boolean | null;
    strategyId?: string | null;
  }>;
  priceRatioOf: (resource: ExtractableResource) => number | null;
  priorSuccessCountOf: (stateId: string, resource: ExtractableResource) => number;
  hasDeposit: (
    stateId: string,
    resource: ExtractableResource,
    countryId?: string | null
  ) => boolean;
  /** Optional global demand/supply ratio per resource; clear surpluses (< 0.92) are skipped. */
  demandSupplyRatioOf?: (resource: ExtractableResource) => number | null;
  /** Optional concurrent active survey count for this (state, resource). */
  activeSurveyCountOf?: (
    stateId: string,
    resource: ExtractableResource,
    countryId?: string | null
  ) => number;
  /** Optional L75 prospecting cost multiplier for this (state, country); defaults to 1. */
  prospectCostMultOf?: (stateId: string, countryId?: string | null) => number;
}): NppProspectPick | null {
  if (!(args.cashLocal > 0)) return null;
  type Candidate = {
    stateId: string;
    countryId?: string | null;
    resource: ExtractableResource;
    score: number;
    costLocal: number;
  };
  let best: Candidate | null = null;
  for (const s of args.sectors) {
    if (s.sectorType !== "extraction") continue;
    if (s.mothballed === true) continue;
    const strategy =
      SECTOR_STRATEGIES.extraction.find((st) => st.id === (s.strategyId ?? "standard")) ??
      SECTOR_STRATEGIES.extraction[0];
    const resources = getExtractionStrategyResources(strategy);
    const list = resources.length > 0 ? resources : [...EXTRACTABLE_RESOURCES];
    for (const resource of list) {
      if (!args.hasDeposit(s.stateId, resource, s.countryId)) continue;
      if (
        args.activeSurveyCountOf &&
        args.activeSurveyCountOf(s.stateId, resource, s.countryId) >=
          NPP_PROSPECT_MAX_ACTIVE_PER_DEPOSIT
      ) {
        continue;
      }
      const dsRatio = args.demandSupplyRatioOf?.(resource) ?? null;
      if (
        dsRatio != null &&
        Number.isFinite(dsRatio) &&
        dsRatio < NPP_PROSPECT_MIN_DEMAND_SUPPLY_RATIO
      ) {
        continue;
      }
      const ratio = args.priceRatioOf(resource);
      if (ratio == null || ratio < NPP_PROSPECT_SHORTAGE_RATIO) continue;
      const prospectMult = args.prospectCostMultOf
        ? args.prospectCostMultOf(s.stateId, s.countryId)
        : 1;
      const costAnchor =
        prospectCostAnchor(args.priorSuccessCountOf(s.stateId, resource)) * prospectMult;
      const costLocal = args.currencyCode
        ? anchorToCorpCapital(costAnchor, args.currencyCode, args.fxRate)
        : costAnchor;
      const floorLocal =
        typeof args.cashFloorLocal === "number" && Number.isFinite(args.cashFloorLocal)
          ? Math.max(0, args.cashFloorLocal)
          : 0;
      if (costLocal > args.cashLocal * NPP_PROSPECT_CASH_SHARE) continue;
      if (args.cashLocal - costLocal < floorLocal || args.cashLocal - costLocal <= 0) continue;
      const score = dsRatio != null && Number.isFinite(dsRatio) ? dsRatio * ratio : ratio;
      if (!best || score > best.score) {
        best = { stateId: s.stateId, countryId: s.countryId, resource, score, costLocal };
      }
    }
  }
  if (!best) return null;
  return {
    corpId: args.corpId,
    stateId: best.stateId,
    ...(best.countryId !== undefined ? { countryId: best.countryId } : {}),
    resource: best.resource,
  };
}

export async function processNppProspecting(
  db: Db,
  turn: number,
  now: Date,
  options?: {
    prospectingEnabled: boolean;
    lawLeversByCountry?: ReadonlyMap<string, Partial<LawLevers>>;
    lawLeversByState?: ReadonlyMap<string, Partial<LawLevers>>;
  }
): Promise<number> {
  const cfg =
    options ??
    (await gameConfigCollection(db).findOne(
      { _id: "default" },
      { projection: { prospectingEnabled: 1 } }
    ));
  if (cfg?.prospectingEnabled !== true) return 0;

  const nppCorps = await corporationsCollection(db)
    .find(
      { ceoType: "npp", type: "extraction", suspended: { $ne: true } },
      {
        projection: {
          countryId: 1,
          countryOwnerId: 1,
          ownershipState: 1,
          ceoType: 1,
          caretakerCeo: 1,
          operatorPolicy: 1,
          groupDirection: 1,
          subsidiaryFormalizedAtTurn: 1,
          liquidCapital: 1,
          liquidCurrencyCode: 1,
          type: 1,
          secondaryType: 1,
          name: 1,
          userId: 1,
          rdScore: 1,
        },
      }
    )
    .toArray();
  if (nppCorps.length === 0) return 0;

  const corpIds = nppCorps.map((c) => c._id);
  const [sectors, priceDocs, rateDocs, surveys] = await Promise.all([
    corporateSectorsCollection(db)
      .find(
        // Retain the full company list for lane scheduling. Only this
        // turn's eligible companies can inspect their extraction sites.
        {
          corporationId: { $in: corpIds },
          sectorType: "extraction",
          ...glutStaggerFilter(turn, "corporationId"),
        },
        {
          projection: {
            corporationId: 1,
            stateId: 1,
            countryId: 1,
            sectorType: 1,
            mothballed: 1,
            strategyId: 1,
          },
        }
      )
      .toArray(),
    commodityPricesCollection(db)
      .find(
        {},
        {
          projection: {
            commodity: 1,
            turn: 1,
            basePrice: 1,
            globalPrice: 1,
            nationalPrices: 1,
            globalSupply: 1,
            globalDemand: 1,
          },
        }
      )
      .toArray(),
    exchangeRatesCollection(db)
      .find({}, { projection: { currencyCode: 1, rate: 1 } })
      .toArray(),
    prospectingSurveysCollection<{
      countryId?: string;
      stateId: string;
      resource: ExtractableResource;
      status: string;
    }>(db)
      .find(
        { status: { $in: ["succeeded", "active"] } },
        { projection: { countryId: 1, stateId: 1, resource: 1, status: 1 } }
      )
      .toArray(),
  ]);
  const sectorsByCorp = new Map<string, CorporateSector[]>();
  for (const s of sectors) {
    const key = s.corporationId.toString();
    const list = sectorsByCorp.get(key) ?? [];
    list.push(s);
    sectorsByCorp.set(key, list);
  }

  const priceByCommodity = new Map<string, CommodityPrice>();
  for (const doc of priceDocs) {
    const existing = priceByCommodity.get(doc.commodity);
    if (!existing || (doc.turn ?? 0) >= (existing.turn ?? 0)) {
      priceByCommodity.set(doc.commodity, doc);
    }
  }

  const fxByCurrency = new Map<string, number>();
  for (const rate of rateDocs) {
    if (rate.currencyCode && typeof rate.rate === "number" && rate.rate > 0) {
      fxByCurrency.set(rate.currencyCode, rate.rate);
    }
  }

  const successCounts = new Map<string, number>();
  const activeCounts = new Map<string, number>();
  for (const s of surveys) {
    if (s.status === "succeeded") {
      const key = `${s.stateId}:${s.resource}`;
      successCounts.set(key, (successCounts.get(key) ?? 0) + 1);
    } else if (s.status === "active") {
      const activeKey = `${s.countryId ?? ""}:${s.stateId}:${s.resource}`;
      activeCounts.set(activeKey, (activeCounts.get(activeKey) ?? 0) + 1);
    }
  }

  const stateIds = [...new Set(sectors.map((s) => s.stateId))];
  const capCol = await getStateResourceCapacityCollection(db);
  const capDocs =
    stateIds.length > 0
      ? await capCol
          .find(
            { stateId: { $in: stateIds } },
            { projection: { stateId: 1, countryId: 1, resources: 1 } }
          )
          .toArray()
      : [];
  const depositKeys = new Set<string>();
  for (const cap of capDocs) {
    for (const [resource, amount] of Object.entries(cap.resources ?? {})) {
      if (typeof amount === "number" && amount > 0) {
        depositKeys.add(`${cap.countryId}:${cap.stateId}:${resource}`);
      }
    }
  }

  let launched = 0;
  await runInLanes(nppCorps, boundSession(db) ? 1 : 8, async (corp) => {
    if (isStateOwned(corp)) return;
    if (corp.caretakerCeo?.mandate === "passive") return;
    if (corp.groupDirection?.allowInvestment === false) return;
    if (!operatorMay(operatorPermissionsFor(corp), "grow")) return;
    if (!glutStaggerEligible(corp._id.toString(), turn)) return;
    const corpSectors = sectorsByCorp.get(corp._id.toString()) ?? [];
    const currencyCode = resolveCorpLiquidCurrencyCode(corp);
    const fxRate = (currencyCode && fxByCurrency.get(currencyCode)) || 1;
    const floorAnchor = getNppCashFloorAnchor(undefined, 1);
    const cashFloorLocal = currencyCode
      ? anchorToCorpCapital(floorAnchor, currencyCode, fxRate)
      : floorAnchor;
    const pick = pickNppProspect({
      corpId: corp._id.toString(),
      cashLocal: corp.liquidCapital ?? 0,
      cashFloorLocal,
      fxRate,
      currencyCode,
      sectors: corpSectors,
      priceRatioOf: (resource) => {
        const doc = priceByCommodity.get(resource);
        if (!doc?.basePrice) return null;
        const price = doc.nationalPrices?.[corp.countryId] ?? doc.globalPrice;
        if (!price || !Number.isFinite(price)) return null;
        return price / doc.basePrice;
      },
      priorSuccessCountOf: (stateId, resource) => successCounts.get(`${stateId}:${resource}`) ?? 0,
      hasDeposit: (stateId, resource, countryId) =>
        countryId != null && depositKeys.has(`${countryId}:${stateId}:${resource}`),
      demandSupplyRatioOf: (resource) => {
        const doc = priceByCommodity.get(resource);
        if (
          typeof doc?.globalSupply === "number" &&
          Number.isFinite(doc.globalSupply) &&
          doc.globalSupply > 0 &&
          typeof doc?.globalDemand === "number" &&
          Number.isFinite(doc.globalDemand) &&
          doc.globalDemand >= 0
        ) {
          return doc.globalDemand / doc.globalSupply;
        }
        return null;
      },
      activeSurveyCountOf: (stateId, resource, countryId) =>
        activeCounts.get(`${countryId ?? ""}:${stateId}:${resource}`) ?? 0,
      prospectCostMultOf:
        options?.lawLeversByCountry || options?.lawLeversByState
          ? (stateId, countryId) =>
              resolveProspectCostMult(
                (countryId ?? corp.countryId)
                  ? options.lawLeversByCountry?.get(countryId ?? corp.countryId)
                  : undefined,
                options.lawLeversByState?.get(stateId)
              )
          : undefined,
    });
    if (!pick) return;
    const activeKey = `${pick.countryId ?? ""}:${pick.stateId}:${pick.resource}`;
    const currentActive = activeCounts.get(activeKey) ?? 0;
    if (currentActive >= NPP_PROSPECT_MAX_ACTIVE_PER_DEPOSIT) return;
    activeCounts.set(activeKey, currentActive + 1);
    const pickCountryId = pick.countryId ?? corp.countryId;
    const prospectCostMult =
      options?.lawLeversByCountry || options?.lawLeversByState
        ? resolveProspectCostMult(
            pickCountryId ? options.lawLeversByCountry?.get(pickCountryId) : undefined,
            options.lawLeversByState?.get(pick.stateId)
          )
        : 1;
    const result = await launchCorpProspect(
      db,
      corp,
      { stateId: pick.stateId, resource: pick.resource, prospectCostMult },
      turn,
      now
    );
    if (result.ok) {
      launched += 1;
    } else {
      activeCounts.set(activeKey, Math.max(0, (activeCounts.get(activeKey) ?? 1) - 1));
    }
  });
  return launched;
}
