/**
 * NPP mining autopilot retools eligible mines and places mines on shortage deposits.
 * processExtractionAutoStrategy ranks recipes using lagged markets and deposit room,
 * preserving player ownership, transition cooldowns and per-turn change limits.
 */
import { ObjectId, type AnyBulkWriteOperation, type Db } from "mongodb";
import type {
  CommodityPrice,
  Corporation,
  CorporateSector,
  SectorBuildOrder,
  StateResourceCapacity,
} from "@/lib/db/types";
import type { NppEntryViabilityMode } from "@/lib/db/types/gameState";
import {
  EXTRACTABLE_RESOURCES,
  type CommodityType,
  type ExtractableResource,
} from "@/lib/constants/commodities";
import { SECTOR_STRATEGIES, STRATEGY_COOLDOWN_TURNS } from "@/lib/constants/sectorStrategies";
import { isUngatedStrategy } from "@/lib/constants/techTree/strategyAvailability";
import {
  getExtractionStrategyResources,
  isExtractionStrategyZeroYield,
} from "@/lib/corporations/extractionStrategyAvailability";
import {
  decideExtractionStrategySwitch,
  type CapacityHeadroomFn,
  type LaggedPriceRatioFn,
} from "@/lib/turn/npp/strategyExpectedRevenue";
import { retoolRescaleFields } from "@/lib/corporations/retoolRescale";
import { capInputPriceRatioAtWorld } from "@/lib/corporations/physicalPnl";
import { isMarketSystemMode, marketAtLeast } from "@/lib/market/featureFlag";
import {
  expectedSellableShare,
  createStrategyForecaster,
  type StrategyContributionContext,
} from "@/lib/turn/npp/rules/strategyContribution";
import { bookFor, loadReachableBooks } from "@/lib/trade/queries/loadReachableBooks";
import { reachableSellableDemand } from "@/lib/trade/reachableBook";
import type { CountryId } from "@/lib/constants/countries";
import {
  generateNppCorpName,
  spawnNppCorporation,
  NPP_CAPITAL_STATES,
} from "@/lib/admin/spawnNppCorporation";
import { loadPrivateEnterpriseBlockedCountries } from "@/lib/economy/queries/privateEnterpriseGate";
import { ESSENTIAL_SHORTAGE_SCORE } from "@/lib/turn/npp/marketSignals";
import { isParentDirectedStrategyProtected } from "@/lib/turn/npp/rules/parentDirectedStrategy";
import { getCorporationsCollection } from "@/lib/db/collections/corporations";
import { getCorporateSectorsCollection } from "@/lib/db/collections/corporateSectors";
import { getGameStateCollection } from "@/lib/db/collections/gameState";
import { nppSoldShare, soldShareWorldOf } from "@/lib/turn/npp/rules/fundedSellThrough";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { commodityPricesCollection } from "@/lib/db/repositories/commodityPrices";
import { stateResourceCapacityCollection } from "@/lib/db/repositories/stateResourceCapacity";
import { logger } from "@/lib/observability/logger";

const NPC_CORPORATION_USER_ID = new ObjectId("000000000000000000000000");

/**
 * Lagged price ratio for auto-strategy scoring: host reachable book, then
 * national, then global. Unpriced commodities return null and the scorer
 * treats that as a neutral 1.
 */
type ExtractionPriceDoc = Pick<
  CommodityPrice,
  | "commodity"
  | "globalSupply"
  | "globalDemand"
  | "stateSupply"
  | "globalPrice"
  | "basePrice"
  | "nationalPrices"
  | "reachablePrices"
  | "stateInputAvailability"
>;

function laggedPriceRatioForCountry(
  doc: ExtractionPriceDoc | undefined,
  countryId: string | undefined
): number | null {
  if (!doc || !doc.basePrice) return null;
  const price =
    (countryId ? doc.reachablePrices?.[countryId] : undefined) ??
    (countryId ? doc.nationalPrices?.[countryId] : undefined) ??
    doc.globalPrice;
  if (!price || !Number.isFinite(price)) return null;
  const ratio = price / doc.basePrice;
  return Number.isFinite(ratio) ? ratio : null;
}

function capacityRescaleUpdate(
  sector: {
    capitalStock?: number;
    buildQueue?: SectorBuildOrder[];
    otherOpexPerUnitAnchor?: number;
  },
  fromStrategyId: string | null | undefined,
  toStrategyId: string | null | undefined,
  plantsEnabled: boolean
): ReturnType<typeof retoolRescaleFields> {
  // Same helper the player command uses, so `anchor × units` is invariant
  // across the mix change (D9 RPU normalization plus physical opex).
  return retoolRescaleFields({
    sectorType: "extraction",
    fromStrategyId,
    toStrategyId,
    plantsEnabled,
    capitalStock: sector.capitalStock,
    buildQueue: sector.buildQueue,
    otherOpexPerUnitAnchor: sector.otherOpexPerUnitAnchor,
  });
}

/**
 * Extraction auto strategy adoption. Capacity is enforced per state, and the
 * shortage commodities (copper/rare_earth/timber) have large idle headroom in
 * states where broad-mix ("standard") miners sit: they extract copper at rate
 * 0.15 instead of the focused 0.72. Pass 1 nudges NPP-owned standard extraction
 * sectors that sit on a shortage deposit with per-state headroom onto the
 * matching focused mining strategy, gradually, so real utilization rises and the
 * capacity haircut recedes at its source rather than being masked by the floor.
 *
 * Self-limiting: only global-shortage resources (S/D < SHORTAGE_SD) are targeted
 * and only states with headroom (stateSupply < capacity) are eligible, both read
 * fresh each run, so as conversions lift supply the resource stops qualifying,
 * which doubles as a glut guard.
 *
 * Pass 2: NPP-run miners are additionally re-scored every run by normalized
 * expected contribution: damped output prices, deposit headroom, lagged aggregate
 * sellability and input availability, with variable input bills in plants mode.
 * Below clearing, prices are global; at clearing and above, reachable prices fall
 * back to global prices. Off retains the legacy raw-price score. A meaningfully
 * better recipe can move a miner out of an unsupported deposit. Player-CEO
 * sectors are never touched by either retool pass. Same flag and cadence as pass 1.
 *
 * Pass 3 places a new NPP extraction corporation through the shared founding core
 * when a genuine global shortage has idle state deposit capacity and the state has
 * no extraction sector that can be re-pointed. Placement has its own cap, separate
 * from retools, because each placement creates a corporation.
 *
 * There is no generic (non-extraction) pass here: a generic retool would start a
 * transition and 24-turn cooldown on global prices before
 * `nppCorporationBehavior` section 2e re-scores the same sector on reachable
 * prices. Generic retools belong to 2e.
 */
export const EXTRACTION_AUTO_STRATEGY_CADENCE_TURNS = 4;
// Seven direct shortage retools plus the existing three expected-revenue
// retools cap fleet changes at ten per turn. That can unwind a chronic shortage
// without making a 1959 mining fleet change trades all at once.
// New mine placement has its own lower cap because each placement founds a corp.
export const EXTRACTION_AUTO_STRATEGY_MAX_PER_RUN = 4;
export const EXTRACTION_AUTO_STRATEGY_PLACEMENT_MAX_PER_RUN = 3;
export const EXTRACTION_AUTO_STRATEGY_SHORTAGE_SD = 0.6; // global S/D below this = shortage
/**
 * Placement uses a looser shortage gate than retooling, deliberately.
 *
 * Retooling redirects an EXISTING miner and blends over a 12-turn transition,
 * so several of them in flight commit supply the S/D gate cannot see yet: that
 * is the overshoot vector and it keeps the strict gate. Placement starts a new
 * miner on a deposit nobody is working, is capped per run, per state and per
 * country, and permanently drains its own candidate pool, so it is safe to fire
 * on merely-short resources. At the 0.6 retool gate placement would be inert on
 * the live world (coal 0.67 and timber 0.67 are the worst extractables today),
 * which would leave every idle deposit idle.
 */
export const EXTRACTION_AUTO_STRATEGY_PLACEMENT_SHORTAGE_SD = 0.78;
export const EXTRACTION_STATE_HEADROOM_FRACTION = 0.98; // state must sit below this × capacity
/**
 * Price gate shared with NPP foundings: a resource whose lagged world price is
 * at or above this multiple of base is short for retool and placement purposes
 * even when its S/D sits above the S/D gates. S/D alone missed rare earth at
 * 0.67 S/D and 2.3x base, so no retool or placement ever answered it.
 */
export const EXTRACTION_AUTO_STRATEGY_SHORTAGE_PRICE_RATIO = ESSENTIAL_SHORTAGE_SCORE;
/** Dead-deposit NPP mines with no viable recipe mothballed per run. */
export const EXTRACTION_DEAD_DEPOSIT_MOTHBALL_MAX_PER_RUN = 3;

/**
 * Shortage weight for a resource: the larger of the S/D gap and the price gap
 * (1 - 1/price ratio). Both read 0 at balance, so either signal alone ranks a
 * resource and a well-supplied cheap resource ranks nowhere.
 */
export function extractionShortageWeight(sd: number, priceRatio: number | null): number {
  const sdGap = Number.isFinite(sd) ? 1 - sd : 0;
  const priceGap =
    priceRatio != null && Number.isFinite(priceRatio) && priceRatio > 0 ? 1 - 1 / priceRatio : 0;
  return Math.max(0, sdGap, priceGap);
}

/** True when a resource is short on S/D or priced at the shared shortage bar. */
export function isExtractionShortage(
  sd: number,
  priceRatio: number | null,
  sdThreshold: number
): boolean {
  return (
    sd < sdThreshold ||
    (priceRatio != null &&
      Number.isFinite(priceRatio) &&
      priceRatio >= EXTRACTION_AUTO_STRATEGY_SHORTAGE_PRICE_RATIO)
  );
}
/**
 * Idle deposit room ranked by value: units times the resource's base price.
 * Deposits are stated in each resource's own physical unit, so a raw unit
 * count ranks a 25-per-unit gas field or a 120-per-unit iron field thousands
 * of times above a 21,000-per-unit rare earth deposit of the same worth. Raw
 * ranking let iron, coal and gas take every retool and placement slot while
 * rare earth sat short at 2.6x base. Plant nameplate is value-normalized
 * (retoolRescaleFields), so value is also what a new or retooled mine adds.
 * A missing base price ranks on raw units.
 */
export function extractionHeadroomValue(units: number, basePrice: number | undefined): number {
  const price =
    typeof basePrice === "number" && Number.isFinite(basePrice) && basePrice > 0 ? basePrice : 1;
  return Math.max(0, units) * price;
}
export const NPP_RESTRATEGIZE_MAX_PER_RUN = 3; // NPP expected-revenue switches per run
export const EXTRACTION_PLACEMENT_MIN_COHORT_SIZE = 3;
export const EXTRACTION_PLACEMENT_MIN_PROFITABLE_SHARE = 0.5;

export function nppEntryViabilityModeFrom(value: unknown): NppEntryViabilityMode {
  return value === "off" || value === "enforce" ? value : "observe";
}

export interface ExtractionPlacementCohortViability {
  viable: boolean;
  observations: number;
  profitableShare: number | null;
  medianIncome: number | null;
}

/**
 * Use realized whole-corporation income as the local pre-spawn viability prior.
 * It already includes plant P&L, corporate overhead, freight, labour, policy,
 * and financing. A country with fewer than three mature extraction NPPs has no
 * useful prior and stays eligible. Once the cohort is large enough, at least
 * half must be profitable and median income must be positive before another
 * automatic mine can be founded there.
 */
export function extractionPlacementCohortViability(
  corporations: Array<Pick<Corporation, "earningsHistory">>
): ExtractionPlacementCohortViability {
  const incomes = corporations
    .map((corp) => corp.earningsHistory?.at(-1))
    .filter((income): income is number => typeof income === "number" && Number.isFinite(income))
    .sort((a, b) => a - b);
  if (incomes.length < EXTRACTION_PLACEMENT_MIN_COHORT_SIZE) {
    return {
      viable: true,
      observations: incomes.length,
      profitableShare: incomes.length
        ? incomes.filter((income) => income > 0).length / incomes.length
        : null,
      medianIncome: incomes.length ? incomes[Math.floor(incomes.length / 2)] : null,
    };
  }
  const profitableShare = incomes.filter((income) => income > 0).length / incomes.length;
  const middle = Math.floor(incomes.length / 2);
  const medianIncome =
    incomes.length % 2 === 0 ? (incomes[middle - 1] + incomes[middle]) / 2 : incomes[middle];
  return {
    viable: profitableShare >= EXTRACTION_PLACEMENT_MIN_PROFITABLE_SHARE && medianIncome > 0,
    observations: incomes.length,
    profitableShare,
    medianIncome,
  };
}

/** Per extractable resource, the focused strategy that produces it at the highest rate. */
export function focusedStrategyByResource(): Map<
  ExtractableResource,
  { id: string; supply: Partial<Record<string, number>> }
> {
  const out = new Map<
    ExtractableResource,
    { id: string; supply: Partial<Record<string, number>> }
  >();
  for (const strat of SECTOR_STRATEGIES.extraction ?? []) {
    if (strat.id === "standard" || !isUngatedStrategy(strat)) continue;
    for (const r of getExtractionStrategyResources(strat)) {
      const rate = strat.supply[r] ?? 0;
      const cur = out.get(r);
      if (!cur || rate > (cur.supply[r] ?? 0)) out.set(r, { id: strat.id, supply: strat.supply });
    }
  }
  return out;
}

export interface ExtractionAutoStrategyResult {
  converted: number;
  byResource: Record<string, number>;
  /** New NPP extraction corporations placed on idle shortage deposits. */
  placed?: number;
  placedByResource?: Record<string, number>;
  /** Countries denied another mine because their mature NPP extraction cohort loses money. */
  placementBlockedCountries?: string[];
  /** Countries that would be denied in enforce mode. Recorded in observe mode. */
  placementObservedNonviableCountries?: string[];
  placementViabilityMode?: NppEntryViabilityMode;
  /** NPP expected-revenue re-strategizations (second pass), by target strategy. */
  restrategized?: number;
  restrategizedByStrategy?: Record<string, number>;
  /** Pass 2 switches that moved a mine off a deposit it could not extract. */
  relocatedOffDeadDeposit?: number;
  /** Dead-deposit NPP mines mothballed because no recipe can produce there. */
  deadDepositMothballed?: number;
  /** Of those, mines owned by a system-run state company. */
  stateCompanyDeadDepositMothballed?: number;
  /** Always 0. The generic pass was removed; 2e owns non-extraction retools. */
  genericRestrategized?: number;
  genericByStrategy?: Record<string, number>;
  skippedReason?: string;
}

export async function processExtractionAutoStrategy(
  db: Db,
  currentTurn: number,
  preloadedGameState?: {
    lastExtractionAutoStrategyTurn?: number;
    nppEntryViabilityMode?: NppEntryViabilityMode;
    /** With producerOpening, selects the funded sold share (rules/fundedSellThrough). */
    worldEpochId?: string;
    producerOpening?: { worldEpoch: string; turn: number };
  }
): Promise<ExtractionAutoStrategyResult> {
  const lastTurn = preloadedGameState?.lastExtractionAutoStrategyTurn ?? 0;
  if (currentTurn - lastTurn < EXTRACTION_AUTO_STRATEGY_CADENCE_TURNS) {
    return { converted: 0, byResource: {}, skippedReason: "cadence" };
  }
  const placementViabilityMode = nppEntryViabilityModeFrom(
    preloadedGameState?.nppEntryViabilityMode
  );
  const soldShareWorld = soldShareWorldOf(preloadedGameState, currentTurn);

  // The autopilot skips the per-corporation tech check, so it only picks
  // methods with no tech gate.
  const strategies = (SECTOR_STRATEGIES.extraction ?? []).filter(isUngatedStrategy);
  const strategyCommodities = new Set<CommodityType>(EXTRACTABLE_RESOURCES);
  for (const strategy of strategies) {
    for (const commodity of [...Object.keys(strategy.supply), ...Object.keys(strategy.demand)]) {
      strategyCommodities.add(commodity as CommodityType);
    }
  }

  type NppCorporation = Pick<
    Corporation,
    "_id" | "countryId" | "type" | "ceoType" | "userId" | "caretakerCeo" | "earningsHistory"
  >;
  type CorpCandidate = NppCorporation &
    Pick<Corporation, "countryOwnerId" | "ownershipState" | "ceoVacant">;
  type CandidateSector = Pick<
    CorporateSector,
    | "_id"
    | "corporationId"
    | "stateId"
    | "strategyId"
    | "transitionFromStrategyId"
    | "transitionCooldownUntilTurn"
    | "parentDirectedStrategy"
    | "capitalStock"
    | "buildQueue"
    | "otherOpexPerUnitAnchor"
    | "countryId"
    | "soldFraction"
    | "producerSettlement"
    | "clearingStartTurn"
    | "throughputStartTurn"
    | "mothballed"
  >;
  const [corporations, corporateSectors] = await Promise.all([
    getCorporationsCollection(db),
    getCorporateSectorsCollection(db),
  ]);
  const [config, prices, caps, corpCandidates, candidates, reachableBooks, placementBlocked] =
    await Promise.all([
      gameConfigCollection(db).findOne(
        { _id: "default" },
        { projection: { marketSystemMode: 1, marketGovernorCap: 1 } }
      ),
      commodityPricesCollection(db)
        .find({ commodity: { $in: [...strategyCommodities] } })
        .project<ExtractionPriceDoc>({
          commodity: 1,
          globalSupply: 1,
          globalDemand: 1,
          stateSupply: 1,
          globalPrice: 1,
          basePrice: 1,
          nationalPrices: 1,
          reachablePrices: 1,
          stateInputAvailability: 1,
        })
        .toArray(),
      stateResourceCapacityCollection(db)
        .find({})
        .project({ stateId: 1, countryId: 1, resources: 1 })
        .toArray(),
      corporations
        .find({
          $or: [
            {
              ceoType: "npp",
              userId: NPC_CORPORATION_USER_ID,
              caretakerCeo: { $exists: false },
              suspended: { $ne: true },
            },
            {
              $or: [
                { countryOwnerId: { $type: "string", $not: /^$/ } },
                { ownershipState: "stateOwned" },
              ],
              ceoVacant: true,
              ceoType: { $ne: "character" },
            },
          ],
        })
        .project<CorpCandidate>({
          _id: 1,
          countryId: 1,
          type: 1,
          ceoType: 1,
          userId: 1,
          caretakerCeo: 1,
          earningsHistory: { $slice: -1 },
          countryOwnerId: 1,
          ownershipState: 1,
          ceoVacant: 1,
        })
        .toArray(),
      corporateSectors
        .find({ sectorType: "extraction" })
        .project<CandidateSector>({
          _id: 1,
          corporationId: 1,
          stateId: 1,
          strategyId: 1,
          transitionFromStrategyId: 1,
          transitionCooldownUntilTurn: 1,
          parentDirectedStrategy: 1,
          capitalStock: 1,
          otherOpexPerUnitAnchor: 1,
          countryId: 1,
          soldFraction: 1,
          "producerSettlement.worldEpoch": 1,
          "producerSettlement.turn": 1,
          "producerSettlement.offeredUnits": 1,
          "producerSettlement.soldUnits": 1,
          "producerSettlement.products.internalDeliveredUnits": 1,
          clearingStartTurn: 1,
          throughputStartTurn: 1,
          mothballed: 1,
        })
        .toArray(),
      loadReachableBooks(db),
      loadPrivateEnterpriseBlockedCountries(db),
    ]);
  const nppCorps = corpCandidates.filter(
    (corp) =>
      corp.ceoType === "npp" &&
      corp.userId?.toString() === NPC_CORPORATION_USER_ID.toString() &&
      !corp.caretakerCeo
  );
  const stateCompanies = corpCandidates.filter(
    (corp) =>
      corp.ceoVacant === true &&
      corp.ceoType !== "character" &&
      (Boolean(corp.countryOwnerId) || corp.ownershipState === "stateOwned")
  );
  const marketMode = isMarketSystemMode(config?.marketSystemMode) ? config.marketSystemMode : "off";
  const plantsEnabled = marketAtLeast(marketMode, "plants");
  const clearingEnabled = marketAtLeast(marketMode, "clearing");

  // Shortage resources (global S/D < threshold), with per-state supply for headroom.
  const shortage = new Map<
    ExtractableResource,
    { sd: number; weight: number; basePrice: number; stateSupply: Record<string, number> }
  >();
  // Per-commodity docs for the NPP expected-revenue pass. Scoring reads the
  // sector host country's reachable book (national, then global fallback) so a
  // partitioned miner is not steered by unreachable-bloc prices.
  const priceByCommodity = new Map<string, ExtractionPriceDoc>();
  // Placement reads its own, looser shortage set (see the constant's comment).
  const placementShortage = new Map<
    ExtractableResource,
    { sd: number; weight: number; basePrice: number; stateSupply: Record<string, number> }
  >();
  const stateSupplyByResource = new Map<ExtractableResource, Record<string, number>>();
  for (const cp of prices) {
    priceByCommodity.set(cp.commodity, cp);
    const r = cp.commodity as ExtractableResource;
    if (!(EXTRACTABLE_RESOURCES as readonly string[]).includes(r)) continue;
    const sd = cp.globalDemand > 0 ? cp.globalSupply / cp.globalDemand : 1;
    const priceRatio = laggedPriceRatioForCountry(cp, undefined);
    const weight = extractionShortageWeight(sd, priceRatio);
    if (isExtractionShortage(sd, priceRatio, EXTRACTION_AUTO_STRATEGY_SHORTAGE_SD)) {
      shortage.set(r, { sd, weight, basePrice: cp.basePrice, stateSupply: cp.stateSupply ?? {} });
    }
    if (isExtractionShortage(sd, priceRatio, EXTRACTION_AUTO_STRATEGY_PLACEMENT_SHORTAGE_SD)) {
      placementShortage.set(r, {
        sd,
        weight,
        basePrice: cp.basePrice,
        stateSupply: cp.stateSupply ?? {},
      });
    }
    stateSupplyByResource.set(r, cp.stateSupply ?? {});
  }

  const capByState = new Map(caps.map((c) => [c.stateId, c.resources ?? {}]));
  const focusMap = focusedStrategyByResource();

  const npcCorps = nppCorps.filter(
    (corp) =>
      corp.ceoType === "npp" &&
      !corp.caretakerCeo &&
      corp.userId?.toString() === NPC_CORPORATION_USER_ID.toString()
  );
  const nppCorpIds = new Set(npcCorps.map((corp) => corp._id.toString()));
  const extractionCorpsByCountry = new Map<string, NppCorporation[]>();
  for (const corp of npcCorps) {
    if (corp.type !== "extraction") continue;
    const countryCorps = extractionCorpsByCountry.get(corp.countryId) ?? [];
    countryCorps.push(corp);
    extractionCorpsByCountry.set(corp.countryId, countryCorps);
  }
  const placementViabilityByCountry = new Map(
    [...extractionCorpsByCountry].map(([countryId, corporations]) => [
      countryId,
      extractionPlacementCohortViability(corporations),
    ])
  );

  // ── Pass 1: standard→focused shortage conversions for NPP corps only ──────
  // Read every extraction location so placement cannot crowd an existing player
  // miner, then defensively restrict every retool to the NPP corporation set.
  type StrategyPick = {
    sector: CandidateSector;
    resource: ExtractableResource;
    strategyId: string;
    score: number;
  };
  const picks: StrategyPick[] = [];
  // A state is closed to placement for a resource only while some mine there
  // already runs (or is retooling onto) that resource's focused recipe: that
  // mine's reinvestment answers the deposit. Any other mine in the state does
  // not. The old whole-state rule closed every rare earth deposit, because each
  // already hosted an oil, iron or coal mine.
  const focusedMineKey = (stateId: string, strategyId: string) => `${stateId}|${strategyId}`;
  const focusedMines = new Set(
    candidates
      .filter((sector) => sector.strategyId != null && sector.strategyId !== "standard")
      .map((sector) => focusedMineKey(sector.stateId, sector.strategyId!))
  );
  for (const s of candidates) {
    // NPP-founded corps only. State mining enterprises carry no ceoType and are
    // deliberately OUT of scope here: they hold the largest idle deposits but
    // several are player-run (the East German one is), and a blanket predicate
    // that caught them would retool a player's mine. Their retooling stays a
    // deliberate, migration-shaped act (see the eastern-deposits migration).
    if (!nppCorpIds.has(s.corporationId?.toString() ?? "")) continue;
    if (s.strategyId != null && s.strategyId !== "standard") continue;
    if (s.transitionFromStrategyId != null) continue;
    if (s.transitionCooldownUntilTurn != null && currentTurn < s.transitionCooldownUntilTurn)
      continue;
    if (isParentDirectedStrategyProtected(s, currentTurn)) continue;
    const stateRes = capByState.get(s.stateId);
    if (!stateRes) continue; // uncapped/legacy state — leave alone
    let best: StrategyPick | null = null;
    for (const [resource, info] of shortage) {
      const cap = stateRes[resource] ?? 0;
      if (cap <= 0) continue; // state has no deposit of this shortage resource
      const stateSupplied = info.stateSupply[s.stateId] ?? 0;
      if (stateSupplied >= cap * EXTRACTION_STATE_HEADROOM_FRACTION) continue; // state already maxed → no gain
      const focus = focusMap.get(resource);
      if (!focus) continue;
      const strat = (SECTOR_STRATEGIES.extraction ?? []).find((x) => x.id === focus.id);
      if (!strat || isExtractionStrategyZeroYield(strat, stateRes)) continue;
      // Prioritise scarcest resource × most idle local deposit, by value.
      const score = info.weight * extractionHeadroomValue(cap - stateSupplied, info.basePrice);
      if (!best || score > best.score) best = { sector: s, resource, strategyId: focus.id, score };
    }
    if (best) picks.push(best);
  }

  picks.sort((a, b) => b.score - a.score);
  const chosen = picks.slice(0, EXTRACTION_AUTO_STRATEGY_MAX_PER_RUN);

  const byResource: Record<string, number> = {};
  const pendingRetools: Array<{
    sector: CandidateSector;
    fromStrategyId: string;
    toStrategyId: string;
  }> = [];
  if (chosen.length > 0) {
    pendingRetools.push(
      ...chosen.map((p) => ({
        sector: p.sector,
        fromStrategyId: "standard",
        toStrategyId: p.strategyId,
      }))
    );
    for (const p of chosen) {
      byResource[p.resource] = (byResource[p.resource] ?? 0) + 1;
      focusedMines.add(focusedMineKey(p.sector.stateId, p.strategyId));
    }
  }

  // ── Pass 2: NPP expected-revenue re-strategize (t899 misallocation) ────────
  // NPP-run miners only. Scores every extraction strategy by expected realized
  // revenue (rate × lagged price ratio × state capacity headroom) and switches
  // when the best beats the current by a meaningful margin — including OUT of a
  // focused strategy whose deposit the state can't support. Never touches
  // player-CEO sectors; rides the same flag/cadence as pass 1.
  const restrategizedByStrategy: Record<string, number> = {};
  let restrategized = 0;
  let relocatedOffDeadDeposit = 0;
  let deadDepositMothballed = 0;
  let stateCompanyDeadDepositMothballed = 0;
  // Dead-deposit mines no recipe can rescue (NPC) or that the state company
  // cannot retool on its own (see below). Mothballing stops the input bill they
  // pay for output that never reaches a buyer.
  type DeadDepositMine = Pick<CorporateSector, "_id" | "capitalStock">;
  const deadDepositMothballs: DeadDepositMine[] = [];
  const stateCompanyDeadMineIds = new Set<string>();
  const nppCountryById = new Map(npcCorps.map((c) => [c._id.toString(), c.countryId]));
  if (npcCorps.length > 0) {
    const alreadyChosen = new Set(chosen.map((p) => p.sector._id.toString()));
    const nppIds = new Set(npcCorps.map((corp) => String(corp._id)));
    const nppSectors = candidates.filter(
      (sector) =>
        nppIds.has(String(sector.corporationId)) &&
        sector.transitionFromStrategyId == null &&
        sector.mothballed !== true
    );

    // One bounded projected snapshot read for the entire NPP cohort, never per mine.
    const activeReachableBooks = clearingEnabled && nppSectors.length > 0 ? reachableBooks : null;

    const headroomForState = (stateId: string): CapacityHeadroomFn => {
      const stateRes = capByState.get(stateId);
      return (resource) => {
        if (!stateRes) return 1; // uncapped/legacy state
        const cap = stateRes[resource] ?? 0;
        if (cap <= 0) return 0;
        const supplied = stateSupplyByResource.get(resource)?.[stateId] ?? 0;
        return Math.min(1, Math.max(0, (cap - supplied) / cap));
      };
    };

    type Switch = {
      sector: (typeof nppSectors)[number];
      strategyId: string;
      improvement: number;
      deadDeposit: boolean;
    };
    type CountryPrices = Pick<
      StrategyContributionContext,
      "priceRatios" | "inputPriceRatios" | "balances" | "sellableShares"
    >;
    const pricesByCountry = new Map<string | undefined, CountryPrices>();
    const countryPrices = (countryId: string | undefined) => {
      const cached = pricesByCountry.get(countryId);
      if (cached) return cached;
      const context: CountryPrices = {
        priceRatios: {},
        inputPriceRatios: {},
        balances: {},
        sellableShares: {},
      };
      for (const [commodity, price] of priceByCommodity) {
        const key = commodity as CommodityType;
        const worldRatio = laggedPriceRatioForCountry(price, undefined);
        const reachablePrice = countryId ? price.reachablePrices?.[countryId] : undefined;
        const reachableRatio =
          typeof reachablePrice === "number" &&
          reachablePrice > 0 &&
          price.basePrice > 0 &&
          Number.isFinite(reachablePrice / price.basePrice)
            ? reachablePrice / price.basePrice
            : null;
        context.priceRatios[key] = clearingEnabled ? (reachableRatio ?? worldRatio) : worldRatio;
        context.inputPriceRatios![key] =
          reachableRatio !== null
            ? capInputPriceRatioAtWorld(worldRatio ?? undefined, reachableRatio)
            : worldRatio;
        const globalBalance = { supply: price.globalSupply, demand: price.globalDemand };
        context.balances[key] = globalBalance;
        const book = countryId ? bookFor(activeReachableBooks, countryId, key) : undefined;
        context.sellableShares[key] = expectedSellableShare(
          book ? { supply: book.supply, demand: reachableSellableDemand(book) } : globalBalance
        );
      }
      pricesByCountry.set(countryId, context);
      return context;
    };
    const availabilityByState = new Map<string, Partial<Record<CommodityType, number>>>();
    const localInputAvailability = (stateId: string) => {
      const cached = availabilityByState.get(stateId);
      if (cached) return cached;
      const values: Partial<Record<CommodityType, number>> = {};
      for (const [commodity, price] of priceByCommodity) {
        const availability = price.stateInputAvailability?.[stateId];
        if (typeof availability === "number" && Number.isFinite(availability)) {
          values[commodity as CommodityType] = availability;
        }
      }
      availabilityByState.set(stateId, values);
      return values;
    };
    // Each price context belongs to a single host country for this turn.
    // A state may appear under more than one host, so keep both parts of the key.
    type Forecast = ReturnType<typeof createStrategyForecaster>;
    const forecasts = new Map<CountryPrices, Map<string, Forecast>>();
    const switches: Switch[] = [];
    for (const s of nppSectors) {
      if (alreadyChosen.has(s._id.toString())) continue;
      if (s.transitionCooldownUntilTurn != null && currentTurn < s.transitionCooldownUntilTurn)
        continue;
      if (isParentDirectedStrategyProtected(s, currentTurn)) continue;
      // A mine on a gated method (space resources) chose it through the tech
      // tree; the autopilot cannot score it, so it leaves the mine alone.
      const onGated = (SECTOR_STRATEGIES.extraction ?? []).some(
        (x) => x.id === s.strategyId && !isUngatedStrategy(x)
      );
      if (onGated) continue;
      const countryId = s.countryId ?? nppCountryById.get(s.corporationId?.toString() ?? "");
      const priceRatioOf: LaggedPriceRatioFn = (commodity) =>
        laggedPriceRatioForCountry(priceByCommodity.get(commodity), countryId);
      const headroomOf = headroomForState(s.stateId);
      let scoreOf: Parameters<typeof decideExtractionStrategySwitch>[0]["scoreOf"];
      if (marketMode !== "off") {
        const prices = countryPrices(countryId);
        let byState = forecasts.get(prices);
        if (!byState) forecasts.set(prices, (byState = new Map()));
        let forecast = byState.get(s.stateId);
        if (!forecast) {
          forecast = createStrategyForecaster({
            ...prices,
            mode: marketMode,
            headroom: Object.fromEntries(
              EXTRACTABLE_RESOURCES.map((resource) => [resource, headroomOf(resource)])
            ),
            currentTurn,
            governorCap: config?.marketGovernorCap,
            localInputAvailability: clearingEnabled ? localInputAvailability(s.stateId) : undefined,
          });
          byState.set(s.stateId, forecast);
        }
        const starts = {
          clearingStartTurn: s.clearingStartTurn ?? undefined,
          throughputStartTurn: s.throughputStartTurn ?? undefined,
        };
        scoreOf = (strategy) => forecast(strategy, starts).score;
      }
      const currentStrategy = strategies.find((x) => x.id === (s.strategyId ?? "standard"));
      const stateRes = capByState.get(s.stateId);
      const currentZeroYield =
        stateRes !== undefined &&
        currentStrategy !== undefined &&
        isExtractionStrategyZeroYield(currentStrategy, stateRes);
      const decision = decideExtractionStrategySwitch({
        currentStrategyId: s.strategyId ?? "standard",
        strategies,
        priceRatioOf,
        headroomOf,
        soldFraction: nppSoldShare(s, soldShareWorld),
        scoreOf,
        currentZeroYield,
      });
      if (decision) {
        switches.push({
          sector: s,
          strategyId: decision.strategyId,
          improvement: decision.bestScore - decision.currentScore,
          deadDeposit: currentZeroYield,
        });
      } else if (currentZeroYield) {
        deadDepositMothballs.push(s);
      }
    }

    // A mine on a dead deposit moves before any mine that is merely improving:
    // it produces nothing where it stands.
    switches.sort(
      (a, b) => Number(b.deadDeposit) - Number(a.deadDeposit) || b.improvement - a.improvement
    );
    const chosenSwitches = switches.slice(0, NPP_RESTRATEGIZE_MAX_PER_RUN);
    if (chosenSwitches.length > 0) {
      pendingRetools.push(
        ...chosenSwitches.map((p) => ({
          sector: p.sector,
          fromStrategyId: p.sector.strategyId ?? "standard",
          toStrategyId: p.strategyId,
        }))
      );
      restrategized = chosenSwitches.length;
      relocatedOffDeadDeposit = chosenSwitches.filter((p) => p.deadDeposit).length;
      for (const p of chosenSwitches) {
        focusedMines.add(focusedMineKey(p.sector.stateId, p.strategyId));
      }
      for (const p of chosenSwitches) {
        restrategizedByStrategy[p.strategyId] = (restrategizedByStrategy[p.strategyId] ?? 0) + 1;
      }
    }
  }

  const queueRows =
    plantsEnabled && pendingRetools.length > 0
      ? await corporateSectors
          .find({ _id: { $in: pendingRetools.map((p) => p.sector._id) } })
          .project<Pick<CorporateSector, "_id" | "buildQueue">>({ _id: 1, buildQueue: 1 })
          .toArray()
      : [];
  const queueById = new Map(queueRows.map((row) => [String(row._id), row.buildQueue]));
  const retoolOps: AnyBulkWriteOperation<CorporateSector>[] = pendingRetools.map((p) => ({
    updateOne: {
      filter: { _id: p.sector._id },
      update: {
        $set: {
          strategyId: p.toStrategyId,
          transitionFromStrategyId: p.fromStrategyId,
          transitionStartTurn: currentTurn,
          transitionCooldownUntilTurn: currentTurn + STRATEGY_COOLDOWN_TURNS,
          autoStrategyAdoptedAtTurn: currentTurn,
          ...capacityRescaleUpdate(
            { ...p.sector, buildQueue: queueById.get(String(p.sector._id)) },
            p.fromStrategyId,
            p.toStrategyId,
            plantsEnabled
          ),
          updatedAt: new Date(),
        },
      },
    },
  }));

  // System-run state companies (a National Corporation with no appointed CEO)
  // on dead deposits. They are outside the retool passes on purpose: their
  // retooling stays a deliberate act, and a state company with an appointed
  // player CEO is that player's to run. But a mine whose state holds nothing
  // its recipe extracts produces nothing and still buys inputs and pays
  // labour, and state companies are exempt from every other mothball path, so
  // this is the only exit. Mothballed, never retooled; a minister can restart.
  if (stateCompanies.length > 0) {
    const stateCompanyIds = new Set(stateCompanies.map((corp) => String(corp._id)));
    const stateCompanySectors = candidates.filter(
      (sector) =>
        stateCompanyIds.has(String(sector.corporationId)) &&
        !nppCorpIds.has(String(sector.corporationId)) &&
        sector.mothballed !== true
    );
    for (const sector of stateCompanySectors) {
      const stateRes = capByState.get(sector.stateId);
      const recipe = (SECTOR_STRATEGIES.extraction ?? []).find(
        (x) => x.id === (sector.strategyId ?? "standard")
      );
      if (stateRes === undefined || !recipe) continue;
      if (!isExtractionStrategyZeroYield(recipe, stateRes)) continue;
      deadDepositMothballs.push(sector);
      stateCompanyDeadMineIds.add(sector._id.toString());
    }
  }

  // Largest dead mines first: they buy the most inputs for nothing. One shared
  // cap across NPC and state-company mines, so a fleet of them goes cold over
  // several turns, not at once. A mothballed plant is cold on both sides and
  // stays restartable.
  const mothballs = deadDepositMothballs
    .sort((a, b) => (b.capitalStock ?? 0) - (a.capitalStock ?? 0))
    .slice(0, EXTRACTION_DEAD_DEPOSIT_MOTHBALL_MAX_PER_RUN);
  if (mothballs.length > 0) {
    const now = new Date();
    retoolOps.push(
      ...mothballs.map((sector) => ({
        updateOne: {
          filter: { _id: sector._id },
          update: { $set: { mothballed: true, updatedAt: now } },
        },
      }))
    );
    deadDepositMothballed = mothballs.length;
    stateCompanyDeadDepositMothballed = mothballs.filter((sector) =>
      stateCompanyDeadMineIds.has(sector._id.toString())
    ).length;
  }
  if (retoolOps.length > 0) await corporateSectors.bulkWrite(retoolOps, { ordered: false });

  const placementCandidates: Array<{
    stateId: string;
    countryId: StateResourceCapacity["countryId"];
    resource: ExtractableResource;
    strategyId: string;
    score: number;
  }> = [];
  const placementBlockedCountries = new Set<string>();
  const placementObservedNonviableCountries = new Set<string>();
  for (const capDoc of caps) {
    // Latent nations cannot spawn pre-activation (no seeded capital region).
    // Planned-economy exclusion is NOT this filter's job: the authored
    // capital-state list carries real capitals for several planned economies
    // (CN, UKR, BLR, BAL), whose mining comes from the budget seeders as
    // SOEs. That exclusion happens below against the marketization-dial gate,
    // before any spawn attempt.
    if (!NPP_CAPITAL_STATES[capDoc.countryId as CountryId]) continue;
    for (const [resource, info] of placementShortage) {
      const cap = capDoc.resources?.[resource] ?? 0;
      if (cap <= 0) continue;
      const stateSupplied = info.stateSupply[capDoc.stateId] ?? 0;
      if (stateSupplied >= cap * EXTRACTION_STATE_HEADROOM_FRACTION) continue;
      const focus = focusMap.get(resource);
      if (!focus) continue;
      if (focusedMines.has(focusedMineKey(capDoc.stateId, focus.id))) continue;
      const cohortViability = placementViabilityByCountry.get(capDoc.countryId);
      if (placementViabilityMode !== "off" && cohortViability && !cohortViability.viable) {
        placementObservedNonviableCountries.add(capDoc.countryId);
        if (placementViabilityMode === "enforce") {
          placementBlockedCountries.add(capDoc.countryId);
          continue;
        }
      }
      placementCandidates.push({
        stateId: capDoc.stateId,
        countryId: capDoc.countryId,
        resource,
        strategyId: focus.id,
        score: info.weight * extractionHeadroomValue(cap - stateSupplied, info.basePrice),
      });
    }
  }
  placementCandidates.sort((a, b) => b.score - a.score);

  // Eligibility before attempts: a placement sited in a planned economy can
  // only ever be rejected by the command-economy rule, so drop those
  // candidates before the spawn loop rather than catching the refusal per
  // candidate. Loaded lazily - no placement candidates, no extra reads, so
  // the common turn pays nothing for this gate.
  if (placementCandidates.length > 0) {
    if (placementBlocked.size > 0) {
      for (let i = placementCandidates.length - 1; i >= 0; i--) {
        if (placementBlocked.has(placementCandidates[i]!.countryId as CountryId)) {
          placementCandidates.splice(i, 1);
        }
      }
    }
  }

  const placedByResource: Record<string, number> = {};
  const placedNames: string[] = [];
  let placed = 0;
  // One placement per state and per country per run. Candidates are keyed by
  // (state, resource), so a state holding three shortage resources would
  // otherwise absorb every placement in a single turn.
  const placedStates = new Set<string>();
  const placedCountries = new Set<string>();
  let nextCandidate = 0;
  while (
    placed < EXTRACTION_AUTO_STRATEGY_PLACEMENT_MAX_PER_RUN &&
    nextCandidate < placementCandidates.length
  ) {
    const batch: Array<{ candidate: (typeof placementCandidates)[number]; name: string }> = [];
    const batchStates = new Set<string>();
    const batchCountries = new Set<string>();
    while (
      batch.length + placed < EXTRACTION_AUTO_STRATEGY_PLACEMENT_MAX_PER_RUN &&
      nextCandidate < placementCandidates.length
    ) {
      const candidate = placementCandidates[nextCandidate++];
      if (placedStates.has(candidate.stateId) || batchStates.has(candidate.stateId)) continue;
      if (placedCountries.has(candidate.countryId) || batchCountries.has(candidate.countryId))
        continue;
      const name = generateNppCorpName(candidate.countryId, "extraction", [
        ...placedNames,
        ...batch.map((p) => p.name),
      ]);
      batch.push({ candidate, name });
      batchStates.add(candidate.stateId);
      batchCountries.add(candidate.countryId);
    }
    const results = await Promise.all(
      batch.map(async ({ candidate, name }) => {
        try {
          await spawnNppCorporation(db, {
            name,
            realName: "sector",
            type: "extraction",
            countryId: candidate.countryId,
            headquartersState: candidate.stateId,
            initialStrategyId: candidate.strategyId,
            foundedAtTurn: currentTurn,
          });
          return true;
        } catch (error) {
          logger.warn("extractionAutoStrategy", "placement failed", {
            countryId: candidate.countryId,
            stateId: candidate.stateId,
            error,
          });
          return false;
        }
      })
    );
    batch.forEach(({ candidate, name }, index) => {
      if (!results[index]) return;
      placedStates.add(candidate.stateId);
      placedCountries.add(candidate.countryId);
      placedNames.push(name);
      placed += 1;
      placedByResource[candidate.resource] = (placedByResource[candidate.resource] ?? 0) + 1;
    });
  }

  await stampRun(db, currentTurn);
  return {
    converted: chosen.length,
    byResource,
    placed,
    placedByResource,
    placementViabilityMode,
    placementObservedNonviableCountries: [...placementObservedNonviableCountries].sort(),
    placementBlockedCountries: [...placementBlockedCountries].sort(),
    restrategized,
    restrategizedByStrategy,
    relocatedOffDeadDeposit,
    deadDepositMothballed,
    stateCompanyDeadDepositMothballed,
    genericRestrategized: 0,
    genericByStrategy: {},
    ...(shortage.size === 0 &&
    chosen.length === 0 &&
    restrategized === 0 &&
    deadDepositMothballed === 0
      ? { skippedReason: "no-shortage" }
      : {}),
  };
}

async function stampRun(db: Db, currentTurn: number): Promise<void> {
  await (
    await getGameStateCollection(db)
  ).updateOne({ _id: "current" }, { $set: { lastExtractionAutoStrategyTurn: currentTurn } });
}
