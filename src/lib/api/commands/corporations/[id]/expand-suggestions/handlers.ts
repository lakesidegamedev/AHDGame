import { activeForeignOperationsRestrictionsForHosts } from "@/lib/corporations/foreignOperations/store";
import { loadForeignOperationsControllers } from "@/lib/corporations/foreignOperationsControlLoader";
import { buildAdviceOutputMultiplier } from "@/lib/corporations/rules/buildDemandProducers";
import { fullMixBuildRoom } from "@/lib/corporations/rules/buildDemandCapacity";
import { corpToSectorCountrySpread } from "@/lib/currency/sectorFxSpread";
import { NextResponse } from "next/server";
import {
  buildRoomUnits,
  loadBuildRoomContext,
  loadCountryQueuedUnits,
  queuedUndeliveredUnits,
  supplyMixSharesCountryDemand,
} from "@/lib/corporations/buildRoom";
import { getDb } from "@/lib/mongodb";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { resolveCorporation, requireCeo } from "@/lib/api/corporations/resolveQuery";
import { isOperatingSectorType } from "@/lib/constants/corporations";
import { enumerateCandidateBuckets, laneIdentities } from "@/lib/market/marketBuckets";
import type { SectorBuildOrder } from "@/lib/db/types/corporation";
import type { State } from "@/lib/db/types/state";
import { laborIntensity } from "@/lib/constants/capacityEconomy";
import { getEffectiveStrategyRates } from "@/lib/constants/sectorStrategies";
import { getEraUnitScale } from "@/lib/constants/sectorSeedEra";
import { employmentStaffingTightness } from "@/lib/labour/rules/employment";
import { effectiveStaffingTightness } from "@/lib/labour/rules/stateLabourPool";
import {
  resolveCountryPrimeRates,
  resolveCountryPrimeRatesFromBanks,
} from "@/lib/corporations/sectorGrowthCost";
import { NEUTRAL_STAT } from "@/lib/stats/statsConstants";
import {
  evaluateMarketEntry,
  quoteFoundingEntry,
  type FoundingQuote,
  type FoundingQuoteInputs,
} from "@/lib/corporations/rules/marketEntry";
import { loadFoundingTechEffects } from "@/lib/corporations/foundingTechEffects";
import { peekTurnReferenceData } from "@/lib/corporations/turnReferenceData";
import { authoritativeCurrencyRates } from "@/lib/currency/rules/authoritativeCurrencyRates";
import {
  CAPEX_BOM_COMMODITIES,
  resolveCapexLivePriceMap,
  resolveLiveCapexBomShare,
  sectorBomLivePriceIndex,
} from "@/lib/corporations/rules/capexBom";
import { commodityPricesCollection } from "@/lib/db/repositories/commodityPrices";
import { loadLegacyTechContext } from "@/lib/corporations/techTree/legacyTechContext";
import { corporationActionsPause } from "@/lib/corporations/corporationActionsPause";
import { STARTING_YEAR, TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import {
  corpLiquidCapitalToAnchor,
  fxRateForCorpFromMap,
  loadFxRatesByCurrency,
  resolveCorpLiquidCurrencyCode,
} from "@/lib/currency/corporationCapital";
import { readCorpEconomicAnchor } from "@/lib/currency/corpEconomyFields";

import type { CountryId } from "@/lib/constants/countries";
import { loadCommandEconomyBlockedCountries } from "@/lib/economy/queries/commandEconomyMarketGate";
import { resolvePresetIdFromGameState } from "@/lib/world/presetId";
import { pinStateInTopSuggestions } from "@/lib/corporations/expandSuggestionPin";
import { fetchCorporationNationalSectorSharesByCountry } from "@/lib/corporations/marketShare";
import {
  retailCapacityExpansionPaused,
  retailDemandTransitionTurnsRemaining,
} from "@/lib/market/retailDemandTransition";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { countryGameStatesCollection } from "@/lib/db/repositories/countryGameStates";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { statesCollection } from "@/lib/db/repositories/states";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { macroMetricsCollection } from "@/lib/db/repositories/macroMetrics";

interface RouteParams {
  params: Promise<{ id: string }>;
}

type SuggestionMode = "unowned" | "playerCorp";
type OwnershipFilter = "all" | "owned" | "unowned";

/**
 * GET /api/corporations/[id]/expand-suggestions?sectorType=xxx&mode=unowned|playerCorp&ownership=all|owned|unowned
 * Returns up to 5 states with the best market opportunity for the sector type.
 * mode=unowned (default, the "new markets" list): every region of the world is a
 *   candidate; ranked by enterability, then room to build.
 * mode=playerCorp: ranked by total competitor revenue, i.e. markets with active player corps.
 * ownership (default all): owned = states this corp already operates in; unowned =
 *   states it has not entered. Applied BEFORE the top-N slice so the best owned/new
 *   markets surface instead of being hidden behind the global top-N.
 * state (optional): pin this stateId into the returned top-N.
 * onlyState (optional): quote a single known location without building a ranking.
 * Includes competitor corporations already operating in each state.
 *
 * Each market carries the entry verdict from `evaluateMarketEntry` (the rules the
 * founding command enforces) and the room to build in capacity units.
 * CEO only.
 */
export async function GET(request: Request, { params }: RouteParams) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;

    const url = new URL(request.url);
    const requestedLane = url.searchParams.get("sectorType");
    const modeParam = url.searchParams.get("mode") ?? "unowned";
    const mode: SuggestionMode = modeParam === "playerCorp" ? "playerCorp" : "unowned";
    const ownershipParam = url.searchParams.get("ownership") ?? "all";
    const ownership: OwnershipFilter =
      ownershipParam === "owned" ? "owned" : ownershipParam === "unowned" ? "unowned" : "all";
    // Optional comma-separated country filter. When set, the top-N is taken
    // WITHIN these countries (revealing markets outside the global top-N);
    // `availableCountries` in the response always lists every country with a
    // market in this sector, so the UI can show all of them regardless.
    const countrySet = new Set(
      (url.searchParams.get("country") ?? "")
        .split(",")
        .map((c) => c.trim())
        .filter(Boolean)
    );
    // Optional deep-link pin from the state board "Build here" CTA.
    const onlyStateId = url.searchParams.get("onlyState")?.trim();
    const pinStateId = (url.searchParams.get("state") ?? "").trim() || null;

    if (!isOperatingSectorType(requestedLane)) {
      return errorResponse(400, "Invalid or missing sectorType");
    }
    const lane = requestedLane;

    const { id } = await params;
    const db = await getDb();

    const resolved = await resolveCorporation(db, id);
    if (!resolved.ok) return resolved.response;
    const { corporation } = resolved;
    const sectorType = lane;
    const marketFilter = { sectorType };

    const ceoCheck = requireCeo(corporation, auth.user);
    if (ceoCheck) return ceoCheck;

    const [gameStateDoc, gameConfigDoc, ceoChar] = await Promise.all([
      gameStateCollection(db).findOne({ _id: "current" }),
      gameConfigCollection<{
        _id: string;
        retailDemandTransitionStartTurn?: number;
        retailDemandTransitionTurns?: number;
        capexLiveBomStage?: number;
        capexLiveBomStartTurn?: number;
        materialCapexStage?: number;
      }>(db).findOne(
        { _id: "default" },
        {
          projection: {
            retailDemandTransitionStartTurn: 1,
            retailDemandTransitionTurns: 1,
            capexLiveBomStage: 1,
            capexLiveBomStartTurn: 1,
            materialCapexStage: 1,
          },
        }
      ),
      corporation.ceoId
        ? charactersCollection(db).findOne(
            { _id: corporation.ceoId },
            { projection: { "stats.businessAcumen": 1 } }
          )
        : Promise.resolve(null),
    ]);
    const currentTurn = gameStateDoc?.currentTurn ?? 0;

    // Greenfield Retail builds are deliberately unavailable while the legacy
    // supply-derived demand is fading out. Reject before calculating and
    // presenting opportunities so the modal explains the pause instead of
    // inviting a build that the command will later refuse. Competitor mode is
    // still available because sector attacks transfer existing plants; its rows
    // carry the pause as their entry verdict instead.
    let retailPauseTurnsRemaining: number | null = null;
    if (sectorType === "retail") {
      if (retailCapacityExpansionPaused(gameConfigDoc, currentTurn)) {
        retailPauseTurnsRemaining = retailDemandTransitionTurnsRemaining(
          gameConfigDoc,
          currentTurn
        );
        if (mode === "unowned") {
          return errorResponse(
            409,
            `New Retail sectors are paused while consumer demand is rebalanced (${retailPauseTurnsRemaining} turns remaining). Existing stores and plant transfers still operate normally.`
          );
        }
      }
    }

    // Funded markets use the same per-output sizing as local expansion below.
    // The legacy weighted appetite remains only for worlds without funded books.
    const supplyMix = getEffectiveStrategyRates(
      sectorType,
      "standard",
      null,
      null,
      currentTurn,
      resolvePresetIdFromGameState(gameStateDoc),
      gameStateDoc?.hardwareInputReliefStartTurn
    ).supply;
    const { ObjectId } = await import("mongodb");
    const liquidCapital = corporation.liquidCapital ?? 0;
    const warmRefPromise = peekTurnReferenceData(db, currentTurn);
    const warmRefData = warmRefPromise ? await warmRefPromise : null;
    const fxByCurrency = warmRefData
      ? authoritativeCurrencyRates(warmRefData.exchangeRateDocs)
      : await loadFxRatesByCurrency(db);
    const corpFx = fxRateForCorpFromMap(corporation, fxByCurrency);
    const liquidCurrencyCode = resolveCorpLiquidCurrencyCode(corporation);
    // Unrounded for the entry verdict so it compares exactly what the command does.
    const liquidCapitalAnchorExact = corpLiquidCapitalToAnchor(liquidCapital, corporation, corpFx);
    const liquidCapitalAnchor = Math.round(liquidCapitalAnchorExact);

    let stateIds: string[];
    // New-market mode reads every region once and reuses the rows below.
    let allStates: Pick<State, "_id" | "name" | "countryId">[] | null = null;

    if (onlyStateId) {
      stateIds = [onlyStateId];
    } else if (mode === "playerCorp") {
      // Find states where competitor corps operate in this sector type
      const competitorSectors = await corporateSectorsCollection(db)
        .find({
          ...marketFilter,
          corporationId: { $ne: corporation._id },
        })
        .project<{ stateId: string }>({ stateId: 1 })
        .toArray();

      stateIds = [...new Set(competitorSectors.map((s) => s.stateId))];
    } else {
      // Every region is a candidate: the goods market decides whether it pays.
      allStates = warmRefData
        ? warmRefData.allStates
        : await statesCollection(db)
            .find({}, { projection: { _id: 1, name: 1, countryId: 1 } })
            .toArray();
      const laneId = laneIdentities().filter((l) => l.lane === lane);
      stateIds = enumerateCandidateBuckets(
        allStates.map((st) => st._id),
        new Set(),
        laneId
      ).map((b) => b.stateId);
    }

    if (stateIds.length === 0) {
      return NextResponse.json({
        suggestions: [],
        availableCountries: [],
        liquidCapital: liquidCapitalAnchor,
        liquidCapitalLocal: liquidCapital,
        liquidCurrencyCode,
      });
    }

    // Fetch all relevant data for the candidate states in parallel
    const [states, ownedSectors, siblingCorpSectors, legacyTech] = await Promise.all([
      allStates
        ? Promise.resolve(allStates)
        : statesCollection(db)
            .find({ _id: { $in: stateIds } }, { projection: { _id: 1, name: 1, countryId: 1 } })
            .toArray(),
      corporateSectorsCollection(db)
        .find({ corporationId: corporation._id, ...marketFilter, stateId: { $in: stateIds } })
        .project<{ _id: string; stateId: string }>({ _id: 1, stateId: 1 })
        .toArray(),
      corporateSectorsCollection(db)
        .find({ ...marketFilter, stateId: { $in: stateIds } })
        .project<{
          corporationId: string;
          stateId: string;
          revenue: number;
          buildQueue?: SectorBuildOrder[];
        }>({
          corporationId: 1,
          stateId: 1,
          revenue: 1,
          buildQueue: 1,
        })
        .toArray(),
      loadLegacyTechContext(db, { startingYear: gameStateDoc?.startingYear }),
    ]);

    // Loaded in competitor mode too: a command-economy row there is still shown,
    // but its entry verdict must say it is closed.
    const candidateCountryIds = [...new Set(states.map((s) => s.countryId))];
    const commandEconomyBlockedCountriesPromise = loadCommandEconomyBlockedCountries(
      db,
      candidateCountryIds
    );
    const backgroundCountriesPromise =
      candidateCountryIds.length > 0
        ? countryGameStatesCollection(db)
            .find(
              { _id: { $in: candidateCountryIds as CountryId[] }, backgroundCountry: true },
              { projection: { _id: 1 } }
            )
            .toArray()
            .then((rows) => new Set(rows.map((row) => row._id)))
        : Promise.resolve(new Set<CountryId>());

    // Fetch competitor corporation details by ObjectId
    const competitorCorpIds = [
      ...new Set(
        siblingCorpSectors
          .filter((s) => s.corporationId.toString() !== corporation._id.toString())
          .map((s) => s.corporationId.toString())
      ),
    ];
    const validCompetitorIds = competitorCorpIds
      .filter((cid) => ObjectId.isValid(cid))
      .map((cid) => new ObjectId(cid));
    const competitorCorpsPromise =
      validCompetitorIds.length > 0
        ? corporationsCollection(db)
            .find({ _id: { $in: validCompetitorIds } })
            .project<{
              _id: { toString(): string };
              name: string;
              sequentialId?: number;
              logoUrl?: string;
              brandColor?: string;
              countryId?: string;
              liquidCurrencyCode?: string;
            }>({
              _id: 1,
              name: 1,
              sequentialId: 1,
              logoUrl: 1,
              brandColor: 1,
              countryId: 1,
              liquidCurrencyCode: 1,
            })
            .toArray()
        : Promise.resolve([]);
    const [commandEconomyBlockedCountries, backgroundCountries] = await Promise.all([
      commandEconomyBlockedCountriesPromise,
      backgroundCountriesPromise,
    ]);

    // Command economies and background nations are closed to private sector
    // construction, so their states are excluded from new-market candidates.
    // Competitor mode keeps them with their blocked entry verdict.
    const eligibleStates = states.filter(
      (state) =>
        mode !== "unowned" ||
        (!commandEconomyBlockedCountries.has(state.countryId as CountryId) &&
          !backgroundCountries.has(state.countryId as CountryId))
    );

    // Build lookup maps
    const stateMap = new Map(eligibleStates.map((s) => [s._id, s]));

    // Every country with a candidate market in this sector (pre-filter), so the
    // UI can offer all of them as filter chips, not just the global top-N.
    const availableCountries = [
      ...new Set(eligibleStates.map((s) => s.countryId).filter(Boolean)),
    ].sort();
    const ownedStateMap = new Map(ownedSectors.map((s) => [s.stateId, s._id.toString()]));
    const candidates = eligibleStates.filter((state) => {
      if (countrySet.size && !countrySet.has(state.countryId)) return false;
      const owned = ownedStateMap.has(state._id);
      return ownership === "all" || (ownership === "owned" ? owned : !owned);
    });
    stateIds = candidates.map((state) => state._id);

    const candidateOutputMultiplier = buildAdviceOutputMultiplier({
      sector: { sectorType },
      supply: supplyMix,
      owner: corporation,
      techEnabled: gameStateDoc?.sectorTechTreesEnabled === true,
      legacyTech,
      turn: currentTurn,
      preset: resolvePresetIdFromGameState(gameStateDoc),
    });

    // ─── Plants: what entering this market actually costs and delivers ───────
    //
    // Founding is a FIRST BUILD (see expandSector): an entry fee
    // plus a discounted starter build that ARRIVES after a construction lag.
    //
    // Priced through `quoteFoundingEntry` with tech effects from
    // `loadFoundingTechEffects`, the exact pair expandSector charges with, so
    // the modal's quote and the command's charge cannot drift. A preview that
    // disagrees with the confirm is worse than no preview.

    const currentYear =
      gameStateDoc?.currentYear ??
      STARTING_YEAR + Math.floor((Math.max(1, currentTurn) - 1) / TURNS_PER_YEAR);
    const worldPreset = resolvePresetIdFromGameState(gameStateDoc);
    const uniqueCountryIds = [...new Set(candidates.map((s) => s.countryId))];
    const capexBomCommoditySet = new Set<string>(CAPEX_BOM_COMMODITIES);

    const [
      competitorCorpsById,
      buildRoom,
      restrictedHosts,
      techEffects,
      nationalShareByCountry,
      primeRateByCountry,
      costOfLivingDocs,
      capexBomPriceDocs,
    ] = await Promise.all([
      competitorCorpsPromise,
      loadBuildRoomContext(db, { world: gameStateDoc, supply: supplyMix, markets: candidates }),
      (async () => {
        const restrictions = await activeForeignOperationsRestrictionsForHosts(db, {
          hostCountryIds: candidates
            .filter((state) => !ownedStateMap.has(state._id))
            .map((state) => state.countryId) as CountryId[],
          sectorType,
          currentTurn,
        });
        const restricted = new Set<string>();
        if (restrictions.length) {
          const controllers = await loadForeignOperationsControllers(db, [corporation._id]);
          const ids = new Set(controllers.get(corporation._id.toString()));
          for (const row of restrictions) {
            if (ids.has(row.corporationId.toString())) restricted.add(row.hostCountryId);
          }
        }
        return restricted;
      })(),
      loadFoundingTechEffects(db, corporation, sectorType, currentYear, legacyTech),
      fetchCorporationNationalSectorSharesByCountry(db, {
        corporationId: corporation._id,
        sectorType,
        countryIds: uniqueCountryIds as CountryId[],
      }),
      warmRefData
        ? Promise.resolve(
            resolveCountryPrimeRatesFromBanks(
              uniqueCountryIds as CountryId[],
              warmRefData.centralBanks
            )
          )
        : resolveCountryPrimeRates(db, uniqueCountryIds as CountryId[]),
      macroMetricsCollection(db)
        .find(
          { _id: { $in: stateIds } },
          {
            projection: {
              "economic.costOfLiving": 1,
              "economic.laborForce": 1,
              "economic.labourDemand": 1,
              "economic.labourTightness": 1,
              labourEmployment: 1,
            },
          }
        )
        .toArray(),
      warmRefData
        ? Promise.resolve(
            warmRefData.commodityPrices.filter((doc) => capexBomCommoditySet.has(doc.commodity))
          )
        : commodityPricesCollection(db)
            .find(
              { commodity: { $in: [...CAPEX_BOM_COMMODITIES] } },
              { projection: { commodity: 1, basePrice: 1, globalPrice: 1, nationalPrices: 1 } }
            )
            .toArray(),
    ]);

    const corpRefMap = new Map(competitorCorpsById.map((c) => [c._id.toString(), c]));
    const competitorFxByCorpId = new Map(
      competitorCorpsById.map((c) => [
        c._id.toString(),
        {
          code: resolveCorpLiquidCurrencyCode(c),
          rate: fxRateForCorpFromMap(c, fxByCurrency),
        },
      ])
    );

    const countrySharedDemand = supplyMixSharesCountryDemand(supplyMix, buildRoom?.funded);
    const demandGapUnitsByState = new Map<string, number>();
    const demandGapUnitsByCountry = new Map<string, number>();
    const demandGapUnitsFor = (stateId: string, countryId: string): number => {
      const cache = countrySharedDemand ? demandGapUnitsByCountry : demandGapUnitsByState;
      const key = countrySharedDemand ? countryId : stateId;
      const cached = cache.get(key);
      if (cached !== undefined) return cached;
      const gap = buildRoom.demandGapUnits(supplyMix, stateId, countryId);
      cache.set(key, gap);
      return gap;
    };

    const baseQuoteInputs: FoundingQuoteInputs = {
      sectorType,
      preset: worldPreset,
      currentYear,
      eraUnitScale: getEraUnitScale(worldPreset),
      techExpansionDiscount: techEffects.expansionDiscount,
      techGrowthCostMultiplier: techEffects.growthCostMultiplier,
      techDominanceShield: techEffects.dominanceShield,
      nationalMarketSharePercent: 0,
      primeRate: 0,
      acumen: ceoChar?.stats?.businessAcumen ?? NEUTRAL_STAT,
      hostCostOfLivingIndex: null,
    };
    // Fee, starter size and build time do not vary by state.
    const envelopeQuote: FoundingQuote = quoteFoundingEntry(baseQuoteInputs);
    // Crew the starter plant wants at full staffing: the same headcount rule
    // (laborIntensity x units) the sector page's plant panel shows, so the
    // picker's jobs figure matches what the built sector will display.
    const envelopeStarterWorkers = Math.round(
      laborIntensity(sectorType, currentYear, baseQuoteInputs.eraUnitScale, null) *
        envelopeQuote.starterUnits
    );
    const quoteByState = new Map<string, FoundingQuote>();
    const costOfLivingByState = new Map(
      costOfLivingDocs.map((d) => [d._id, d.economic?.costOfLiving?.value ?? null])
    );

    // Regional hiring pool per state: `jobseekers` counts the residents
    // without a corporate or background job, the pool a new plant actually
    // hires from, rather than the whole labour force. Tightness is the same
    // effective staffing tightness the sector page's labour panel shows.
    const labourByState = new Map<
      string,
      {
        jobseekers: number | null;
        labourForce: number | null;
        labourDemand: number | null;
        tightness: number | null;
      }
    >(
      costOfLivingDocs.map((d) => {
        const labourForce = d.economic?.laborForce?.value ?? null;
        const labourDemand = d.economic?.labourDemand?.value ?? null;
        const employment = d.labourEmployment;
        const corporateEmployed = employment?.corporateEmployed ?? null;
        const backgroundEmployed = employment?.backgroundEmployed ?? null;
        const jobseekers =
          labourForce != null && corporateEmployed != null && backgroundEmployed != null
            ? Math.max(0, Math.round(labourForce - corporateEmployed - backgroundEmployed))
            : null;
        return [
          d._id,
          {
            jobseekers,
            labourForce: labourForce != null ? Math.round(labourForce) : null,
            labourDemand: labourDemand != null ? Math.round(labourDemand) : null,
            tightness: effectiveStaffingTightness(
              d.economic?.labourTightness?.value ?? null,
              employmentStaffingTightness(employment)
            ),
          },
        ];
      })
    );
    const materialCapexEnabled = (gameConfigDoc?.materialCapexStage ?? 0) >= 1;
    const capexLiveBomShare = resolveLiveCapexBomShare(gameConfigDoc, currentTurn);
    const livePricesByCountry = new Map(
      uniqueCountryIds.map((countryId) => [
        countryId,
        resolveCapexLivePriceMap(capexBomPriceDocs, countryId, baseQuoteInputs.eraUnitScale),
      ])
    );
    const liveBomIndexByCountry = new Map(
      uniqueCountryIds.map((countryId) => [
        countryId,
        sectorBomLivePriceIndex(
          sectorType,
          livePricesByCountry.get(countryId),
          baseQuoteInputs.eraUnitScale
        ),
      ])
    );

    for (const state of candidates) {
      quoteByState.set(
        state._id,
        quoteFoundingEntry({
          ...baseQuoteInputs,
          // National dominance still follows the incumbent into a new state.
          nationalMarketSharePercent: nationalShareByCountry.get(state.countryId as CountryId) ?? 0,
          primeRate: primeRateByCountry.get(state.countryId) ?? 0,
          hostCostOfLivingIndex: costOfLivingByState.get(state._id) ?? null,
          liveBomPriceIndex: liveBomIndexByCountry.get(state.countryId) ?? 1,
          liveBomShare: capexLiveBomShare,
          materialCapexEnabled,
          livePrices: livePricesByCountry.get(state.countryId),
        })
      );
    }

    // World-wide corporation-actions pause, the same check the command's guard runs.
    const actionsPause = corporationActionsPause(gameStateDoc);

    // Group siblings by stateId for competitor lookup
    // Capacity every operator still has under construction here, by state.
    const buildQueueTurn = currentTurn;
    const queuedUnitsByState = new Map<string, number>();
    for (const s of siblingCorpSectors) {
      const queued = queuedUndeliveredUnits(s.buildQueue, buildQueueTurn);
      if (queued > 0)
        queuedUnitsByState.set(s.stateId, (queuedUnitsByState.get(s.stateId) ?? 0) + queued);
    }
    // Country-shared lanes net off every plant under construction in the
    // country, read the same way the state board reads it.
    const queuedUnitsByCountry =
      countrySharedDemand && !buildRoom?.funded
        ? await loadCountryQueuedUnits(
            db,
            marketFilter,
            candidates.map((s) => s.countryId),
            buildQueueTurn
          )
        : new Map<string, number>();
    const countryDemandEstimateByCountry = new Map<string, number>();
    const siblingsByState = new Map<string, typeof siblingCorpSectors>();
    for (const s of siblingCorpSectors) {
      if (!siblingsByState.has(s.stateId)) siblingsByState.set(s.stateId, []);
      siblingsByState.get(s.stateId)!.push(s);
    }

    const ranked = stateIds
      .map((stateId) => {
        const state = stateMap.get(stateId);
        if (!state) return null;

        const stateQuote = quoteByState.get(stateId);
        const starterBuildCostAnchor = stateQuote?.starterBuildAnchor ?? 0;
        // The price of entry is fee + starter build, so afford is checked
        // against what is actually charged.
        const foundingBaseAnchor = stateQuote?.baseCostAnchor ?? 0;
        const foundingTotalAnchor =
          foundingBaseAnchor +
          corpToSectorCountrySpread(corporation, state.countryId, foundingBaseAnchor).spreadAnchor;
        const canAfford = liquidCapitalAnchorExact >= foundingTotalAnchor;
        const ownedSectorId = ownedStateMap.get(stateId) ?? null;
        // The founding command's own rules, in its order.
        const entry = evaluateMarketEntry({
          actionsPausedMessage: actionsPause?.message ?? null,
          nppControlled: corporation.ceoType === "npp",
          isBackgroundCountry: backgroundCountries.has(state.countryId as CountryId),
          commandEconomy: commandEconomyBlockedCountries.has(state.countryId as CountryId),
          foreignRestricted: !ownedSectorId && restrictedHosts.has(state.countryId),
          alreadyOperating: ownedSectorId != null,
          retailPauseTurnsRemaining,
          liquidCapitalAnchor: liquidCapitalAnchorExact,
          entryCostAnchor: foundingTotalAnchor,
        });

        // Build competitor list for this state
        const stateSiblings = siblingsByState.get(stateId) ?? [];
        const competitors = stateSiblings
          .filter((s) => s.corporationId.toString() !== corporation._id.toString())
          .map((s) => {
            const ref = corpRefMap.get(s.corporationId.toString());
            const fx = competitorFxByCorpId.get(s.corporationId.toString());
            return {
              corpId: s.corporationId.toString(),
              name: ref?.name ?? "Unknown",
              sequentialId: ref?.sequentialId ?? null,
              logoUrl: ref?.logoUrl ?? null,
              brandColor: ref?.brandColor ?? null,
              revenue: Math.round(readCorpEconomicAnchor(s.revenue, fx?.code, fx?.rate ?? 1)),
            };
          });

        const totalCompetitorRevenue = competitors.reduce((sum, c) => sum + c.revenue, 0);
        // Room to build in capacity units: the state's own figure, or the
        // country-wide one when this lane's outputs all sell into the shared
        // national book. Same `buildRoomUnits` figure the state board shows.
        const buildDemand = buildRoom?.demandRows?.(
          supplyMix,
          state._id,
          state.countryId,
          candidateOutputMultiplier
        );
        const roomToBuildUnits = buildDemand
          ? fullMixBuildRoom(buildDemand)
          : ((countrySharedDemand
              ? countryDemandEstimateByCountry.get(state.countryId)
              : undefined) ??
            buildRoomUnits(
              demandGapUnitsFor(state._id, state.countryId),
              countrySharedDemand
                ? (queuedUnitsByCountry.get(state.countryId) ?? 0)
                : (queuedUnitsByState.get(state._id) ?? 0)
            ));

        if (countrySharedDemand && roomToBuildUnits != null) {
          countryDemandEstimateByCountry.set(state.countryId, roomToBuildUnits);
        }
        return {
          stateId,
          stateName: state.name,
          countryId: state.countryId,
          starterBuildCostAnchor: Math.round(starterBuildCostAnchor),
          foundingTotalAnchor,
          canAfford,
          ownedSectorId,
          competitors,
          totalCompetitorRevenue,
          // Whether the founding command would accept this market now, and why not.
          entry,
          roomToBuildUnits,
          roomScope: countrySharedDemand ? "country" : "state",
          buildDemand,
          buildDemandTurn: buildRoom?.demandTurn,
          // State hiring pool for the jobs readout on the review card.
          labour: labourByState.get(stateId) ?? null,
        };
      })
      .filter((s): s is NonNullable<typeof s> => s !== null)
      .sort((a, b) =>
        mode === "playerCorp"
          ? b.totalCompetitorRevenue - a.totalCompetitorRevenue
          : // A market the corporation cannot enter now (cannot afford, or closed
            // by a rule) is not the best next sector. Keep enterable markets
            // first, then compare the room to build.
            Number(b.entry.canEnter) - Number(a.entry.canEnter) ||
            (b.roomToBuildUnits ?? 0) - (a.roomToBuildUnits ?? 0) ||
            a.foundingTotalAnchor - b.foundingTotalAnchor ||
            a.stateName.localeCompare(b.stateName)
      );
    const suggestions = pinStateInTopSuggestions(ranked, pinStateId, 5);

    return NextResponse.json({
      suggestions,
      countrySharedDemand,
      countryDemandEstimates: countrySharedDemand
        ? [...countryDemandEstimateByCountry].map(([countryId, roomToBuildUnits]) => ({
            countryId,
            roomToBuildUnits,
          }))
        : [],
      availableCountries,
      liquidCapital: liquidCapitalAnchor,
      // Company cash in its own currency, the figure the Overview and Finance tabs show.
      liquidCapitalLocal: liquidCapital,
      liquidCurrencyCode,
      // Founding quote. Constant across states, unlike the build cost, so it
      // rides on the envelope rather than being repeated per row.
      starterUnits: envelopeQuote ? Math.round(envelopeQuote.starterUnits) : null,
      foundingFeeAnchor: envelopeQuote ? envelopeQuote.entryFeeAnchor : null,
      foundingBuildTurns: envelopeQuote ? envelopeQuote.buildTurns : null,
      // Jobs the starter plant creates at full staffing (default strategy).
      starterWorkers: envelopeQuote ? envelopeStarterWorkers : null,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}
