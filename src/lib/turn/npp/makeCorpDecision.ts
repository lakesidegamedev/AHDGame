import {
  sectorOutputCommodities,
  toDominanceSector,
} from "@/lib/corporations/commodityDominanceContext";
import {
  commodityDominanceRatio,
  memoSupplyMixOf,
  type CommodityDominanceSector,
} from "@/lib/corporations/rules/commodityDominance";
import { groupOperator } from "@/lib/corporations/groups/operator";
import {
  activeGroupDirection,
  groupDirectionLevers,
} from "@/lib/corporations/groups/rules/direction";
import type { CorporationType } from "@/lib/constants/corporations";
import { getLogisticsSupportedSectorCount, TURNS_PER_DAY } from "@/lib/constants/corporations";
import type { CapacityDecisionObservation } from "@/lib/corporations/capacityDecisionTelemetry/rules";
import {
  buildNppOperatorObservation,
  type NppDecisionConstraint,
} from "@/lib/corporations/nppOperatorTelemetry/rules";
import { hasProtectedConstructionProperty } from "@/lib/corporations/securedConstructionProperty";
import {
  STRANDED_DIVEST_MAX_PER_TURN,
  STRANDED_DIVEST_TURNS,
  STRANDED_LOW_FILL_THRESHOLD,
} from "@/lib/corporations/strandedPlant";
import { readCorpEconomicAnchor } from "@/lib/currency/corpEconomyFields";
import {
  anchorToCorpCapital,
  resolveCorpLiquidCurrencyCode,
  resolveSectorHostCurrencyCode,
} from "@/lib/currency/corporationCapital";
import type { CorporateSector } from "@/lib/db/types";
import type { MarketCandidate } from "@/lib/turn/npp/marketCandidates";
import { isAutopilotRun } from "@/lib/corporations/autopilot";
import { autopilotCapexBudgetLocal } from "@/lib/corporations/rules/autopilotReinvest";
import {
  AUTOPILOT_BUDGET_SHARES,
  type AutopilotBudgetChanges,
  autopilotBudgetBand,
  buildAutopilotBudgetChanges,
} from "@/lib/corporations/rules/autopilotBudgetRule";
import { operatorPermissionsFor } from "./operatorPermissions";
import { operatorAllowsPlacement, operatorMay } from "@/lib/corporations/rules/operatorPolicy";
import {
  createFoundingCapacityOutcome,
  makeCapacityCashToAnchor,
  pushFoundingCapacityObservation,
  resolveCapacityCohort,
} from "@/lib/turn/npp/capacityDecisionTelemetry";
import {
  fundedSellThrough,
  nppSoldShare,
  soldShareFundedEpoch,
} from "@/lib/turn/npp/rules/fundedSellThrough";
import { soldShareWorldOfDecision } from "./corpDecisionTypes";
import type {
  NppCorpDecision,
  NppCorpDecisionContext,
  NppPlantsContext,
} from "@/lib/turn/npp/corpDecisionTypes";
import { advanceStrategy, type StrategySituation } from "@/lib/turn/npp/corpStrategy";
import { memoizeOnce } from "@/lib/turn/npp/rules/strategyCadence";
import { corpHeldByCashCut } from "./rules/cashCutHold";
import {
  allowsNppIndustryInvestment,
  isNppDivestmentProtected,
} from "./rules/investmentProtection";
import { inTrialReopen, trialIsPaying } from "@/lib/turn/npp/rules/trialReopen";
import { lossChronicityUpdates } from "@/lib/turn/npp/costMothball";
import { evaluateNppEntry } from "@/lib/turn/npp/entryEvaluation";
import {
  evaluateFrontierCandidate,
  settleFrontierEntryPlacement,
} from "@/lib/turn/npp/frontierEntryCandidate";
import { sectorsAfterConversion } from "@/lib/turn/npp/rules/transitionConversion";
import {
  hasEnterableHeadroom,
  type CommodityPriceRatioFn,
  type PlacementSignals,
} from "@/lib/turn/npp/marketSignals";
import { getNppCashFloorAnchor } from "@/lib/turn/npp/nppCashReserve";
import {
  EXPANSION_MIN_CASH,
  EXPANSION_MIN_MARGIN,
  MAX_DIVIDEND_RATE,
  NPP_RD_MAINTENANCE_BUDGET_MIN,
  NPP_RD_MAINTENANCE_SHARE,
  NPP_SHORTAGE_ENTRIES_PER_TURN,
} from "@/lib/turn/npp/nppCorporationTuning";
import { nppSectorProfitability, type SectorProfitInfo } from "@/lib/turn/npp/sectorProfitability";
import { CHRONIC_LOW_FILL_THRESHOLD } from "@/lib/turn/npp/strategyExpectedRevenue";
import type { ObjectId } from "mongodb";
import { isStateOwned } from "@/lib/nationalization/nationalCorporation";
import { ceoCompetenceProfile } from "@/lib/corporations/rules/ceoCompetence";
import { effectiveNppListingPrice } from "@/lib/corporations/rules/nppListingFloor";
import {
  buildNppLastDecision,
  computeNppLogisticsBudget,
  decideNppSectorExit,
} from "@/lib/turn/npp/rules/nppOperationalDecisions";
import { applyNppSectorPolicies } from "./corpDecisionSectorPolicy";
import { decideNppFounding } from "./corpDecisionFounding";
import { decideNppCapacityReinvestment } from "./corpDecisionReinvestment";

export function makeNppCorpDecision(
  ctx: NppCorpDecisionContext,
  candidatesByCountry: Map<string, MarketCandidate[]>,
  stateControlled: ReadonlySet<string>,
  priceRatioOf: CommodityPriceRatioFn,
  plants?: NppPlantsContext,
  placementSignals?: PlacementSignals
): NppCorpDecision {
  const { corp, sectors, now, modifiers } = ctx;
  const policyCandidates = ctx.foreignOperationAllowed
    ? new Map(
        [...candidatesByCountry].map(([country, rows]) => [
          country,
          rows.filter((row) => ctx.foreignOperationAllowed!(row.stateId, row.sectorType)),
        ])
      )
    : candidatesByCountry;
  const operator = ctx.operator ?? operatorPermissionsFor(corp);
  const foundAllowed = operatorMay(operator, "found");
  const borrowAllowed = operatorMay(operator, "borrow");
  // Transferred sites carry the parent's results until the spin-off settles its own.
  const awaitingFirstResults =
    corp.isSpinOff === true && !ctx.settledBudgetBasis && !corp.earningsHistory?.length;
  const budgetsAllowed = operatorMay(operator, "budgets") && !awaitingFirstResults;
  const dividendsAllowed = operatorMay(operator, "dividends");
  const isCoreSector = (sector: CorporateSector) => sector.sectorType === corp.type;
  const operatingCorpType = corp.type;
  const updates: Record<string, unknown> = { updatedAt: now };
  const sectorUpdates: NppCorpDecision["sectorUpdates"] = [];
  const newSectors: NppCorpDecision["newSectors"] = [];
  const divestedSectorIds: ObjectId[] = [];
  const demandClaims: NonNullable<NppCorpDecision["demandClaims"]> = [];
  const reinvestments: NonNullable<NppCorpDecision["reinvestments"]> = [];
  const constructionFinanceIntents: NonNullable<NppCorpDecision["constructionFinanceIntents"]> = [];
  let entryDiagnostic: NppCorpDecision["entryDiagnostic"];

  const liquidCapital = corp.liquidCapital ?? 0;
  const passive = ctx.caretakerMandate === "passive";
  let cashLocal = liquidCapital;
  const numSectors = sectors.length;

  const corpCurrencyCode = resolveCorpLiquidCurrencyCode(corp);
  const corpFxRate = ctx.fxRate ?? 1;
  const toCorpLocal = (amountAnchor: number): number =>
    anchorToCorpCapital(amountAnchor, corpCurrencyCode, corpFxRate);
  const cashToAnchor = makeCapacityCashToAnchor(corp, corpFxRate);
  const capacityCohort = resolveCapacityCohort(corp);
  const nationalShare = (countryId: string, sectorType: CorporationType) =>
    plants?.nationalShareOf?.(corp._id, countryId, sectorType) ?? 0;
  // Commodity-level build toll, priced exactly as a player's build is: this
  // corp's potential output (owned plus queued plus the order) of each
  // commodity the sector makes, over world demand (state demand for freight and
  // local services). 0 when demand is unknown.
  let dominanceSectorsCache: CommodityDominanceSector[] | undefined;
  // One mix per sector per decision (see memoSupplyMixOf).
  const dominanceSupplyMixOf = memoSupplyMixOf(ctx.turn);
  const commodityRatioFor = (sector: CorporateSector, extraUnits: number): number => {
    const demandOf = plants?.commodityDemandOf;
    if (!plants || !demandOf) return 0;
    dominanceSectorsCache ??=
      plants.groupDominanceSectorsOf?.(corp._id.toString()) ??
      sectors.map((s) => toDominanceSector(s, ctx.turn));
    return commodityDominanceRatio({
      sectors: dominanceSectorsCache,
      commodities: sectorOutputCommodities(sector, ctx.turn),
      demandOf,
      stateDemandOf: plants.commodityStateDemandOf,
      countryDemandOf: plants.commodityCountryDemandOf,
      targetSectorId: sector._id.toString(),
      targetStateId: sector.stateId,
      targetCountryId: sector.countryId,
      extraUnits,
      isNatcorp: !!corp.countryOwnerId,
      turn: ctx.turn,
      currentYear: plants.year,
      commandEconomyEnabled: plants.commandEconomyEnabled === true,
      supplyMixOf: dominanceSupplyMixOf,
    }).ratio;
  };
  const capacityObservations: CapacityDecisionObservation[] = [];
  // Which of the four operator decision legs bound this corp this turn (#2122);
  // sections below flag the branch they take and the resolver picks the first.
  const constraintFlags: Partial<Record<NppDecisionConstraint, boolean>> = {};
  const ownCorporationId = corp._id.toString();
  const rivalCount = (stateId: string, sectorType: string): number =>
    ctx.competitorCountOf?.(stateId, sectorType, ownCorporationId) ?? 0;
  const sectorEconomicToCorpLocal = (amount: number, sector: CorporateSector): number => {
    const hostCurrency = resolveSectorHostCurrencyCode(sector, corp);
    const hostRate =
      (hostCurrency && ctx.fxByCurrency?.get(hostCurrency)) ??
      (hostCurrency === corpCurrencyCode ? corpFxRate : 1);
    return toCorpLocal(readCorpEconomicAnchor(amount, hostCurrency, hostRate));
  };

  // Archetype-adjusted levers, each clamped to a safe rail so no personality can
  // bankrupt a profitable corp. Clamped in ₳ (where the rails are authored),
  // then converted once into the currency `liquidCapital` is compared in.
  const effectiveCashFloor = toCorpLocal(
    getNppCashFloorAnchor(plants?.enabled ? plants.preset : undefined, modifiers.cashFloorMult)
  );
  const effectiveExpansionMinMargin = EXPANSION_MIN_MARGIN * modifiers.expansionMinMarginMult;
  const effectiveExpansionMinCash = toCorpLocal(
    EXPANSION_MIN_CASH * modifiers.expansionMinCashMult
  );

  // ── Profitability analysis ─────────────────────────────────────────────────
  const sectorProfits = nppSectorProfitability(sectors, plants);
  const profitableSectors = sectorProfits.filter((sp) => sp.isProfitable).length;

  // Count consecutive loss turns for active NPP sectors. Restart resets the count.
  if (plants?.enabled === true) {
    sectorUpdates.push(...lossChronicityUpdates(sectorProfits, now, ctx.cohortStepTurns ?? 1));
  }

  // `totalIncome`/`totalRevenue`/`corpMargin`/`isProfitable` below feed ONLY
  // sections 3-5 (budgets, dividends, expansion); sections 1-2 read
  // sp.income/sp.margin directly. These figures must account for overhead,
  // realized (not nominal) revenue, and debt service, or NPPs spend themselves
  // into the ground while reading as healthy:
  //  (1) Subtract last turn's ACTUAL spend before judging profitability.
  //  (2) Use `realizedRevenue`, not nominal `sector.revenue`; the corp pays
  //      overhead out of realized, so sizing off nominal multiplies the burden
  //      by 1/realizationRatio.
  //  (3) Include daily bond interest (contracted, not discretionary);
  //      `ctx.debtServiceAnchor` is per-turn while revenue and overhead are daily.
  const settled = ctx.settledBudgetBasis;
  const realizedOrNominal = (sp: SectorProfitInfo) =>
    sectorEconomicToCorpLocal(sp.sector.realizedRevenue ?? sp.sector.revenue ?? 0, sp.sector);
  const sectorTotalRevenue = sectorProfits.reduce((sum, sp) => sum + realizedOrNominal(sp), 0);
  const sectorGrossRealizedIncome = sectorProfits.reduce(
    (sum, sp) => sum + realizedOrNominal(sp) * (sp.margin / 100),
    0
  );
  const priorOverhead =
    (corp.marketingBudget ?? 0) +
    (corp.logisticsBudget ?? 0) +
    (corp.rdBudget ?? 0) +
    (corp.ceoSalary ?? 0);
  const debtServiceLocal = toCorpLocal((ctx.debtServiceAnchor ?? 0) * TURNS_PER_DAY);
  const totalRevenue = settled ? toCorpLocal(settled.revenue * TURNS_PER_DAY) : sectorTotalRevenue;
  const totalIncome = settled
    ? toCorpLocal((settled.incomePreDividends - (ctx.debtServiceAnchor ?? 0)) * TURNS_PER_DAY)
    : sectorGrossRealizedIncome - priorOverhead - debtServiceLocal;
  const grossRealizedIncome = settled
    ? totalIncome + priorOverhead + debtServiceLocal
    : sectorGrossRealizedIncome;
  const corpMargin = totalRevenue > 0 ? (totalIncome / totalRevenue) * 100 : 0;
  const isProfitable = totalIncome > 0 && profitableSectors > 0;

  // ── v5 strategy loop ───────────────────────────────────────────────────────
  // The score is `corpMargin` itself: already currency-normalized, scale-free,
  // and net of both overhead and debt service. One number, comparable across
  // countries and eras, unlike every money constant in this module.
  //
  // Everything below only RE-WEIGHTS levers that already existed. `expand` is
  // the identity, so a corp that is doing fine never changes behaviour.
  const debtDominant = debtServiceLocal > 0 && debtServiceLocal >= grossRealizedIncome;
  const soldShareWorld = soldShareWorldOfDecision(ctx);
  const lowFillSectors = sectorProfits.filter((sp) => {
    const soldShare = nppSoldShare(sp.sector, soldShareWorld);
    return soldShare != null && soldShare < CHRONIC_LOW_FILL_THRESHOLD;
  }).length;
  const readHeadroom = memoizeOnce(() =>
    hasEnterableHeadroom(
      corp,
      sectors,
      policyCandidates,
      stateControlled,
      plants?.enabled === true,
      plants?.eraUnitScale ?? 1,
      placementSignals
    )
  );
  const situation: StrategySituation = {
    score: corpMargin,
    debtDominant,
    // "Mostly cannot sell what it makes": a majority of the corp's sectors.
    chronicLowFill: sectorProfits.length > 0 && lowFillSectors * 2 > sectorProfits.length,
    // Lazy: the headroom scan walks every candidate bucket and is only read by the
    // switch evaluation, which most corp-turns never reach (#2693).
    get hasHeadroom() {
      return readHeadroom();
    },
    // Derived from the corp, NOT passed in. An `isCaretaker` the caller had
    // to remember to set is one more way to get this wrong, which is the
    // exact bug class this module keeps producing: the seeded-margin read,
    // the nominal-revenue read, the unconverted foreign revenue. The corp
    // document already knows.
    isCaretaker: !!corp.caretakerCeo || isAutopilotRun(corp),
  };
  // Absent reads as enabled: see `strategyLoopEnabled`. When off, the corp runs
  // the `expand` levers and no strategy state is written, so an operator can
  // kill the loop mid-world without a revert and without leaving stale memory
  // that would resume the moment it is re-enabled.
  const competence = ceoCompetenceProfile(ctx.ceoLevel, ctx.ceoAlignment, ctx.compensationTier);
  const strategyLoopOn = ctx.strategyLoopEnabled !== false;
  const strategyDecision = strategyLoopOn
    ? advanceStrategy({
        prior: ctx.strategy,
        turn: ctx.turn,
        situation,
        eligible: ctx.strategyEligible === true,
        engineSix: ctx.engineSix === true,
        cadenceDelta: competence.strategyCadenceDelta,
      })
    : null;
  const directionContext = {
    turn: ctx.turn,
    ceoId: corp.ceoId?.toString() ?? "",
    ceoTenureKey: ctx.groupDirection
      ? groupOperator(corp, ctx.groupRootId ?? "").ceoTenureKey
      : undefined,
    rootId: ctx.groupRootId ?? "",
    isNpp: corp.ceoType === "npp",
    caretaker: !!corp.caretakerCeo,
    distressed: debtDominant || corpMargin < 0,
  };
  const groupDirection = activeGroupDirection(ctx.groupDirection, directionContext);
  const levers = groupDirectionLevers(
    strategyDecision?.state.id ?? "expand",
    groupDirection,
    directionContext
  );

  const primaryIndustryOnly = groupDirection?.primaryIndustryOnly === true;

  // Passive caretakers hold the corporation in stasis without shedding,
  // mothballing, or retooling sectors; zero discretionary budgets and dividends only.
  if (passive) {
    const isCashCrisis = liquidCapital <= effectiveCashFloor;
    if (budgetsAllowed) {
      updates.marketingBudget = 0;
      updates.logisticsBudget = 0;
      updates.rdBudget = 0;
    }
    if (dividendsAllowed) updates.dividendRate = 0;
    const lastDecision = buildNppLastDecision({
      turn: ctx.turn,
      strategy: strategyDecision?.state.id ?? "expand",
      passive: true,
      foundedCount: 0,
      reinvestedCount: 0,
      listedCount: 0,
      divestedCount: 0,
      pricingAdjustments: 0,
      entryReason: undefined,
      isCashCrisis,
      debtDominant,
      corpMargin,
      groupMandateActive: groupDirection != null,
      allowInvestment: groupDirection?.allowInvestment !== false,
    });
    const priorDecision = corp.nppLastDecision;
    if (
      !priorDecision ||
      priorDecision.strategy !== lastDecision.strategy ||
      priorDecision.summary !== lastDecision.summary ||
      priorDecision.reason !== lastDecision.reason ||
      priorDecision.constraint !== lastDecision.constraint
    ) {
      updates.nppLastDecision = lastDecision;
    }

    return {
      corpId: corp._id,
      updates,
      liquidCapitalDelta: 0,
      cashFloorLocal: effectiveCashFloor,
      sectorUpdates,
      strategy: strategyDecision?.state,
      operatorObservation: buildNppOperatorObservation({
        sectorType: operatingCorpType,
        cashNegative: cashLocal < 0,
        passive: true,
        profitable: isProfitable,
        marginPct: corpMargin,
        cashCrisis: isCashCrisis,
        entryReason: entryDiagnostic?.reason,
        dividendRate: 0,
        divestedSectors: 0,
        reinvestments: 0,
        cashHeadroomAnchor: cashToAnchor(cashLocal - effectiveCashFloor),
        constraintFlags,
      }),
    };
  }

  // ── 1. Divest losing sectors ──────────────────────────────────────────────
  // Divest a losing sector once its margin falls to/below the archetype's
  // tolerance (impatient archetypes shed at the first loss; patient ones tolerate
  // shallow losses) and the corp has other profitable sectors — BUT never divest
  // the corp's primary type (core business).
  if (numSectors > 1) {
    for (const sp of sectorProfits) {
      if (
        !hasProtectedConstructionProperty(sp.sector) &&
        !isNppDivestmentProtected(sp.sector, ctx.turn) &&
        (sp.income < 0 || levers.divestMarginFloorDelta > 0) &&
        sp.margin <= modifiers.divestMarginFloor + levers.divestMarginFloorDelta
      ) {
        // Protect the corp's primary sector type — that's its core business
        if (isCoreSector(sp.sector)) {
          constraintFlags.divest_core_protected = true;
          continue;
        }

        const remainingProfitable = profitableSectors;
        if (remainingProfitable > 0) {
          divestedSectorIds.push(sp.sector._id);
        } else {
          constraintFlags.divest_no_other_income = true;
        }
      }
    }
  }

  // ── 1b. Divest stranded plants (supply-dislocation phase 2) ───────────────
  // A plant that has cleared less than half its output for STRANDED_DIVEST_TURNS
  // straight is built in the wrong place, and margin cannot see it: the units
  // that DO sell carry a healthy margin while most of the output evaporates.
  // Exit it so the corp's next founding (state-aware since P1) rebuilds where
  // the demand is. Same protections as the margin divest — never the corp's
  // core type, never the last sector, only while something else is profitable —
  // plus a one-per-turn cap so exits stay gradual. Capacity is deliberately not
  // handed back as open room: the state is glutted, re-listing the bucket
  // would invite the next founding straight back in.
  if (plants?.enabled && numSectors > 1 && profitableSectors > 0) {
    let strandedDivests = 0;
    // On a funded turn the streak and the latest sale are both funded: the
    // legacy counter tracks a clearing pass the funded market does not pay on.
    const fundedTurn = soldShareFundedEpoch(soldShareWorld) != null;
    const strandedTurns = (sector: CorporateSector) =>
      (fundedTurn ? sector.fundedLowSaleTurns : sector.lowFillTurns) ?? 0;
    // Longest-stranded first, so the cap exits the worst plant.
    const stranded = sectorProfits
      .filter(
        (sp) =>
          strandedTurns(sp.sector) >= STRANDED_DIVEST_TURNS &&
          // A plant is stranded only if its latest funded settlement left
          // output unsold: deleting a sold-out plant destroys capacity in a
          // short market. No current reading is no evidence.
          (fundedTurn
            ? (nppSoldShare(sp.sector, soldShareWorld) ?? 1) < STRANDED_LOW_FILL_THRESHOLD
            : !ctx.fundedWorldEpoch ||
              (fundedSellThrough(sp.sector, ctx.fundedWorldEpoch) ?? 1) < 0.5) &&
          !isCoreSector(sp.sector) &&
          !hasProtectedConstructionProperty(sp.sector) &&
          !isNppDivestmentProtected(sp.sector, ctx.turn) &&
          sp.sector.mothballed !== true &&
          // A trial site that earns a profit is not stranded, however much it stocks.
          !inTrialReopen(sp.sector, ctx.turn) &&
          !trialIsPaying(sp.sector, ctx.fundedWorldEpoch, ctx.turn) &&
          !divestedSectorIds.includes(sp.sector._id)
      )
      .sort((a, b) => strandedTurns(b.sector) - strandedTurns(a.sector));
    for (const sp of stranded) {
      if (strandedDivests >= STRANDED_DIVEST_MAX_PER_TURN) break;
      if (numSectors - divestedSectorIds.length <= 1) break;
      divestedSectorIds.push(sp.sector._id);
      strandedDivests += 1;
    }
  }

  const autopilot = isAutopilotRun(corp);
  const divestAllowed = operatorMay(operator, "divest");
  const blockedDivests = divestAllowed ? 0 : divestedSectorIds.splice(0).length;
  const autopilotLosers = autopilot && operator.actions.divest === "ask" ? blockedDivests : 0;

  // Prefer listing losing/stranded private plant-bearing sectors for sale so
  // another buyer can acquire them instead of deleting assets for $0. Only
  // delete once unsold past the abandonment timeout (or with no capacity).
  const listedForSaleIds = new Set<string>();
  if (divestAllowed && divestedSectorIds.length > 0 && plants?.enabled === true) {
    const sectorById = new Map(sectors.map((s) => [s._id.toString(), s]));
    const stateOwned = isStateOwned(corp);
    const keepForDelete: ObjectId[] = [];
    for (const sectorId of divestedSectorIds) {
      const sector = sectorById.get(sectorId.toString());
      if (!sector) continue;
      const exit = decideNppSectorExit({
        plantsEnabled: true,
        isStateOwned: stateOwned,
        capitalStock: sector.capitalStock ?? 0,
        capacityBookAnchor: sector.capacityBookAnchor ?? 0,
        alreadyListed: sector.forSale != null,
        listedTurn: sector.forSale?.listedTurn,
        currentTurn: ctx.turn,
      });
      if (exit.action === "list") {
        listedForSaleIds.add(sectorId.toString());
        sectorUpdates.push({
          filter: { _id: sector._id, forSale: null },
          update: {
            $set: {
              forSale: {
                listedAt: now,
                listedTurn: ctx.turn,
                pledged: sector.constructionFinancing?.loanFunded === true,
                priceAnchor: exit.priceAnchor,
                suggestedPriceAnchor: exit.priceAnchor,
                npvAnchor: exit.npvAnchor,
              },
              updatedAt: now,
            },
          },
        });
      } else if (exit.action === "delete") {
        keepForDelete.push(sectorId);
      }
      // exit.action === "wait": keep existing market listing active until timeout.
    }
    divestedSectorIds.splice(0, divestedSectorIds.length, ...keepForDelete);
  }

  // Keep any active non-foreclosed NPP listing repriced upward when live
  // earnings or capacity book value rebound, so stale distressed listings can
  // never sell for pennies after market conditions shift.
  if (plants?.enabled === true && !isStateOwned(corp)) {
    for (const sector of sectors) {
      if (!sector.forSale || sector.forSale.foreclosed === true) continue;
      if (listedForSaleIds.has(sector._id.toString())) continue;
      const hostCurrency = resolveSectorHostCurrencyCode(sector, corp);
      const hostRate =
        (hostCurrency && ctx.fxByCurrency?.get(hostCurrency)) ??
        (hostCurrency === corpCurrencyCode ? corpFxRate : 1);
      const repriced = effectiveNppListingPrice({
        seller: corp,
        sector,
        hostFxRate: hostRate,
        plantsEnabled: true,
      });
      if (!repriced.repriced) continue;
      sectorUpdates.push({
        filter: { _id: sector._id, "forSale.foreclosed": { $ne: true } },
        update: {
          $set: {
            "forSale.priceAnchor": repriced.priceAnchor,
            "forSale.suggestedPriceAnchor": Math.max(
              sector.forSale.suggestedPriceAnchor ?? 0,
              repriced.priceAnchor
            ),
            "forSale.npvAnchor": repriced.npvAnchor,
            updatedAt: now,
          },
        },
      });
    }
  }

  // Divest-leg flag (section 1): a completed shed; blocked-shed flags are set
  // inside the margin-divest loop above.
  if (divestedSectorIds.length > 0) constraintFlags.divested = true;

  // Effective sector count after divestiture
  const effectiveSectors = numSectors - divestedSectorIds.length;
  const logisticsSupportedSectors = getLogisticsSupportedSectorCount(corp.logisticsStrength);

  // ── 2. Growth rate adjustment (per-sector) ────────────────────────────────
  // Aggressive: strong sectors get +2, healthy +1, thin stays, loss -2.
  // Then a macro tilt (smarter-NPP, t879): the margin signal alone floods
  // gluts (a strong-margin sector in a deep glut still accelerated) and
  // starves shortages (a thin sector selling a scarce commodity never grew).
  // Shortage outputs get +1 growth, deep-glut outputs −1, so NPP capacity
  // chases unmet demand instead of pure own-margin momentum.
  const { conversionApplied, conversionCharge, pricingAdjustments } = applyNppSectorPolicies({
    sectorProfits,
    divestedSectorIds,
    operatingCorpType,
    primaryIndustryOnly,
    plants,
    sectorUpdates,
    now,
    constraintFlags,
    modifiers,
    levers,
    corp,
    placementSignals,
    priceRatioOf,
    ctx,
    sectors,
    operator,
  });

  // ── 3. Budget decisions (revenue-based, not cash-based) ───────────────────
  // Budgets scale on what the corp EARNS, not what it holds. `totalRevenue`/
  // `corpMargin`/`isProfitable` are the net-of-overhead figures computed above.

  // Base budget shares by margin band, then scaled by archetype (marketing/R&D).
  // Logistics is an operational lever, not a personality one, so it's unscaled.
  const isCashCrisis = liquidCapital <= effectiveCashFloor;
  const budgetRevenue = totalRevenue;
  const budgetIncome = totalIncome;
  const budgetProfitable = settled ? budgetIncome > 0 : isProfitable;
  const budgetMargin = budgetRevenue > 0 ? (budgetIncome / budgetRevenue) * 100 : 0;
  // Cash distress overrides accounting profit for discretionary budgets.
  const {
    marketing: marketingPct,
    logistics: logisticsPct,
    rd: rdPct,
  } = AUTOPILOT_BUDGET_SHARES[
    autopilotBudgetBand({
      distressed: !budgetProfitable || budgetRevenue <= 0 || isCashCrisis,
      marginPct: budgetMargin,
    })
  ];

  // Budget-leg flag (section 3), in the code's own branch order.
  if (isCashCrisis) constraintFlags.budget_cash_crisis = true;
  else if (!budgetProfitable || budgetRevenue <= 0) constraintFlags.budget_unprofitable = true;
  else if (budgetMargin < 10) constraintFlags.budget_thin_margin = true;

  let autopilotBudgetChanges: AutopilotBudgetChanges = {};
  // Fill-aware marketing & R&D balance: sold-out firms (>=96% fill) trim excess
  // marketing and redirect half into R&D to build quality; profitable partially
  // under-filled firms (55%-85% fill) lean slightly more into marketing.
  let soldShareSum = 0;
  let soldShareCount = 0;
  for (const sp of sectorProfits) {
    if (sp.sector.mothballed === true || divestedSectorIds.includes(sp.sector._id)) continue;
    const share = nppSoldShare(sp.sector, soldShareWorld);
    if (share != null) {
      soldShareSum += share;
      soldShareCount += 1;
    }
  }
  const avgSoldShare = soldShareCount > 0 ? soldShareSum / soldShareCount : null;
  const baseMarketingBudget = Math.round(
    budgetRevenue * marketingPct * modifiers.marketingMult * levers.marketingMult
  );
  let marketingBudget = baseMarketingBudget;
  let rdShiftFromMarketing = 0;
  if (avgSoldShare != null && budgetProfitable && !isCashCrisis) {
    if (avgSoldShare >= 0.96 && baseMarketingBudget > 0) {
      marketingBudget = Math.round(baseMarketingBudget * 0.7);
      if (levers.rdMult > 0) {
        rdShiftFromMarketing = Math.round((baseMarketingBudget - marketingBudget) * 0.5);
      }
    } else if (avgSoldShare >= 0.55 && avgSoldShare < 0.85 && budgetMargin >= 8) {
      marketingBudget = Math.round(baseMarketingBudget * 1.2);
    }
  }
  const logisticsBudget = computeNppLogisticsBudget({
    budgetRevenue,
    baseLogisticsPct: logisticsPct,
    isProfitable: budgetProfitable,
    isCashCrisis,
    allowExpansion:
      levers.allowExpansion && foundAllowed && groupDirection?.allowInvestment !== false,
    effectiveSectors,
    logisticsSupportedSectors,
    headroomTarget: competence.logisticsHeadroomTarget,
    marginPct: budgetMargin,
  });
  let rdBudget =
    Math.round(budgetRevenue * rdPct * modifiers.rdMult * levers.rdMult) + rdShiftFromMarketing;
  // Engine 6: R&D never drops to zero. Any R&D budget earns the flat per-turn
  // base gain, which holds rdScore (the quality tech pillar) near par for a
  // token cost; a zero budget lets it decay 3% a turn and quality with it.
  if (ctx.engineSix && rdBudget < NPP_RD_MAINTENANCE_BUDGET_MIN) {
    rdBudget = Math.max(
      NPP_RD_MAINTENANCE_BUDGET_MIN,
      Math.round(budgetRevenue * NPP_RD_MAINTENANCE_SHARE)
    );
  }
  if (budgetsAllowed) {
    if (marketingBudget !== (corp.marketingBudget ?? 0)) updates.marketingBudget = marketingBudget;
    if (logisticsBudget !== (corp.logisticsBudget ?? 0)) updates.logisticsBudget = logisticsBudget;
    if (rdBudget !== (corp.rdBudget ?? 0)) updates.rdBudget = rdBudget;
    if (isAutopilotRun(corp)) {
      autopilotBudgetChanges = buildAutopilotBudgetChanges({
        turn: ctx.turn,
        revenue: budgetRevenue,
        current: {
          marketing: corp.marketingBudget ?? 0,
          logistics: corp.logisticsBudget ?? 0,
          rd: corp.rdBudget ?? 0,
        },
        next: { marketing: marketingBudget, logistics: logisticsBudget, rd: rdBudget },
      });
    }
  }

  // ── 4. Dividend policy ────────────────────────────────────────────────────
  // Rate scales with margin — higher margin = higher payout. isProfitable/
  // corpMargin are net of overhead (see profitability-analysis block above) —
  // a corp whose marketing/logistics/R&D/CEO-salary spend is eating its
  // sector income no longer reads as dividend-eligible just because its
  // sectors look healthy in isolation.
  let targetDividendRate = 0;
  if (isProfitable && liquidCapital > effectiveCashFloor && corpMargin >= 15) {
    if (corpMargin >= 30) targetDividendRate = 8;
    else if (corpMargin >= 20) targetDividendRate = 5;
    else targetDividendRate = 3;
    // Archetype tilts payout vs. reinvestment, clamped to a sane ceiling.
    targetDividendRate = Math.min(
      MAX_DIVIDEND_RATE,
      Math.round(targetDividendRate * modifiers.dividendMult * levers.dividendMult)
    );
  }
  const parentDividendFloor =
    ctx.groupRootId &&
    corp.subsidiaryFormalizedAtTurn != null &&
    typeof corp.parentDividendFloorPct === "number" &&
    Number.isFinite(corp.parentDividendFloorPct) &&
    corp.parentDividendFloorPct > 0
      ? Math.min(MAX_DIVIDEND_RATE, Math.round(corp.parentDividendFloorPct))
      : 0;
  if (parentDividendFloor > 0 && isProfitable && liquidCapital > effectiveCashFloor) {
    targetDividendRate = Math.max(targetDividendRate, parentDividendFloor);
  }
  // Dividend-leg flag (section 4): why the payout was withheld.
  if (targetDividendRate === 0) {
    if (!isProfitable) constraintFlags.dividend_unprofitable = true;
    if (!(liquidCapital > effectiveCashFloor)) constraintFlags.dividend_cash_floor = true;
    if (corpMargin < 15) constraintFlags.dividend_margin_below_min = true;
  }
  if (dividendsAllowed && targetDividendRate !== (corp.dividendRate ?? 0)) {
    updates.dividendRate = targetDividendRate;
  }

  // ── 5. Sector expansion ───────────────────────────────────────────────────
  // Candidate search, ordinary entry gates, and the funnel diagnostic naming
  // the first binding gate. See evaluateNppEntry. The frontier fallback (5b)
  // overlays this evaluation; the shared priced founding block below prices
  // whichever target survives.
  const surplusCash = liquidCapital - effectiveCashFloor;
  // Plants idle for want of cash hold founding and every reinvestment leg.
  // nppDividendAfterTaxStage >= 2: no founding or growth from cash at or under the floor.
  // A short-lane financed build still goes through (rules/shortageGrowthFinance): the
  // cash growth budget is zero under the floor, so only the loan can size units.
  const cashRunCut = corpHeldByCashCut(sectors, ctx.fundedWorldEpoch, ctx.turn);
  const floorHold = plants?.holdExpansionAtCashFloor === true && !(surplusCash > 0);
  const cashCutHold = cashRunCut || floorHold;
  const homeCountry = corp.countryId;
  const placementLimited = operator.sectorTypes !== null || operator.countryIds !== null;
  const allowedRegionSet = groupDirection?.regions.length ? new Set(groupDirection.regions) : null;
  let entryPools = policyCandidates;
  if (allowedRegionSet || primaryIndustryOnly || placementLimited) {
    const homeCandidates =
      operator.countryIds && !operator.countryIds.has(homeCountry)
        ? []
        : (policyCandidates.get(homeCountry) ?? []).filter(
            ({ stateId, sectorType }) =>
              (!allowedRegionSet || allowedRegionSet.has(stateId)) &&
              allowsNppIndustryInvestment(operatingCorpType, sectorType, primaryIndustryOnly) &&
              operatorAllowsPlacement(operator, sectorType, homeCountry)
          );
    entryPools = new Map([[homeCountry, homeCandidates]]);
  }
  const groupAllowsInvestment = groupDirection?.allowInvestment !== false;
  const policyAllowsFounding = foundAllowed && groupAllowsInvestment;
  const entry = evaluateNppEntry({
    corp,
    sectors: sectorsAfterConversion(sectors, conversionApplied),
    candidatesByCountry: entryPools,
    stateControlled,
    priceRatioOf,
    placementSignals,
    plantsEnabled: plants?.enabled === true,
    eraUnitScale: plants?.eraUnitScale ?? 1,
    profitable: isProfitable,
    marginPct: corpMargin,
    marginFloorPct: effectiveExpansionMinMargin,
    surplusCash,
    minCash: effectiveExpansionMinCash,
    sectorCount: effectiveSectors,
    logisticsSupportedSectors,
    allowExpansion: levers.allowExpansion && policyAllowsFounding,
    policyAllowsFounding,
    ordinaryEntryEligible: ctx.ordinaryEntryEligible,
    shortageEntryEligible: ctx.shortageEntryEligible,
    criticalLogisticsEntryEligible: ctx.criticalLogisticsEntryEligible,
    criticalLogisticsShortageEligible: ctx.criticalLogisticsShortageEligible,
    retailExpansionPaused: ctx.retailExpansionPaused,
    entryCapReached: newSectors.length >= NPP_SHORTAGE_ENTRIES_PER_TURN,
    fundedRecipeWorld: ctx.fundedRecipeWorld,
    groupSupplyNeeds: ctx.groupSupplyNeeds,
    turn: ctx.turn,
  });
  const {
    entryCandidate,
    expansion,
    hasLogisticsCapacity,
    marketEntryEligible,
    criticalShortage: entryCriticalShortage,
    allowExpansion: entryAllowsExpansion,
    exceptionalShortageEntry,
    ordinaryEntryTargetGlutted,
    ordinaryEntry,
    foundingStrategyId,
  } = entry;
  entryDiagnostic = entry.diagnostic;
  // Whether the founding evaluation below runs at all. Captured so the
  // capacity observation can tell pre-evaluation gates (eligibility, demand)
  // from affordability gates; `newSectors` is still empty here, so the cap
  // term is trivially true and needs no gate of its own.
  // ── 5b. Frontier-entry experiment fallback (issue #991) ───────────────────
  // A policy-cleared candidate rejected only on an expectational gate gets
  // one priced evaluation through the shared founding block below. See
  // evaluateFrontierCandidate for the relaxable reasons, gate revalidation,
  // and slot checks.
  const frontier = evaluateFrontierCandidate({
    turnState: ctx.frontierEntry,
    corp,
    candidate: entryCandidate,
    diagnostic: entryDiagnostic,
    placementSignals,
    gates: {
      allowExpansion: entryAllowsExpansion,
      hasLogisticsCapacity,
      marketEntryEligible,
      retailBlocked: ctx.retailExpansionPaused === true && entryCandidate?.sectorType === "retail",
      targetGlutted: ordinaryEntryTargetGlutted,
    },
  });
  // The ordinary target when the corp earned it, else the experiment's
  // second-chance target. `expansion` is the entry candidate itself whenever
  // it is non-null, so the block below prices the same slot either way.
  const foundingTarget = expansion ?? frontier?.target ?? null;
  const foundingBlockEntered =
    policyAllowsFounding &&
    !cashCutHold &&
    foundingTarget !== null &&
    newSectors.length < NPP_SHORTAGE_ENTRIES_PER_TURN &&
    (ordinaryEntry || exceptionalShortageEntry || frontier !== null);
  // Founding outcome tracked across the priced branches for the capacity
  // observation; see capacityDecisionTelemetry. Blank until a branch prices
  // the candidate: pre-pricing gates observe explicit zeros, never a
  // fabricated quote.
  const foundingOutcome = createFoundingCapacityOutcome();
  const autopilotCapexBudget = autopilot
    ? autopilotCapexBudgetLocal(liquidCapital, effectiveCashFloor)
    : Number.POSITIVE_INFINITY;
  const foundingResult = decideNppFounding({
    foundingCapexLimitLocal: ctx.previewAutopilotFounding
      ? Number.POSITIVE_INFINITY
      : autopilotCapexBudget,
    foundingBlockEntered,
    plants,
    foundingTarget,
    nationalShare,
    liquidCapital,
    exceptionalShortageEntry,
    borrowAllowed,
    ctx,
    toCorpLocal,
    effectiveCashFloor,
    placementSignals,
    foundingStrategyId,
    entryDiagnostic,
    foundingOutcome,
    corp,
    cashToAnchor,
    newSectors,
    demandClaims,
    cashLocal,
  });
  entryDiagnostic = foundingResult.entryDiagnostic;
  cashLocal = foundingResult.cashLocal;
  const { foundingCashLocal, foundingCreditLocal, shortageCreditRequest } = foundingResult;

  // Cash-retention discipline: never pay discretionary dividends above any
  // parent mandate floor when the corporation is actively requesting shortage
  // credit or blocked from expanding by the cash floor.
  const expansionCashStarved =
    shortageCreditRequest != null ||
    (levers.allowExpansion &&
      (entryDiagnostic?.reason === "cash_floor" || entryDiagnostic?.reason === "credit_requested"));
  if (dividendsAllowed && expansionCashStarved && targetDividendRate > parentDividendFloor) {
    targetDividendRate = parentDividendFloor;
    if (targetDividendRate !== (corp.dividendRate ?? 0)) {
      updates.dividendRate = targetDividendRate;
    } else {
      delete updates.dividendRate;
    }
  }

  // Frontier experiment slot accounting: every placement consumes one
  // cohort and one controller slot; experiment placements carry the trial
  // marker. See settleFrontierEntryPlacement.
  entryDiagnostic = settleFrontierEntryPlacement({
    turnState: ctx.frontierEntry,
    frontier,
    diagnostic: entryDiagnostic,
    corp,
    fallbackCandidate: entryCandidate,
    ordinaryEntry,
    exceptionalShortageEntry,
  });

  // One founding observation per corp per turn; gate evaluation lives in
  // capacityDecisionTelemetry.
  pushFoundingCapacityObservation(capacityObservations, {
    cohort: capacityCohort,
    competitorCount: entryCandidate
      ? rivalCount(entryCandidate.stateId, entryCandidate.sectorType)
      : 0,
    outcome: foundingOutcome,
    fallbackCashHeadroomAnchor: cashToAnchor(cashLocal - effectiveCashFloor),
    gates: {
      allowExpansion: entryAllowsExpansion,
      isProfitable: isProfitable || entryCriticalShortage,
      corpMargin,
      minMargin: entryCriticalShortage ? Number.NEGATIVE_INFINITY : effectiveExpansionMinMargin,
      entryCandidate: entryCandidate
        ? { stateId: entryCandidate.stateId, sectorType: entryCandidate.sectorType }
        : null,
      hasLogisticsCapacity,
      marketEntryEligible,
      shortageEntryEligible: ctx.shortageEntryEligible === true,
      retailExpansionPaused: ctx.retailExpansionPaused === true,
      ordinaryEntryTargetGlutted,
      exceptionalShortageEntry,
      cashCutHold,
      blockEntered: foundingBlockEntered,
      plantsEnabled: plants?.enabled === true,
      expansionPresent: expansion !== null,
      surplusCash,
      minCash: effectiveExpansionMinCash,
    },
  });

  // ── 6. Capacity reinvestment (plants only) ────────────────────────────────
  //
  // The replacement for the growth-target decision the AI lost under plants.
  // See the NPP_REINVEST_* constants block for the rule, the arithmetic and the
  // calibration. Non-plants worlds skip this block entirely and are byte-
  // identical to before.
  //
  // STATE-OWNED ENTERPRISES ARE EXCLUDED. Everything below is PRIVATE-SECTOR
  // machinery: it rations the build against the corp's own liquid cash
  // (`effectiveCashFloor`, `NPP_REINVEST_MAINTENANCE_CASH_SHARE`) because a
  // private corp's capex is funded out of retained earnings. An SOE's is not —
  // a state enterprise funds capacity from state channels, and its treasury
  // backstop deliberately covers only its OPERATING loss (see
  // `coverableSoeShortfallAnchor`; covering build orders was the P3b exploit).
  // Running an SOE through this path therefore charges it cash the state never
  // gave it and leaves it permanently insolvent. Its channels are instead:
  //   • command economies — the Gosbank directed-credit tranche, floored at one
  //     turn of depreciation replacement (`commandEconomyTurn`);
  //   • every other state-owned corp — the budgeted state capex grant from the
  //     owning treasury (`processSoeOperations`).
  // Note this is the CANONICAL `isStateOwned` reader, not `ownershipState`
  // alone: the seeded NatCorps and the command-economy national enterprises
  // carry `countryOwnerId` and no `ownershipState`, so the old local check saw
  // them as private.
  ({ cashLocal } = decideNppCapacityReinvestment({
    plants,
    corp,
    groupDirection,
    ctx,
    demandClaims,
    autopilot,
    autopilotCapexBudgetTurn: Math.max(0, autopilotCapexBudget - (foundingCashLocal ?? 0)),
    cashLocal,
    effectiveCashFloor,
    capacityCohort,
    rivalCount,
    cashToAnchor,
    capacityObservations,
    sectorProfits,
    operatingCorpType,
    primaryIndustryOnly,
    divestedSectorIds,
    stateControlled,
    cashRunCut,
    floorHold,
    placementSignals,
    priceRatioOf,
    levers,
    operator,
    toCorpLocal,
    nationalShare,
    commodityRatioFor,
    borrowAllowed,
    sectorEconomicToCorpLocal,
    totalIncome,
    constructionFinanceIntents,
    sectorUpdates,
    now,
    reinvestments,
  }));

  // Expansion and shareholder returns can coexist. The build paths above have
  // already paid capex and preserved the effective cash floor; forcing the
  // dividend rate to zero here made continuously-growing NPP corporations
  // retain every future profitable turn as well. The margin-based rate from
  // section 4 applies only to positive after-tax income at settlement time, so
  // it cannot spend the operating reserve or distribute a loss.

  const lastDecision = buildNppLastDecision({
    turn: ctx.turn,
    strategy: strategyDecision?.state.id ?? "expand",
    passive: false,
    foundedCount: newSectors.length,
    reinvestedCount: reinvestments.length,
    listedCount: listedForSaleIds.size,
    divestedCount: divestedSectorIds.length,
    pricingAdjustments,
    entryReason: entryDiagnostic?.reason,
    isCashCrisis,
    debtDominant,
    corpMargin,
    groupMandateActive: groupDirection != null,
    allowInvestment: groupDirection?.allowInvestment !== false,
  });
  const priorDecision = corp.nppLastDecision;
  if (
    !priorDecision ||
    priorDecision.strategy !== lastDecision.strategy ||
    priorDecision.summary !== lastDecision.summary ||
    priorDecision.reason !== lastDecision.reason ||
    priorDecision.constraint !== lastDecision.constraint
  ) {
    updates.nppLastDecision = lastDecision;
  }

  return {
    corpId: corp._id,
    updates,
    // Ticket #1260: the cash leg travels as a DELTA, never as an absolute write.
    // These ops are appended to the corporation bulkWrite AFTER this turn's
    // income `$inc`, so a `$set` of the balance overwrote the credit and the
    // whole turn's operating income vanished. `cashLocal` starts at the opening
    // `liquidCapital` and every path above adjusts it — a market-entry credit
    // up, a founding cost or growth capex down — so this one subtraction is the
    // net movement whichever path ran. See `nppCashWrite.ts`.
    liquidCapitalDelta: cashLocal - liquidCapital,
    ...(foundingCashLocal === undefined ? {} : { foundingCashLocal }),
    ...(foundingCreditLocal === undefined ? {} : { foundingCreditLocal }),
    cashFloorLocal: effectiveCashFloor,
    sectorUpdates,
    newSectors: newSectors.length > 0 ? newSectors : undefined,
    divestedSectorIds: divestedSectorIds.length > 0 ? divestedSectorIds : undefined,
    demandClaims: demandClaims.length > 0 ? demandClaims : undefined,
    reinvestments: reinvestments.length > 0 ? reinvestments : undefined,
    constructionFinanceIntents:
      constructionFinanceIntents.length > 0 ? constructionFinanceIntents : undefined,
    shortageCreditRequest,
    entryDiagnostic,
    conversionCharge,
    strategy: strategyDecision?.state,
    capacityObservations,
    ...(autopilot
      ? {
          autopilotSignals: {
            chronicLowFill: situation.chronicLowFill,
            debtDominant,
            losingSectors: autopilotLosers,
          },
          autopilotBudgetChanges,
        }
      : {}),
    operatorObservation: buildNppOperatorObservation({
      sectorType: operatingCorpType,
      cashNegative: cashLocal < 0,
      passive: false,
      profitable: isProfitable,
      marginPct: corpMargin,
      cashCrisis: isCashCrisis,
      entryReason: entryDiagnostic?.reason,
      dividendRate: targetDividendRate,
      divestedSectors: divestedSectorIds.length,
      reinvestments: reinvestments.length,
      cashHeadroomAnchor: cashToAnchor(cashLocal - effectiveCashFloor),
      constraintFlags,
    }),
  };
}
