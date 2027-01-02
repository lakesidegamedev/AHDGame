import { withCorporateOfficerOrCeo } from "@/lib/api/corporations/corporateOfficerAuth";
import { invalidateSectorSnapshotCache } from "@/lib/corporations/sectorSnapshotCache";
import { currentAutopilotProposal } from "@/lib/corporations/autopilotProposal";
import { loadFoundingStrategies } from "./foundingStrategies";
import {
  commitSiteCashMutation,
  ForeignOperationRestricted,
} from "@/lib/corporations/siteCashMutation";
import { firstDeliveryTurn } from "@/lib/corporations/buildDelivery";
import { requireSpendableCorporateCash } from "@/lib/api/corporations/requireSpendableCash";
import { rejectWhileTurnProcessing } from "./turnGuard";
import { loadWholePlantsOn } from "@/lib/corporations/wholePlants/stage";
import { loadCapexLiveBomContext } from "@/lib/corporations/capexLiveBom";
import { loadBuildCapexMultiplier } from "./capacityBuildBatchContext";
import {
  toMaterialBuildOrderFields,
  type MaterialBuildOrderInit,
} from "@/lib/corporations/rules/materialCapex";
import { NextResponse } from "next/server";
import { ObjectId } from "mongodb";
import { getDb } from "@/lib/mongodb";
import { getEraUnitScale } from "@/lib/constants/sectorSeedEra";
import { resolvePresetIdFromGameState } from "@/lib/world/presetId";
import { requireCorporationActionsEnabled } from "@/lib/api/requireCorporationActions";
import { requireBasicAuth } from "@/lib/api/requireAuth";
import { parseJsonBody } from "@/lib/api/validate";
import { expandSectorSchema } from "@/lib/api/schemas/corporations";
import { handleRouteError, errorResponse } from "@/lib/api/errors";
import { resolveCorporation } from "@/lib/api/corporations/resolveQuery";
import type { CorporateSector, SectorBuildOrder } from "@/lib/db/types/corporation";
import {
  DEFAULT_PROFIT_MARGIN,
  DEFAULT_SECTOR_STARTING_REVENUE,
  DEFAULT_SECTOR_STARTING_WORKERS,
} from "@/lib/constants/corporations";
import {
  capacityRescaleRatio,
  laborIntensity,
  rescaleBuildQueueForStrategyChange,
  revenuePerCapacityUnit,
  revenuePerCapacityUnitForStrategy,
} from "@/lib/constants/capacityEconomy";
import { foundingSunsetSuccessor } from "@/lib/corporations/foundingSunsetSuccessor";
import { sectorEntryFeeAnchor } from "@/lib/corporations/foundingPlant";
import {
  evaluateMarketEntry,
  quoteFoundingEntry,
  type MarketEntryBlockReason,
  type MarketEntryFacts,
} from "@/lib/corporations/rules/marketEntry";
import { loadFoundingTechEffects } from "@/lib/corporations/foundingTechEffects";
import { getMarketSystemModeForDb, marketAtLeast } from "@/lib/market/featureFlag";
import { resolveCountryPrimeRate } from "@/lib/corporations/sectorGrowthCost";
import { NEUTRAL_STAT } from "@/lib/stats/statsConstants";
import { emitBuildCapexTx } from "@/lib/corporations/capexTxLog";
import { STARTING_YEAR, TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import { checkRateLimit, rateLimitResponse } from "@/lib/api/rateLimit";
import {
  anchorToCorpLiquidCapital,
  corpLiquidCapitalToAnchor,
  getCorpFxRate,
  getSectorHostFxRate,
  resolveCorpLiquidCurrencyCode,
  resolveSectorHostCurrencyCode,
} from "@/lib/currency/corporationCapital";
import { writeCorpEconomicLocal } from "@/lib/currency/corpEconomyFields";
import { safeDistributeConversionSpread } from "@/lib/currency/marketMaker";
import { corpToSectorCountrySpread } from "@/lib/currency/sectorFxSpread";
import { isCorporateSectorDuplicateKey } from "@/lib/corporations/sectorLocation";
import { insufficientCapitalMessage } from "@/lib/currency/insufficientCapitalMessage";
import { loadCommandEconomyBlockedCountries } from "@/lib/economy/queries/commandEconomyMarketGate";
import { checkForeignInvestmentSanctions } from "@/lib/trade/queries/investmentSanctions";
import type { CountryId } from "@/lib/constants/countries";
import { fetchCorporationNationalSectorSharePercent } from "@/lib/corporations/marketShare";
import {
  retailCapacityExpansionPaused,
  retailDemandTransitionTurnsRemaining,
} from "@/lib/market/retailDemandTransition";

import { charactersCollection } from "@/lib/db/repositories/characters";
import { countryGameStatesCollection } from "@/lib/db/repositories/countryGameStates";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { statesCollection } from "@/lib/db/repositories/states";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { macroMetricsCollection } from "@/lib/db/repositories/macroMetrics";

/** HTTP status for each entry refusal. */
const MARKET_ENTRY_STATUS: Record<MarketEntryBlockReason, number> = {
  actions_paused: 403,
  player_control_required: 403,
  background_country: 403,
  command_economy: 403,
  foreign_restricted: 403,
  already_operating: 400,
  retail_paused: 409,
  insufficient_capital: 400,
};

interface RouteParams {
  params: Promise<{ id: string }>;
}

/**
 * POST /api/corporations/[id]/sectors
 * Expand into a new state. CEO only.
 */
export async function expandSector(request: Request, { params }: RouteParams) {
  try {
    const auth = await requireBasicAuth();
    if (!auth.ok) return auth.response;
    const turnBusy = await rejectWhileTurnProcessing();
    if (turnBusy) return turnBusy;

    const rateLimit = checkRateLimit(
      `lib/corporations/commands/sectorOperations/expandSector:${auth.user.userId}`,
      20,
      60000
    );
    if (!rateLimit.ok) return rateLimitResponse(rateLimit.retryAfter);

    const { id } = await params;
    const parsed = await parseJsonBody(request, expandSectorSchema);
    if (!parsed.success) {
      return errorResponse(parsed.status, parsed.error);
    }

    const {
      stateId,
      sectorType: requestedSectorType,
      strategyId,
      preview,
      maximumCostLocal,
      quotedStarterUnits,
      quotedBuildTurns,
      autopilotProposalId,
    } = parsed.data;
    const db = await getDb();
    const corpGuard = await requireCorporationActionsEnabled(db);
    if (corpGuard) return corpGuard;

    const resolved = await resolveCorporation(db, id);
    if (!resolved.ok) return resolved.response;
    const { corporation } = resolved;
    const cashBlock = requireSpendableCorporateCash(corporation);
    if (cashBlock) return cashBlock;

    return await withCorporateOfficerOrCeo(
      db,
      corporation,
      auth.user,
      "operations",
      async (db, corporation) => {
        const proposal = autopilotProposalId
          ? currentAutopilotProposal(corporation, "found", autopilotProposalId)
          : null;
        if (
          autopilotProposalId &&
          (!proposal ||
            proposal.kind !== "found" ||
            proposal.stateId !== stateId ||
            proposal.sectorType !== requestedSectorType ||
            (proposal.strategyId ?? undefined) !== strategyId)
        )
          return errorResponse(409, "This proposal is no longer current.");

        const plantsEnabled = marketAtLeast(await getMarketSystemModeForDb(db), "plants");
        // Building is allowed in any sector type. The corp's primary and secondary
        // types are highlighted in the UI and carry a margin bonus; off-type sectors
        // are a soft economic penalty, not a hard gate. When no type is requested we
        // default to the corp's primary lane. A lane carries its identity: the
        // vehicles lane opens a manufacturing sector with the vehicles model.
        const corporationLane = corporation.type;
        if (!plantsEnabled && proposal?.kind === "found" && proposal.sectorType !== corporationLane)
          return errorResponse(409, "The proposed sector is no longer available.");
        if (!plantsEnabled && (strategyId || (preview && !proposal)))
          return errorResponse(400, "Strategy selection is unavailable in this world.");
        const lane = plantsEnabled ? (requestedSectorType ?? corporationLane) : corporationLane;
        const sectorType = lane;

        // Check the state exists. NOT scoped to the corp's home country: founding
        // abroad is allowed, and the whole command downstream is built for it — the
        // host prime rate (`resolveCountryPrimeRate(state.countryId)`), the
        // cross-currency spread (`corpToSectorCountrySpread`), the host currency and
        // the sector's own `countryId` all key off `state.countryId`, not the corp's.
        // Filtering by `corporation.countryId` here silently 400'd every foreign
        // market the expand UI openly offers.
        const state = await statesCollection(db).findOne({ _id: stateId });
        if (!state) {
          return errorResponse(400, "Invalid state");
        }
        if (proposal?.kind === "found" && state.countryId !== proposal.countryId)
          return errorResponse(409, "The proposed region changed country.");

        // Every entry rule runs through `evaluateMarketEntry`, the same pure helper
        // expand-suggestions uses to label each market, so the picker and this
        // command cannot disagree about which markets are open.
        //
        // Eastern-bloc production belongs to state enterprises; a private
        // corporation cannot bypass that rule by posting a state id directly. The
        // gate also follows dynamic marketization for countries such as China, so
        // it opens automatically when the canonical model does.
        const [blockedCountries, hostCountryState] = await Promise.all([
          loadCommandEconomyBlockedCountries(db, [state.countryId]),
          countryGameStatesCollection(db).findOne(
            { _id: state.countryId as CountryId },
            { projection: { backgroundCountry: 1 } }
          ),
        ]);

        // Check not already in this state
        const existingSector = await corporateSectorsCollection(db).findOne(
          plantsEnabled
            ? {
                corporationId: corporation._id,
                stateId,
                sectorType,
              }
            : { corporationId: corporation._id, stateId }
        );
        const gameState = await gameStateCollection(db).findOne({ _id: "current" });
        const investmentSanction = await checkForeignInvestmentSanctions(db, {
          ownerCountryId: corporation.countryId,
          hostCountryId: state.countryId as CountryId,
          currentTurn: gameState?.currentTurn ?? 0,
          preset: gameState?.preset,
          year: gameState?.currentYear,
        });
        if (!investmentSanction.allowed) {
          return errorResponse(403, investmentSanction.message, {
            code: investmentSanction.reason,
          });
        }
        let retailPauseTurnsRemaining: number | null = null;
        if (plantsEnabled && sectorType === "retail") {
          const currentTurn = gameState?.currentTurn ?? 0;
          const transition = await gameConfigCollection(db).findOne(
            { _id: "default" },
            {
              projection: {
                retailDemandTransitionStartTurn: 1,
                retailDemandTransitionTurns: 1,
              },
            }
          );
          if (retailCapacityExpansionPaused(transition, currentTurn)) {
            retailPauseTurnsRemaining = retailDemandTransitionTurnsRemaining(
              transition,
              currentTurn
            );
          }
        }

        // Check liquid capital (liquidCapital is in corp home currency; cost is in ₳)
        const corpFxRate = await getCorpFxRate(db, corporation);
        const corpCapitalAnchor = corpLiquidCapitalToAnchor(
          corporation.liquidCapital,
          corporation,
          corpFxRate
        );
        // The corporation-actions pause already ran as `requireCorporationActionsEnabled`.
        const entryFacts: MarketEntryFacts = {
          actionsPausedMessage: null,
          nppControlled: corporation.ceoType === "npp",
          isBackgroundCountry: hostCountryState?.backgroundCountry === true,
          commandEconomy: blockedCountries.has(state.countryId as CountryId),
          alreadyOperating: existingSector != null,
          retailPauseTurnsRemaining,
          liquidCapitalAnchor: corpCapitalAnchor,
          entryCostAnchor: null,
        };
        const entryGate = evaluateMarketEntry(entryFacts);
        if (!entryGate.canEnter) {
          return errorResponse(MARKET_ENTRY_STATUS[entryGate.reason], entryGate.message);
        }

        const worldPreset = resolvePresetIdFromGameState(gameState);
        const quoteYear =
          gameState?.currentYear ??
          STARTING_YEAR +
            Math.floor((Math.max(1, gameState?.currentTurn ?? 0) - 1) / TURNS_PER_YEAR);
        const strategies =
          preview || strategyId
            ? await loadFoundingStrategies(db, {
                corporation,
                gameState,
                sectorType,
                countryId: state.countryId,
                stateId,
                currentYear: quoteYear,
              })
            : [];
        if (strategyId && !preview && maximumCostLocal == null)
          return errorResponse(
            400,
            "Get a preview quote for this strategy and send its maximumCostLocal before building."
          );
        if (strategyId) {
          const selected = strategies.find((candidate) => candidate.id === strategyId);
          if (!selected) return errorResponse(400, "That strategy is unavailable for this sector.");
          if (selected.locked)
            return errorResponse(400, selected.reason ?? "That strategy is unavailable here.");
        }

        // Tech effects scoped to the lane being founded, exactly as `buildCapacity`
        // scopes every later build in it, and as the picker quotes.
        const [techEffects, lawCapexBuildCostMult] = await Promise.all([
          loadFoundingTechEffects(db, corporation, sectorType, quoteYear),
          loadBuildCapexMultiplier(
            db,
            state.countryId as CountryId,
            stateId,
            undefined,
            corporation.countryId !== state.countryId
          ),
        ]);
        const baseExpansionCost =
          sectorEntryFeeAnchor(worldPreset, techEffects.expansionDiscount) * lawCapexBuildCostMult;

        // ─── Plants: founding a sector is a FIRST BUILD, not a free grant ─────────
        //
        // Pre-plants, founding charged SECTOR_EXPANSION_BASE_COST and handed over
        // DEFAULT_SECTOR_STARTING_REVENUE of productive capacity for nothing. Under
        // plants `capitalStock` IS the capacity and it is bought, so a free grant
        // would make expansion the cheapest capacity in the game and turn "found
        // and abandon" into a capacity printer.
        //
        // Founding therefore splits into two charges:
        //   - the entry fee — land, permits, licences (era-scaled, tech-discountable);
        //   - a STARTER BUILD of ONE facility (`foundingStarterUnits`), priced
        //     through `computeBuildCost` with CAPACITY_FOUNDING_DISCOUNT.
        //
        // The capacity ARRIVES rather than existing: the new sector starts at
        // capitalStock 0 with the starter order in its `buildQueue`. Founding is
        // preserved at half the authored base construction duration,
        // because a greenfield first plant is scoped to the site from day one.
        let starterUnits = 0;
        let starterBuildAnchor = 0;
        let starterMaterialBudgetAnchor = 0;
        let starterMaterialInit: MaterialBuildOrderInit | null = null;
        let starterOnlineTurn = 0;
        let starterFirstDeliveryTurn = 0;
        let currentTurn = 0;
        // Modern basis until the plants block resolves the world's real scale; the
        // pool writer below only runs under plants, where the block has run.
        let eraUnitScale = 1;
        if (plantsEnabled) {
          currentTurn = gameState?.currentTurn ?? 0;
          eraUnitScale = getEraUnitScale(worldPreset);

          const [primeRate, ceoChar, hostMetrics, nationalMarketSharePercent, capexLiveBom] =
            await Promise.all([
              resolveCountryPrimeRate(db, state.countryId),
              corporation.ceoId
                ? charactersCollection(db).findOne(
                    { _id: corporation.ceoId },
                    { projection: { "stats.businessAcumen": 1 } }
                  )
                : Promise.resolve(null),
              macroMetricsCollection(db).findOne(
                { _id: stateId },
                { projection: { "economic.costOfLiving": 1 } }
              ),
              fetchCorporationNationalSectorSharePercent(db, {
                corporationId: corporation._id,
                countryId: state.countryId as CountryId,
                sectorType,
              }),
              loadCapexLiveBomContext(db, {
                currentTurn,
                eraUnitScale,
                countryId: state.countryId,
              }),
            ]);

          // One facility quantum, the honest "first plant", priced through the
          // same quote the expansion picker shows.
          const quote = quoteFoundingEntry({
            sectorType,
            strategyId,
            preset: worldPreset,
            currentYear: quoteYear,
            eraUnitScale,
            techExpansionDiscount: techEffects.expansionDiscount,
            techGrowthCostMultiplier: techEffects.growthCostMultiplier,
            techDominanceShield: techEffects.dominanceShield,
            nationalMarketSharePercent,
            primeRate,
            acumen: ceoChar?.stats?.businessAcumen ?? NEUTRAL_STAT,
            hostCostOfLivingIndex: hostMetrics?.economic?.costOfLiving?.value ?? null,
            liveBomPriceIndex: capexLiveBom.liveBomPriceIndexOf(sectorType),
            liveBomShare: capexLiveBom.liveBomShare,
            materialCapexEnabled: capexLiveBom.materialCapexEnabled,
            livePrices: capexLiveBom.livePrices,
            lawCapexBuildCostMult,
          });
          starterUnits = quote.starterUnits;
          starterBuildAnchor = quote.starterBuildAnchor;
          starterMaterialBudgetAnchor = quote.starterMaterialBudgetAnchor;
          starterMaterialInit = quote.materialInit ?? null;
          starterOnlineTurn = currentTurn + quote.buildTurns;
        }

        // Cross-border expansion (target state in a different-currency country) pays
        // the reduced sector FX spread on top of the base cost. No-op while expansion
        // is domestic, but auto-charges if a sector is ever cross-currency.
        // `starterBuildAnchor` is 0 off plants, so this is the pre-existing figure.
        const foundingCostAnchor = baseExpansionCost + starterBuildAnchor;
        const expansionSpread = corpToSectorCountrySpread(
          corporation,
          state.countryId,
          foundingCostAnchor
        );
        const totalExpansionCostAnchor = foundingCostAnchor + expansionSpread.spreadAnchor;
        const capitalGate = evaluateMarketEntry({
          ...entryFacts,
          entryCostAnchor: totalExpansionCostAnchor,
        });
        const totalCostLocal = anchorToCorpLiquidCapital(
          totalExpansionCostAnchor,
          corporation,
          corpFxRate
        );
        if (preview)
          return NextResponse.json({
            strategies,
            starterUnits,
            // Crew the starter plant wants at full staffing under this
            // strategy, the same headcount rule the sector page shows.
            starterWorkers: Math.round(
              laborIntensity(sectorType, quoteYear, eraUnitScale, strategyId ?? null) * starterUnits
            ),
            starterBuildLocal: anchorToCorpLiquidCapital(
              starterBuildAnchor,
              corporation,
              corpFxRate
            ),
            entryFeeLocal: anchorToCorpLiquidCapital(baseExpansionCost, corporation, corpFxRate),
            fxSpreadLocal: anchorToCorpLiquidCapital(
              expansionSpread.spreadAnchor,
              corporation,
              corpFxRate
            ),
            totalCostLocal,
            buildTurns: starterOnlineTurn - currentTurn,
            affordable: capitalGate.canEnter,
          });
        if (
          proposal &&
          !preview &&
          (maximumCostLocal == null || quotedStarterUnits == null || quotedBuildTurns == null)
        )
          return errorResponse(400, "Review a current quote before approving.");
        if (
          proposal &&
          !preview &&
          (quotedStarterUnits !== starterUnits ||
            quotedBuildTurns !== starterOnlineTurn - currentTurn)
        )
          return errorResponse(409, "The plant quote changed. Review it again.");
        const costLimit = maximumCostLocal;
        if (costLimit != null && totalCostLocal > costLimit + 0.001)
          return errorResponse(409, "The price changed. Get a new quote before building.");
        if (!capitalGate.canEnter) {
          return errorResponse(
            400,
            insufficientCapitalMessage(
              "Expansion",
              anchorToCorpLiquidCapital(totalExpansionCostAnchor, corporation, corpFxRate),
              corporation.liquidCapital,
              resolveCorpLiquidCurrencyCode(corporation)
            )
          );
        }

        const now = new Date();

        // sector.revenue is stored in the sector's HOST-state currency (the market it
        // operates in); DEFAULT_SECTOR_STARTING_REVENUE is a ₳ constant, so convert at
        // the destination state's host rate before persist. Domestic today (host ==
        // corp), but this stays correct if cross-border expansion is ever enabled.
        const startingHostFxRate = await getSectorHostFxRate(
          db,
          { countryId: state.countryId },
          corporation
        );
        // Under plants the legacy nameplate must match the STARTER quantum, not
        // the ₳1M/day legacy grant: sectorTurn only restates `revenue` from owned
        // capacity, and a founding sector owns 0 for its whole build window, so
        // whatever is written here persists for ~17 turns and feeds market share,
        // dominance and competitor-revenue reads. Price it at units ×
        // revenue-per-unit at the default mix, the figure the plants restatement
        // converges to.
        const startingRevenueAnchor = plantsEnabled
          ? starterUnits *
            (strategyId
              ? revenuePerCapacityUnitForStrategy(sectorType, strategyId, eraUnitScale)
              : revenuePerCapacityUnit(sectorType, eraUnitScale))
          : DEFAULT_SECTOR_STARTING_REVENUE;
        const startingRevenueLocal = Math.round(
          writeCorpEconomicLocal(
            startingRevenueAnchor,
            resolveSectorHostCurrencyCode({ countryId: state.countryId }, corporation),
            startingHostFxRate
          )
        );

        const newSector: CorporateSector = {
          _id: new ObjectId(),
          corporationId: corporation._id,
          // Sectors are keyed to where they operate, not the owner's HQ country.
          // Cross-border expansion must persist the destination state's country so
          // downstream tax/tariff logic and duplicate-merge paths resolve correctly.
          countryId: state.countryId,
          stateId,
          sectorType,
          ...(strategyId ? { strategyId } : {}),
          targetGrowthRate: 0,
          currentGrowthRate: 0,
          currentGrowthCost: 0,
          revenue: startingRevenueLocal,
          profitMargin: DEFAULT_PROFIT_MARGIN,
          workers: DEFAULT_SECTOR_STARTING_WORKERS,
          createdAt: now,
          updatedAt: now,
        };

        if (plantsEnabled) {
          // Whole plants: the starter plant lands whole on its online turn.
          const wholePlants = await loadWholePlantsOn(db);
          const starterOrder: SectorBuildOrder = {
            unitsOrdered: starterUnits,
            strategyId: strategyId ?? null,
            costPaidAnchor: starterBuildAnchor,
            materialBudgetAnchor: starterMaterialBudgetAnchor,
            startTurn: currentTurn,
            onlineTurn: starterOnlineTurn,
            smooth: true,
            deliveryBaseFraction: 0,
            ...(wholePlants ? { plantUnits: starterUnits } : {}),
            ...(starterMaterialInit ? toMaterialBuildOrderFields(starterMaterialInit) : {}),
          };
          // capitalStock 0 + a queued order: the sector exists, owns nothing yet, and
          // produces nothing until the starter build lands. `sectorTurn` derives
          // plants revenue from capacity, so this sector reports 0 revenue for the
          // build window — the written `revenue` above is the legacy nameplate,
          // which plants restates every turn and which non-plants readers still need.
          newSector.capitalStock = 0;
          newSector.plantCount = 0;
          newSector.plantUnitRemainder = 0;
          // P5: zero owned capacity ⇒ zero paid basis. Stamped EXPLICITLY rather
          // than left absent so this row never takes the list-price fallback: the
          // founding build is charged at CAPACITY_FOUNDING_DISCOUNT (0.1×), and the
          // whole point of the field is that the 0.1× is what the sector books at.
          // The starter order's `costPaidAnchor` sits in CIP until it lands, at
          // which point `sectorTurn` moves exactly that discounted cash into the
          // basis.
          newSector.capacityBookAnchor = 0;
          newSector.buildQueue = [starterOrder];
          starterFirstDeliveryTurn = firstDeliveryTurn(starterOrder);
          // Born under plants, so it never needs the flip-turn migration — stamping
          // this now keeps `sectorTurn`'s `isFlipTurn` (plantsStartTurn == null) from
          // treating a zero-capacity newborn as a legacy sector to convert.
          newSector.plantsStartTurn = currentTurn;
        }

        // A lane whose default method is retired (sunset) founds on its first
        // successor open to this corporation. The starter order was priced at the
        // default mix, so its units convert at the same RPU ratio a retool uses
        // and the paid value is unchanged.
        const foundingSuccessor = foundingSunsetSuccessor({
          lane,
          corporation,
          currentYear: quoteYear,
          techTreesEnabled: true,
        });
        if (!strategyId && foundingSuccessor) {
          newSector.strategyId = foundingSuccessor;
          if (newSector.buildQueue) {
            newSector.buildQueue = rescaleBuildQueueForStrategyChange(
              newSector.buildQueue,
              capacityRescaleRatio(sectorType, null, foundingSuccessor)
            );
          }
        }

        const newSectorId = newSector._id!;
        const costInCorpCapital = anchorToCorpLiquidCapital(
          totalExpansionCostAnchor,
          corporation,
          corpFxRate
        );
        try {
          const paid = await commitSiteCashMutation(db, {
            corporation,
            chargeLocal: costInCorpCapital,
            site: { insert: newSector },
            newOperation: { stateId, sectorType },
            now,
            ...(autopilotProposalId ? { autopilotFoundProposalId: autopilotProposalId } : {}),
            record: async (tx) => {
              if (plantsEnabled && starterUnits > 0) {
                // Shadow-ledger debit leg for the starter build — the cash → CIP reclass,
                // logged at the CIP amount only (the entry fee is an expense, not
                // construction spend, and the FX spread is a routed transaction fee).
                // Best-effort for the same reason `buildCapacity` treats its legs so: the
                // cash has already moved, and a tx-log failure must not 500 the caller
                // into retrying a founding that already happened.
                if (starterBuildAnchor > 0) {
                  await emitBuildCapexTx(
                    tx,
                    {
                      corporationId: corporation._id,
                      corporationName: corporation.name,
                      corporationSequentialId: corporation.sequentialId,
                      direction: "build",
                      amountLocal: Math.abs(
                        anchorToCorpLiquidCapital(starterBuildAnchor, corporation, corpFxRate)
                      ),
                      currencyCode: resolveCorpLiquidCurrencyCode(corporation) ?? "USD",
                      anchorAmount: starterBuildAnchor,
                      turn: currentTurn,
                      createdAt: now,
                      sectorId: newSectorId,
                      sectorType,
                      units: starterUnits,
                      meta: { founding: true, onlineTurn: starterOnlineTurn },
                    },
                    { atomic: true }
                  );
                }
              }
            },
          });
          if (!paid)
            return errorResponse(409, "Corporate funds or currency changed. Get a new quote.");
        } catch (error) {
          if (error instanceof ForeignOperationRestricted)
            return errorResponse(
              403,
              "This country restricts your company from starting operations in this industry."
            );
          if (isCorporateSectorDuplicateKey(error))
            return errorResponse(
              409,
              "You already operate here. Open that sector to order capacity."
            );
          throw error;
        }
        // Route the cross-currency expansion spread to the CB system.
        if (expansionSpread.spreadAnchor > 0 && expansionSpread.from && expansionSpread.to) {
          const feeInCorp = Math.round(
            anchorToCorpLiquidCapital(expansionSpread.spreadAnchor, corporation, corpFxRate)
          );
          await safeDistributeConversionSpread(
            db,
            feeInCorp,
            expansionSpread.from,
            expansionSpread.to
          );
        }

        invalidateSectorSnapshotCache(db);

        return NextResponse.json(
          {
            success: true,
            sectorId: newSectorId.toString(),
            message: plantsEnabled
              ? starterFirstDeliveryTurn < starterOnlineTurn
                ? `Expanded operations to ${state.name}. Your first plant comes online in ${starterFirstDeliveryTurn - currentTurn} turns and the full build in ${starterOnlineTurn - currentTurn}.`
                : `Expanded operations to ${state.name}. Your first plant comes online in ${starterOnlineTurn - currentTurn} turns.`
              : `Expanded operations to ${state.name}`,
            ...(plantsEnabled
              ? {
                  starterUnits: Math.round(starterUnits),
                  starterBuildAnchor: Math.round(starterBuildAnchor),
                  entryFeeAnchor: baseExpansionCost,
                  onlineTurn: starterOnlineTurn,
                }
              : {}),
          },
          { status: 201 }
        );
      }
    );
  } catch (error) {
    return handleRouteError(error);
  }
}
