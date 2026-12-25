import { loadSectorCrisisEffects } from "@/lib/crises/queries/sectorCrisisEffects";
import { fullMixBuildRoom } from "@/lib/corporations/rules/buildDemandCapacity";
import { getEffectiveStrategyRates, getStrategy } from "@/lib/constants/sectorStrategies";
import { weightedRecipeMix } from "@/lib/country/rules/plantInputMix";
import { NextResponse } from "next/server";
import { loadWorkforceSkillByState } from "@/lib/politicalLegislation/workforceSkillLoader";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import type { getAuthUser } from "@/lib/auth";
import { errorResponse } from "@/lib/api/errors";
import type { CountryId } from "@/lib/constants/countries";
import type { Corporation, CorporateSector } from "@/lib/db/types/corporation";
import type { ImperialCharacter } from "@/lib/db/types/imperialCharacter";
import type { State } from "@/lib/db/types/state";
import type { StateMetrics } from "@/lib/db/types/stateMetrics";
import type { User } from "@/lib/db/types/user";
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
import { aggregateCountrySectorMix } from "@/lib/economy/sectorMix";
import { loadNationalGdpGrowth } from "@/lib/country/nationalGdpGrowth";
import type { GameState } from "@/lib/db/types/gameState";
import { calculatePlantSectorSplit } from "@/lib/corporations/plantSectorSplit";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { statesCollection } from "@/lib/db/repositories/states";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { imperialCharactersCollection } from "@/lib/db/repositories/imperialCharacters";
import { usersCollection } from "@/lib/db/repositories/users";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import type { Document } from "mongodb";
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

export interface RegionEconomyArgs {
  countryId: CountryId;
  stateId: string;
  user: AuthedViewer;
  modViewRequested: boolean;
}

/** Economic breakdown for one region: market size, corporate owners and the unowned remainder per sector. */
export async function buildRegionEconomyResponse({
  countryId,
  stateId,
  user,
  modViewRequested,
}: RegionEconomyArgs) {
  const db = await getDb();

  // Private corps hide marketingStrength/revenue/workers unless viewer is owner, admin, or moderator with ?modView=1.
  const viewerUserId = user?.userId;
  const viewerIsAdmin = user?.isAdmin === true;
  const modViewEnabled = !user?.isAdmin && user?.isModerator === true && modViewRequested;

  // Wave 1: all independent single-state, macro, config, FX, sector, and viewer-user reads.
  const [
    state,
    stateMetricsDoc,
    stateCapDoc,
    regionGrowthDoc,
    growthGameState,
    attackCfg,
    fxByCurrency,
    sectors,
    userDoc,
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
    user
      ? usersCollection(db).findOne(
          { _id: new ObjectId(user.userId) },
          { projection: { activeCharacterType: 1, activeImperialCharacterId: 1 } }
        )
      : Promise.resolve(null),
    getMarketSystemModeForDb(db).then((mode) => marketAtLeast(mode, "plants")),
  ]);

  if (!state) {
    return errorResponse(404, "State not found");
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

  // Wave 2: dependent lookups (corp rows chained directly into CEO rows, viewer corp,
  // national GDP growth, crisis effects, scoped build room, queued units, national mix).
  const loadViewerCorp = async (): Promise<Corporation | null> => {
    if (!user) return null;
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
  };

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
    const regularCeoIds: import("mongodb").ObjectId[] = [];
    const imperialCeoIds: import("mongodb").ObjectId[] = [];
    for (const c of corporations) {
      if (!c.ceoId) continue;
      if ((c as Corporation).ceoType === "imperial") {
        imperialCeoIds.push(c.ceoId);
      } else {
        regularCeoIds.push(c.ceoId);
      }
    }
    // Wave 3: CEO name lookup overlaps with remaining Wave 2 queries.
    const [regularCeos, imperialCeos] = await Promise.all([
      regularCeoIds.length > 0
        ? charactersCollection(db)
            .find({ _id: { $in: regularCeoIds } })
            .project<{
              _id: import("mongodb").ObjectId;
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
              _id: import("mongodb").ObjectId;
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
    viewerCorp,
    nationalGdpGrowth,
    crisisEffectsFor,
    buildRoom,
    countryQueuedByLane,
    nationalMix,
  ] = await Promise.all([
    corpsWithCeosPromise,
    loadViewerCorp(),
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
      fxRateForCorpFromMap(viewerCorp, fxByCurrency)
    );
    userSplitEscalation = viewerCorp.splitEscalation ?? 0;
  }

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
  const economySectors = OPERATING_SECTOR_TYPES.map((sectorType) => {
    const typeSectors = sectorsByType.get(sectorType) ?? [];
    const ownedRevenue = typeSectors.reduce(
      (sum, s) => sum + (sectorRevenueAnchorById.get(s._id.toString()) ?? 0),
      0
    );
    // A bucket's market is the revenue its producers actually earn.
    const effectiveTotalMarket = Math.max(0, ownedRevenue);

    // Attacker's share of this (state, sectorType) cell: used by the
    // underdog amplifier so the preview's capture estimate matches what the
    // attack route will actually produce.
    const userRevenueAnchorInType = userCorporationId
      ? typeSectors
          .filter((s) => s.corporationId.toString() === userCorporationId)
          .reduce((sum, s) => sum + (sectorRevenueAnchorById.get(s._id.toString()) ?? 0), 0)
      : 0;
    const attackerShareInType =
      effectiveTotalMarket > 0
        ? Math.min(100, (userRevenueAnchorInType / effectiveTotalMarket) * 100)
        : 0;

    const owners = typeSectors.map((s) => {
      const corp = corpMap.get(s.corporationId.toString());
      const ceo = corp?.ceoId && !corp.ceoVacant ? ceoMap.get(corp.ceoId.toString()) : null;
      const isNatcorp = !!corp?.countryOwnerId;
      const sectorRevenueAnchor = sectorRevenueAnchorById.get(s._id.toString()) ?? 0;
      const sectorMarketShare =
        effectiveTotalMarket > 0
          ? Math.min(100, Math.round((sectorRevenueAnchor / effectiveTotalMarket) * 10000) / 100)
          : 0;
      const dominanceAttackMult = getDominanceAttackEaseMultiplier(sectorMarketShare);
      const underdogMult = getUnderdogAttackAmplifier(attackerShareInType, sectorMarketShare);
      const hasPersistedPlantLedger =
        Number.isInteger(s.plantCount) &&
        (s.plantCount ?? 0) >= 2 &&
        typeof s.capacityBookAnchor === "number" &&
        Number.isFinite(s.capacityBookAnchor) &&
        s.capacityBookAnchor >= 0;
      const plantSplitQuote =
        plantsMode &&
        userCorporationId &&
        userCorporationId !== s.corporationId.toString() &&
        !isNatcorp &&
        hasPersistedPlantLedger
          ? calculatePlantSectorSplit({
              defenderPlantCount: s.plantCount as number,
              defenderBookValueAnchor: s.capacityBookAnchor as number,
              attackerMarketingStrength: userMarketingStrength,
              defenderMarketingStrength: corp?.marketingStrength ?? 0,
            })
          : null;
      return {
        sectorId: s._id.toString(),
        corporationId: s.corporationId.toString(),
        corporationName: corp?.name ?? "Unknown",
        corporationSequentialId: corp?.sequentialId,
        displayName: s.displayName ?? null,
        sectorLabel: OPERATING_SECTOR_TYPE_LABELS[laneOf(s)],
        brandColor: corp?.brandColor,
        logoUrl: corp?.logoUrl ?? null,
        ceoName: ceo?.name ?? "Unknown",
        ceoCountryId: ceo?.countryId ?? null,
        ceoSequentialId: ceo?.sequentialId,
        revenue: Math.round(sectorRevenueAnchor),
        marketShare: sectorMarketShare,
        ...(plantsMode && hasPersistedPlantLedger ? { plantCount: s.plantCount } : {}),
        workers: calculateWorkers(sectorRevenueAnchor, workforceSkill),
        targetGrowthRate: s.targetGrowthRate ?? s.currentGrowthRate ?? s.growthRate ?? 0,
        currentGrowthRate: s.currentGrowthRate ?? s.growthRate ?? 0,
        productionLevel: s.productionPolicyLevel ?? 0,
        crisisEffects: crisisEffectsFor(s, countryId),
        defenderMarketingStrength: roundMarketingStrength(corp?.marketingStrength ?? 0),
        isNatcorp,
        isNpp: corp?.ceoType === "npp",
        // For-sale listing (₳-anchored price): surfaces "for sale" badge
        // and asking price on the state economy view.
        forSale: s.forSale
          ? {
              listedAt: s.forSale.listedAt,
              priceAnchor: s.forSale.priceAnchor,
              npvAnchor: s.forSale.npvAnchor,
            }
          : null,
        // Attack-owned estimates (when user has corp, not own sector, and not a natcorp).
        // Cost denominated in ₳ so the UI formatter can convert to whatever
        // currency the attacker's wallet prefers. Dominance multiplier scales
        // the contested fraction so dominant defenders bleed more per attack.
        ...(!plantsMode &&
          userCorporationId &&
          userCorporationId !== s.corporationId.toString() &&
          !isNatcorp &&
          (() => {
            // Legacy worlds still quote the same cost and capture enforced by
            // the attack route. Plant worlds use plantSplitQuote above.
            const defenderMS = corp?.marketingStrength ?? 0;
            const msSum = userMarketingStrength + defenderMS;
            const attackerShare = msSum > 0 ? userMarketingStrength / msSum : 1;
            const contestedAmount =
              sectorRevenueAnchor *
              ATTACK_OWNED_CONTESTED_FRACTION *
              dominanceAttackMult *
              underdogMult;
            const actualCapture = Math.min(
              Math.round(contestedAmount * attackerShare),
              Math.max(0, Math.floor(sectorRevenueAnchor) - 1)
            );
            return {
              attackCost: calculateAttackCostAnchor(sectorRevenueAnchor),
              attackEstimatedCapture: actualCapture,
            };
          })()),
        ...(plantSplitQuote ? { plantSplitQuote } : {}),
      };
    });

    // Display corps from largest share to smallest so the UI ranks dominant
    // players first. marketShare is rounded to 0.01%; revenue is rounded to
    // whole anchor units, giving finer granularity, so it tiebreaks cleanly
    // when two corps round to the same share. Sort is stable, so identical
    // revenues preserve insertion order.
    owners.sort((a, b) => b.marketShare - a.marketShare || b.revenue - a.revenue);

    // Private corps hide marketingStrength/revenue/workers from non-CEO/admin/mod
    // viewers (canonical allowlist in lib/corporations/redaction). marketShare is
    // kept so the ownership ranking / Sector Targets view still works. Attack
    // cost and estimated capture are KEPT visible: they are derived from
    // revenue, but nulling them hides the Attack button in the UI, making
    // private corps effectively immune to market-share attacks (reported bug).
    // The defender's sensitive data (revenue, workers, MS) is still hidden.
    // Redact after sorting so the revenue tiebreak above stays intact.
    const redactedOwners = owners.map((o) => {
      const corp = corpMap.get(o.corporationId);
      const redact =
        !!corp &&
        shouldRedactCorporation(
          corp,
          viewerUserId,
          viewerIsAdmin,
          modViewEnabled,
          user?.activeCharacterId
        );
      if (!redact) return o;
      return {
        ...o,
        revenue: null as number | null,
        workers: null as number | null,
        defenderMarketingStrength: null as number | null,
      };
    });

    // Plants-tier room to build in output units/day: buyers not being served,
    // less capacity already under construction.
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
      // Room to build: buyers here not being served, less capacity already
      // under construction.
      roomToBuildUnits: room?.units ?? null,
      // "country" when the figure above is shared by every state in the country.
      roomToBuildScope: room?.scope ?? null,
      owners: redactedOwners,
      ...(plantsMode && typeSectors.length > 0 ? plantMixes(typeSectors, sectorType) : {}),
    };
  });

  const nationalSectorTotals = Object.fromEntries(
    nationalMix.map((entry) => [entry.type, entry.totalMarketAnchor])
  );
  const nppAttackable =
    (attackCfg as { nppCorpsAttackable?: boolean } | null)?.nppCorpsAttackable !== false;

  return NextResponse.json({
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
    sectors: economySectors,
    userCorporationId,
    userCorporationSectorType,
    userMarketingStrength: roundMarketingStrength(userMarketingStrength),
    userLiquidCapitalAnchor: Math.round(userLiquidCapitalAnchor),
    attackMsCost: calculateSplitMsCost(userSplitEscalation),
    stateResources: stateCapDoc?.resources ?? null,
  });
}
