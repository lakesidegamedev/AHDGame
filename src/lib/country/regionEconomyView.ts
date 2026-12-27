import { loadSectorCrisisEffects } from "@/lib/crises/queries/sectorCrisisEffects";
import type { SectorCrisisEffects } from "@/lib/crises/rules/sectorCrisisEffects";
import { fullMixBuildRoom } from "@/lib/corporations/rules/buildDemandCapacity";
import { getEffectiveStrategyRates, getStrategy } from "@/lib/constants/sectorStrategies";
import { weightedRecipeMix } from "@/lib/country/rules/plantInputMix";
import { NextResponse } from "next/server";
import { loadWorkforceSkillByState } from "@/lib/politicalLegislation/workforceSkillLoader";
import { ObjectId, type Db, type Document } from "mongodb";
import { getDb } from "@/lib/mongodb";
import type { getAuthUser } from "@/lib/auth";
import { errorResponse } from "@/lib/api/errors";
import type { CountryId } from "@/lib/constants/countries";
import type { CurrencyCode } from "@/lib/constants/currencies";
import type { Corporation, CorporateSector } from "@/lib/db/types/corporation";
import type { StateMetrics } from "@/lib/db/types/stateMetrics";
import {
  corpLiquidCapitalToAnchor,
  fxRateForCorpFromMap,
  fxRateForSectorHostFromMap,
  loadValuationFxRates,
  resolveSectorHostCurrencyCode,
} from "@/lib/currency/corporationCapital";
import { readCorpEconomicAnchor } from "@/lib/currency/corpEconomyFields";
import {
  OPERATING_SECTOR_TYPES,
  OPERATING_SECTOR_TYPE_LABELS,
  type OperatingSectorType,
  ATTACK_OWNED_CONTESTED_FRACTION,
  STATE_PRIMARY_SECTOR_MARGIN_BONUS,
  STATE_SECONDARY_SECTOR_MARGIN_BONUS,
  calculateWorkers,
  getDominanceAttackEaseMultiplier,
  getUnderdogAttackAmplifier,
} from "@/lib/constants/corporations";
import { roundMarketingStrength } from "@/lib/utils/formatters";
import {
  calculateAttackCostAnchor,
  calculateSplitMsCost,
} from "@/lib/corporations/marketActionCosts";
import { getMarketSystemModeForDb, marketAtLeast } from "@/lib/market/featureFlag";
import {
  buildRoomUnits,
  loadBuildRoomContext,
  loadCountryQueuedUnitsByLane,
  queuedUndeliveredUnits,
  supplyMixSharesCountryDemand,
} from "@/lib/corporations/buildRoom";
import { shouldRedactCorporation } from "@/lib/corporations/redaction";
import { registerSectorCacheInvalidator } from "@/lib/corporations/sectorSnapshotCache";
import { aggregateCountrySectorMix } from "@/lib/economy/sectorMix";
import { loadNationalGdpGrowth } from "@/lib/country/nationalGdpGrowth";
import { calculatePlantSectorSplit } from "@/lib/corporations/plantSectorSplit";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { statesCollection } from "@/lib/db/repositories/states";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { imperialCharactersCollection } from "@/lib/db/repositories/imperialCharacters";
import { usersCollection } from "@/lib/db/repositories/users";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { macroMetricsCollection } from "@/lib/db/repositories/macroMetrics";
import { stateResourceCapacityCollection } from "@/lib/db/repositories/stateResourceCapacity";

type AuthedViewer = Awaited<ReturnType<typeof getAuthUser>>;

type RegionCorporationRow = Pick<
  Corporation,
  | "_id"
  | "name"
  | "ceoId"
  | "ceoType"
  | "ceoVacant"
  | "sequentialId"
  | "brandColor"
  | "logoUrl"
  | "marketingStrength"
  | "countryOwnerId"
  | "countryId"
  | "liquidCurrencyCode"
  | "isPrivate"
  | "userId"
  | "caretakerCeo"
>;

interface BaseOwnerMeta {
  sectorId: string;
  corporationId: string;
  corporationName: string;
  corporationSequentialId?: number;
  displayName: string | null;
  sectorLabel: string;
  brandColor?: string;
  logoUrl: string | null;
  ceoName: string;
  ceoCountryId: string | null;
  ceoSequentialId?: number;
  marketShare: number;
  targetGrowthRate: number;
  currentGrowthRate: number;
  productionLevel: number;
  crisisEffects: SectorCrisisEffects;
  isNatcorp: boolean;
  isNpp: boolean;
  forSale: { listedAt: Date | string; priceAnchor: number; npvAnchor: number } | null;
  plantCount?: number;
  // Server-internal fields used only during per-viewer overlay; stripped before response.
  revenueAnchor: number;
  revenueRounded: number;
  workers: number;
  defenderMarketingStrengthRaw: number;
  defenderMarketingStrengthRounded: number;
  dominanceAttackMult: number;
  hasPersistedPlantLedger: boolean;
  capacityBookAnchor: number | null;
  redactionCorp: Pick<
    Corporation,
    "isPrivate" | "userId" | "ceoId" | "ceoType" | "ceoVacant" | "caretakerCeo"
  >;
}

interface BaseSectorBucket {
  type: OperatingSectorType;
  label: string;
  totalMarket: number;
  ownedRevenue: number;
  roomToBuildUnits: number | null;
  roomToBuildScope: "state" | "country" | null;
  plantSupplyMix?: { commodity: string; rate: number }[];
  plantDemandMix?: { commodity: string; rate: number }[];
  // Pre-sorted by marketShare desc, then unredacted revenueRounded desc.
  owners: BaseOwnerMeta[];
}

interface RegionEconomyBaseSnapshot {
  nppAttackable: boolean;
  plantsMode: boolean;
  stateId: string;
  stateName: string;
  stateGdp: number;
  macro: { stateGdpGrowth: number | null; nationalGdpGrowth: number | null };
  nationalSectorTotals: Record<string, number>;
  sectorSpecializations: {
    primary: OperatingSectorType;
    primaryLabel: string;
    primaryBonus: number;
    secondary: OperatingSectorType;
    secondaryLabel: string;
    secondaryBonus: number;
  } | null;
  stateResources: Record<string, number> | null;
  sectors: BaseSectorBucket[];
  fxByCurrency: Map<CurrencyCode, number>;
}

const REGION_ECONOMY_CACHE_TTL_MS = 30_000;
import { BoundedLruMap, createDbScopedCache } from "@/lib/db/clientScopedCache";
const MAX_REGION_ECONOMY_ENTRIES = 256;
const regionEconomyBaseCache = createDbScopedCache(
  () =>
    new BoundedLruMap<
      string,
      { expiresAt: number; promise: Promise<RegionEconomyBaseSnapshot | null> }
    >(MAX_REGION_ECONOMY_ENTRIES)
);

registerSectorCacheInvalidator((db) => {
  regionEconomyBaseCache.delete(db);
});

export function resetRegionEconomyBaseCacheForTests(db?: Db): void {
  if (db) regionEconomyBaseCache.delete(db);
}

export interface RegionEconomyArgs {
  countryId: CountryId;
  stateId: string;
  user: AuthedViewer;
  modViewRequested: boolean;
}

async function loadViewerCorp(db: Db, user: AuthedViewer): Promise<Corporation | null> {
  if (!user) return null;
  const userDoc = await usersCollection(db).findOne(
    { _id: new ObjectId(user.userId) },
    { projection: { activeCharacterType: 1, activeImperialCharacterId: 1 } }
  );
  const corpProjection = {
    projection: {
      _id: 1,
      type: 1,
      marketingStrength: 1,
      liquidCapital: 1,
      liquidCurrencyCode: 1,
      splitEscalation: 1,
      countryId: 1,
    },
  };
  if (userDoc?.activeCharacterType === "imperial" && userDoc.activeImperialCharacterId) {
    const imperial = await imperialCharactersCollection(db).findOne(
      {
        _id: userDoc.activeImperialCharacterId,
        userId: new ObjectId(user.userId),
      },
      { projection: { _id: 1 } }
    );
    if (!imperial) return null;
    return corporationsCollection(db).findOne(
      { ceoId: imperial._id, ceoType: "imperial", ceoVacant: { $ne: true } },
      corpProjection
    );
  }
  const character = await charactersCollection(db).findOne(
    { userId: new ObjectId(user.userId) },
    { projection: { _id: 1 } }
  );
  if (!character) return null;
  return corporationsCollection(db).findOne(
    { ceoId: character._id, ceoVacant: { $ne: true } },
    corpProjection
  );
}

async function loadRegionEconomyBaseSnapshot(
  db: Db,
  countryId: CountryId,
  stateId: string
): Promise<RegionEconomyBaseSnapshot | null> {
  // Wave 1: all independent single-state, macro, config, FX, and sector reads.
  const [
    state,
    stateMetricsDoc,
    stateCapDoc,
    regionGrowthDoc,
    growthGameState,
    attackCfg,
    fxByCurrency,
    sectors,
    plantsMode,
  ] = await Promise.all([
    statesCollection(db).findOne(
      { _id: stateId, countryId },
      { projection: { _id: 1, countryId: 1, name: 1, gdp: 1, sectorSpecializations: 1 } }
    ),
    // SP5: workforce skill spans both pipelines: shared loader.
    loadWorkforceSkillByState(db, [stateId]).then((m) => {
      const value = m.get(stateId);
      return value == null ? null : ({ education: { workforceSkill: { value } } } as StateMetrics);
    }),
    stateResourceCapacityCollection<Document>(db).findOne(
      { stateId },
      { projection: { stateId: 1, resources: 1 } }
    ),
    macroMetricsCollection(db).findOne(
      { _id: stateId },
      { projection: { "economic.gdpGrowth.value": 1 } }
    ),
    gameStateCollection(db).findOne(
      { _id: "current" },
      { projection: { currentYear: 1, currentTurn: 1, worldEpochId: 1 } }
    ),
    // NPP corps are individually attackable unless an admin explicitly disabled it.
    gameConfigCollection<Document>(db).findOne({ _id: "default" } as Record<string, unknown>, {
      projection: { nppCorpsAttackable: 1 },
    }),
    loadValuationFxRates(db),
    corporateSectorsCollection(db)
      .find(
        { stateId },
        {
          projection: {
            _id: 1,
            corporationId: 1,
            stateId: 1,
            countryId: 1,
            sectorType: 1,
            displayName: 1,
            revenue: 1,
            plantCount: 1,
            capacityBookAnchor: 1,
            targetGrowthRate: 1,
            currentGrowthRate: 1,
            growthRate: 1,
            productionPolicyLevel: 1,
            forSale: 1,
            strategyId: 1,
            transitionFromStrategyId: 1,
            transitionStartTurn: 1,
            buildQueue: 1,
          },
        }
      )
      .toArray(),
    getMarketSystemModeForDb(db).then((mode) => marketAtLeast(mode, "plants")),
  ]);

  if (!state) {
    return null;
  }

  const workforceSkill = stateMetricsDoc?.education?.workforceSkill?.value ?? null;
  const regionGrowthValue = regionGrowthDoc?.economic?.gdpGrowth?.value;
  const stateGdpGrowth =
    typeof regionGrowthValue === "number" && Number.isFinite(regionGrowthValue)
      ? regionGrowthValue
      : null;

  const laneOf = (row: Pick<CorporateSector, "sectorType">) => row.sectorType;
  const hostCountryId = state.countryId ?? countryId;
  const buildQueueTurn = growthGameState?.currentTurn ?? 0;
  const corpIds = [...new Set(sectors.map((s) => s.corporationId))];

  const ceoProjection = { _id: 1, name: 1, sequentialId: 1, countryId: 1 };
  const corpsWithCeosPromise = (async () => {
    const corporations =
      corpIds.length > 0
        ? await corporationsCollection(db)
            .find({ _id: { $in: corpIds } })
            .project<RegionCorporationRow>({
              _id: 1,
              name: 1,
              ceoId: 1,
              ceoType: 1,
              ceoVacant: 1,
              sequentialId: 1,
              brandColor: 1,
              logoUrl: 1,
              marketingStrength: 1,
              countryOwnerId: 1,
              countryId: 1,
              liquidCurrencyCode: 1,
              isPrivate: 1,
              userId: 1,
              caretakerCeo: 1,
            })
            .toArray()
        : [];
    const regularCeoIds: ObjectId[] = [];
    const imperialCeoIds: ObjectId[] = [];
    for (const c of corporations) {
      if (!c.ceoId) continue;
      if ((c as Corporation).ceoType === "imperial") {
        imperialCeoIds.push(c.ceoId);
      } else {
        regularCeoIds.push(c.ceoId);
      }
    }
    const [regularCeos, imperialCeos] = await Promise.all([
      regularCeoIds.length > 0
        ? charactersCollection(db)
            .find({ _id: { $in: regularCeoIds } })
            .project<{
              _id: ObjectId;
              name: string;
              sequentialId?: number;
              countryId?: string;
            }>(ceoProjection)
            .toArray()
        : [],
      imperialCeoIds.length > 0
        ? imperialCharactersCollection(db)
            .find({ _id: { $in: imperialCeoIds } })
            .project<{
              _id: ObjectId;
              name: string;
              sequentialId?: number;
              countryId?: string;
            }>(ceoProjection)
            .toArray()
        : [],
    ]);
    return { corporations, regularCeos, imperialCeos };
  })();

  const [
    { corporations, regularCeos, imperialCeos },
    nationalGdpGrowth,
    crisisEffectsFor,
    buildRoom,
    countryQueuedByLane,
    nationalMix,
  ] = await Promise.all([
    corpsWithCeosPromise,
    // The NATIONAL figure is the canonical one, NOT a population-weighted mean of
    // the regions. See lib/country/nationalGdpGrowth.
    loadNationalGdpGrowth(db, countryId, growthGameState?.currentYear),
    loadSectorCrisisEffects(db, buildQueueTurn),
    plantsMode
      ? loadBuildRoomContext(db, undefined, {
          countryId: hostCountryId,
          world: growthGameState,
        })
      : Promise.resolve(null),
    plantsMode
      ? loadCountryQueuedUnitsByLane(db, hostCountryId, buildQueueTurn)
      : Promise.resolve(new Map<OperatingSectorType, number>()),
    // National effective-market totals per sector (₳) for the cross-link line.
    aggregateCountrySectorMix(db, countryId, {
      fxByCurrency,
      currentTurn: growthGameState?.currentTurn,
      worldEpochId: growthGameState?.worldEpochId,
    }),
  ]);

  const corpMap = new Map(corporations.map((c) => [c._id.toString(), c]));

  // Sector economic fields are stored in the HOST market's currency, not
  // the owner's home currency. Normalize host -> ₳ before aggregating mixed
  // domestic/foreign ownership in this regional market.
  const sectorRevenueAnchorById = new Map<string, number>();
  for (const s of sectors) {
    const owner = corpMap.get(s.corporationId.toString());
    const hostCode = resolveSectorHostCurrencyCode(s, owner);
    const hostRate = fxRateForSectorHostFromMap(s, owner, fxByCurrency);
    sectorRevenueAnchorById.set(
      s._id.toString(),
      readCorpEconomicAnchor(s.revenue, hostCode, hostRate)
    );
  }

  const ceoMap = new Map([...regularCeos, ...imperialCeos].map((c) => [c._id.toString(), c]));

  // Drop orphan sectors (corporationId points to a deleted corp). These show up
  // as "Unknown" defenders in the UI and any Attack Sector click against them
  // dies at the defender lookup in /attack-sector.
  const liveSectors = sectors.filter((s) => corpMap.has(s.corporationId.toString()));

  // Group sectors by type
  const sectorsByType = new Map<OperatingSectorType, CorporateSector[]>();
  for (const sector of liveSectors) {
    const lane = laneOf(sector);
    const list = sectorsByType.get(lane) ?? [];
    list.push(sector);
    sectorsByType.set(lane, list);
  }

  // What the plants here actually run, not the sector type's default recipe.
  const plantMixes = (
    rows: typeof sectors,
    sectorType: (typeof OPERATING_SECTOR_TYPES)[number]
  ) => {
    const recipes = rows.map((s) => {
      const rates = getEffectiveStrategyRates(
        sectorType,
        s.strategyId ?? "standard",
        s.transitionFromStrategyId,
        s.transitionStartTurn,
        buildQueueTurn
      );
      const weight = sectorRevenueAnchorById.get(s._id.toString()) ?? 0;
      return { weight, supply: rates.supply ?? {}, demand: rates.demand ?? {} };
    });
    return {
      plantSupplyMix: weightedRecipeMix(
        recipes.map((r) => ({ weight: r.weight, rates: r.supply }))
      ),
      plantDemandMix: weightedRecipeMix(
        recipes.map((r) => ({ weight: r.weight, rates: r.demand }))
      ),
    };
  };

  const baseSectors: BaseSectorBucket[] = OPERATING_SECTOR_TYPES.map((sectorType) => {
    const typeSectors = sectorsByType.get(sectorType) ?? [];
    const ownedRevenue = typeSectors.reduce(
      (sum, s) => sum + (sectorRevenueAnchorById.get(s._id.toString()) ?? 0),
      0
    );
    // A bucket's market is the revenue its producers actually earn.
    const effectiveTotalMarket = Math.max(0, ownedRevenue);

    const owners: BaseOwnerMeta[] = typeSectors.map((s) => {
      const corp = corpMap.get(s.corporationId.toString())!;
      const ceo = corp.ceoId && !corp.ceoVacant ? ceoMap.get(corp.ceoId.toString()) : null;
      const isNatcorp = !!corp.countryOwnerId;
      const sectorRevenueAnchor = sectorRevenueAnchorById.get(s._id.toString()) ?? 0;
      const sectorMarketShare =
        effectiveTotalMarket > 0
          ? Math.min(100, Math.round((sectorRevenueAnchor / effectiveTotalMarket) * 10000) / 100)
          : 0;
      const hasPersistedPlantLedger =
        Number.isInteger(s.plantCount) &&
        (s.plantCount ?? 0) >= 2 &&
        typeof s.capacityBookAnchor === "number" &&
        Number.isFinite(s.capacityBookAnchor) &&
        s.capacityBookAnchor >= 0;
      const defenderMarketingStrengthRaw = corp.marketingStrength ?? 0;
      return {
        sectorId: s._id.toString(),
        corporationId: s.corporationId.toString(),
        corporationName: corp.name ?? "Unknown",
        corporationSequentialId: corp.sequentialId,
        displayName: s.displayName ?? null,
        sectorLabel: OPERATING_SECTOR_TYPE_LABELS[laneOf(s)],
        brandColor: corp.brandColor,
        logoUrl: corp.logoUrl ?? null,
        ceoName: ceo?.name ?? "Unknown",
        ceoCountryId: ceo?.countryId ?? null,
        ceoSequentialId: ceo?.sequentialId,
        marketShare: sectorMarketShare,
        ...(plantsMode && hasPersistedPlantLedger ? { plantCount: s.plantCount } : {}),
        targetGrowthRate: s.targetGrowthRate ?? s.currentGrowthRate ?? s.growthRate ?? 0,
        currentGrowthRate: s.currentGrowthRate ?? s.growthRate ?? 0,
        productionLevel: s.productionPolicyLevel ?? 0,
        crisisEffects: crisisEffectsFor(s, countryId),
        isNatcorp,
        isNpp: corp.ceoType === "npp",
        forSale: s.forSale
          ? {
              listedAt: s.forSale.listedAt,
              priceAnchor: s.forSale.priceAnchor,
              npvAnchor: s.forSale.npvAnchor,
            }
          : null,
        revenueAnchor: sectorRevenueAnchor,
        revenueRounded: Math.round(sectorRevenueAnchor),
        workers: calculateWorkers(sectorRevenueAnchor, workforceSkill),
        defenderMarketingStrengthRaw,
        defenderMarketingStrengthRounded: roundMarketingStrength(defenderMarketingStrengthRaw),
        dominanceAttackMult: getDominanceAttackEaseMultiplier(sectorMarketShare),
        hasPersistedPlantLedger,
        capacityBookAnchor:
          typeof s.capacityBookAnchor === "number" && Number.isFinite(s.capacityBookAnchor)
            ? s.capacityBookAnchor
            : null,
        redactionCorp: {
          isPrivate: corp.isPrivate,
          userId: corp.userId,
          ceoId: corp.ceoId,
          ceoType: corp.ceoType,
          ceoVacant: corp.ceoVacant,
          caretakerCeo: corp.caretakerCeo,
        },
      };
    });

    // Display corps from largest share to smallest. Sort before redaction so
    // the revenue tiebreak stays intact when private corps are masked.
    owners.sort((a, b) => b.marketShare - a.marketShare || b.revenueRounded - a.revenueRounded);

    let room: {
      units: number | null;
      scope: "state" | "country";
    } | null = null;
    if (buildRoom) {
      const supplyMix = getStrategy(sectorType, "standard").supply ?? {};
      const countryShared = supplyMixSharesCountryDemand(supplyMix, buildRoom?.funded);
      const scopedRows = buildRoom.demandRows?.(supplyMix, stateId, state.countryId ?? countryId);
      room = {
        units: scopedRows
          ? fullMixBuildRoom(scopedRows)
          : buildRoomUnits(
              buildRoom.demandGapUnits(supplyMix, stateId, state.countryId ?? countryId),
              countryShared
                ? (countryQueuedByLane.get(sectorType) ?? 0)
                : typeSectors.reduce(
                    (sum, s) => sum + queuedUndeliveredUnits(s.buildQueue, buildQueueTurn),
                    0
                  )
            ),
        scope: countryShared ? "country" : "state",
      };
    }

    return {
      type: sectorType,
      label: OPERATING_SECTOR_TYPE_LABELS[sectorType],
      totalMarket: effectiveTotalMarket,
      ownedRevenue: Math.round(ownedRevenue),
      roomToBuildUnits: room?.units ?? null,
      roomToBuildScope: room?.scope ?? null,
      owners,
      ...(plantsMode && typeSectors.length > 0 ? plantMixes(typeSectors, sectorType) : {}),
    };
  });

  const nationalSectorTotals = Object.fromEntries(
    nationalMix.map((entry) => [entry.type, entry.totalMarketAnchor])
  );
  const nppAttackable =
    (attackCfg as { nppCorpsAttackable?: boolean } | null)?.nppCorpsAttackable !== false;

  return {
    nppAttackable,
    plantsMode,
    stateId,
    stateName: state.name,
    stateGdp: state.gdp,
    macro: { stateGdpGrowth, nationalGdpGrowth },
    nationalSectorTotals,
    sectorSpecializations: state.sectorSpecializations
      ? {
          primary: state.sectorSpecializations.primary,
          primaryLabel: OPERATING_SECTOR_TYPE_LABELS[state.sectorSpecializations.primary],
          primaryBonus: STATE_PRIMARY_SECTOR_MARGIN_BONUS,
          secondary: state.sectorSpecializations.secondary,
          secondaryLabel: OPERATING_SECTOR_TYPE_LABELS[state.sectorSpecializations.secondary],
          secondaryBonus: STATE_SECONDARY_SECTOR_MARGIN_BONUS,
        }
      : null,
    stateResources: (stateCapDoc?.resources as Record<string, number> | undefined) ?? null,
    sectors: baseSectors,
    fxByCurrency,
  };
}

function getRegionEconomyBaseSnapshot(
  db: Db,
  countryId: CountryId,
  stateId: string
): Promise<RegionEconomyBaseSnapshot | null> {
  const dbName = typeof db.databaseName === "string" ? db.databaseName : "";
  if (dbName.length === 0) {
    // Skip caching unnamed mock DB instances used by tests.
    return loadRegionEconomyBaseSnapshot(db, countryId, stateId);
  }
  const key = `${dbName}:${countryId}:${stateId}`;
  const now = Date.now();
  const dbCache = regionEconomyBaseCache.get(db);
  const cached = dbCache.get(key);
  if (cached && cached.expiresAt > now) {
    return cached.promise;
  }
  const promise = loadRegionEconomyBaseSnapshot(db, countryId, stateId).catch((err) => {
    const cur = regionEconomyBaseCache.peek(db);
    if (cur?.get(key)?.promise === promise) cur.delete(key);
    throw err;
  });
  dbCache.set(key, { expiresAt: now + REGION_ECONOMY_CACHE_TTL_MS, promise });
  return promise;
}

function buildViewerOverlay(
  base: RegionEconomyBaseSnapshot,
  viewerCorp: Corporation | null,
  user: AuthedViewer,
  modViewRequested: boolean
) {
  // Private corps hide marketingStrength/revenue/workers unless viewer is owner, admin, or moderator with ?modView=1.
  const viewerUserId = user?.userId;
  const viewerIsAdmin = user?.isAdmin === true;
  const modViewEnabled = !user?.isAdmin && user?.isModerator === true && modViewRequested;

  let userCorporationId: string | null = null;
  let userCorporationSectorType: OperatingSectorType | null = null;
  let userMarketingStrength = 0;
  let userLiquidCapitalAnchor = 0;
  let userSplitEscalation = 0;
  if (viewerCorp) {
    userCorporationId = viewerCorp._id.toString();
    userCorporationSectorType = viewerCorp.type;
    userMarketingStrength = viewerCorp.marketingStrength ?? 0;
    userLiquidCapitalAnchor = corpLiquidCapitalToAnchor(
      viewerCorp.liquidCapital ?? 0,
      viewerCorp,
      fxRateForCorpFromMap(viewerCorp, base.fxByCurrency)
    );
    userSplitEscalation = viewerCorp.splitEscalation ?? 0;
  }

  const economySectors = base.sectors.map((bucket) => {
    // Attacker's share of this (state, sectorType) cell uses raw unrounded revenue anchors
    // so the underdog amplifier matches what the attack route computes.
    const userRevenueAnchorInType = userCorporationId
      ? bucket.owners
          .filter((o) => o.corporationId === userCorporationId)
          .reduce((sum, o) => sum + o.revenueAnchor, 0)
      : 0;
    const attackerShareInType =
      bucket.totalMarket > 0
        ? Math.min(100, (userRevenueAnchorInType / bucket.totalMarket) * 100)
        : 0;

    const owners = bucket.owners.map((o) => {
      const underdogMult = getUnderdogAttackAmplifier(attackerShareInType, o.marketShare);
      const plantSplitQuote =
        base.plantsMode &&
        userCorporationId &&
        userCorporationId !== o.corporationId &&
        !o.isNatcorp &&
        o.hasPersistedPlantLedger &&
        o.plantCount !== undefined &&
        o.capacityBookAnchor !== null
          ? calculatePlantSectorSplit({
              defenderPlantCount: o.plantCount,
              defenderBookValueAnchor: o.capacityBookAnchor,
              attackerMarketingStrength: userMarketingStrength,
              defenderMarketingStrength: o.defenderMarketingStrengthRaw,
            })
          : null;

      let legacyAttackPreview: { attackCost: number; attackEstimatedCapture: number } | null = null;
      if (
        !base.plantsMode &&
        userCorporationId &&
        userCorporationId !== o.corporationId &&
        !o.isNatcorp
      ) {
        const msSum = userMarketingStrength + o.defenderMarketingStrengthRaw;
        const attackerShare = msSum > 0 ? userMarketingStrength / msSum : 1;
        const contestedAmount =
          o.revenueAnchor * ATTACK_OWNED_CONTESTED_FRACTION * o.dominanceAttackMult * underdogMult;
        const actualCapture = Math.min(
          Math.round(contestedAmount * attackerShare),
          Math.max(0, Math.floor(o.revenueAnchor) - 1)
        );
        legacyAttackPreview = {
          attackCost: calculateAttackCostAnchor(o.revenueAnchor),
          attackEstimatedCapture: actualCapture,
        };
      }

      const redact = shouldRedactCorporation(
        o.redactionCorp,
        viewerUserId,
        viewerIsAdmin,
        modViewEnabled,
        user?.activeCharacterId
      );

      // Explicitly construct emitted row so internal unredacted fields never leak.
      return {
        sectorId: o.sectorId,
        corporationId: o.corporationId,
        corporationName: o.corporationName,
        corporationSequentialId: o.corporationSequentialId,
        displayName: o.displayName,
        sectorLabel: o.sectorLabel,
        brandColor: o.brandColor,
        logoUrl: o.logoUrl,
        ceoName: o.ceoName,
        ceoCountryId: o.ceoCountryId,
        ceoSequentialId: o.ceoSequentialId,
        revenue: redact ? (null as number | null) : o.revenueRounded,
        marketShare: o.marketShare,
        ...(o.plantCount !== undefined ? { plantCount: o.plantCount } : {}),
        workers: redact ? (null as number | null) : o.workers,
        targetGrowthRate: o.targetGrowthRate,
        currentGrowthRate: o.currentGrowthRate,
        productionLevel: o.productionLevel,
        crisisEffects: o.crisisEffects,
        defenderMarketingStrength: redact
          ? (null as number | null)
          : o.defenderMarketingStrengthRounded,
        isNatcorp: o.isNatcorp,
        isNpp: o.isNpp,
        forSale: o.forSale,
        // Keep attack preview visible when redacted so private corps remain attackable.
        ...(legacyAttackPreview ?? {}),
        ...(plantSplitQuote ? { plantSplitQuote } : {}),
      };
    });

    return {
      type: bucket.type,
      label: bucket.label,
      totalMarket: bucket.totalMarket,
      ownedRevenue: bucket.ownedRevenue,
      roomToBuildUnits: bucket.roomToBuildUnits,
      roomToBuildScope: bucket.roomToBuildScope,
      owners,
      ...(bucket.plantSupplyMix !== undefined ? { plantSupplyMix: bucket.plantSupplyMix } : {}),
      ...(bucket.plantDemandMix !== undefined ? { plantDemandMix: bucket.plantDemandMix } : {}),
    };
  });

  return {
    nppAttackable: base.nppAttackable,
    plantsMode: base.plantsMode,
    stateId: base.stateId,
    stateName: base.stateName,
    stateGdp: base.stateGdp,
    macro: base.macro,
    nationalSectorTotals: base.nationalSectorTotals,
    sectorSpecializations: base.sectorSpecializations,
    sectors: economySectors,
    userCorporationId,
    userCorporationSectorType,
    userMarketingStrength: roundMarketingStrength(userMarketingStrength),
    userLiquidCapitalAnchor: Math.round(userLiquidCapitalAnchor),
    attackMsCost: calculateSplitMsCost(userSplitEscalation),
    stateResources: base.stateResources,
  };
}

/** Economic breakdown for one region: market size, corporate owners and the unowned remainder per sector. */
export async function buildRegionEconomyResponse({
  countryId,
  stateId,
  user,
  modViewRequested,
}: RegionEconomyArgs) {
  const db = await getDb();
  // Kick off viewer corp lookup in parallel with the shared base snapshot.
  const [base, viewerCorp] = await Promise.all([
    getRegionEconomyBaseSnapshot(db, countryId, stateId),
    loadViewerCorp(db, user),
  ]);
  if (!base) {
    return errorResponse(404, "State not found");
  }
  return NextResponse.json(buildViewerOverlay(base, viewerCorp, user, modViewRequested));
}
