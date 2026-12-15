import { nationalServiceFunding } from "@/lib/appropriations/rules/programFunding";
import { resolveAppropriationsFlagsFromGameState } from "@/lib/appropriations/runtimeScope";
import type { Db, ObjectId } from "mongodb";
import type {
  FederalBudget,
  EnactedLaw,
  FederalBudgetSnapshot,
  CreditRating,
  SovereignCrisisState,
} from "@/lib/db/types/budget";
import { assertTreasuryAuthority } from "@/lib/nationalization/authority";
import type { StateBudget } from "@/lib/db/types/budget";
import type { State } from "@/lib/db/types/state";
import type { RegionalBudget } from "@/lib/db/types/regionalBudget";
import { regionalGrantAmount } from "@/lib/budget/regionalGrantField";
import type { GameConfig } from "@/lib/db/types/gameConfig";
import type { GameState } from "@/lib/db/types/gameState";
import { COUNTRY_CONFIGS, isParliamentarySystem, type CountryId } from "@/lib/constants/countries";
import { FISCAL_YEAR_START_TURN_IN_YEAR, calculateFiscalYear } from "@/lib/budget/fiscalYear";
import { calculateFederalLawAnnualCosts, normalizeFederalSpending } from "@/lib/budget/spending";
import { federalSurplus } from "@/lib/budget/federalSurplus";
import { liveNationalGdpUnits } from "@/lib/budget/rules/gdpDenominator";
import { TURNS_PER_YEAR, STARTING_YEAR } from "@/lib/constants/turnTime";
import { formulaGrants } from "@/lib/seeds/reference/formulaGrants";
import { resolveCountryCurrencyCode } from "@/lib/currency/govBudgetFields";
import { estimateCountryOwnedBudgetNetLocal } from "@/lib/budget/publicEnterpriseRevenue";
import { readStateOwnershipConcentration } from "@/lib/nationalization/concentration";
import { nationalLawCountryQuery } from "@/lib/policy/nationalPolicyRecords";
import { effectiveBorrowingLimit } from "@/lib/budget/borrowingLimit";
import {
  summariseFiscalConsolidation,
  type ConsolidationPackageInput,
  type FiscalConsolidationSummary,
} from "@/lib/budget/rules/fiscalStabilizer";
import { loadDefenseFunding } from "./defenseFunding";
import { loadBudgetDisplayAccounts } from "./budgetDisplayAccounts";
import { loadOrganizationContributions } from "./organizationContributions";
import { getGameStatePresetOrDefault } from "@/lib/db/collections/gameState";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { isSovereignMarketLocked } from "@/lib/sovereignDefault/rules/marketAccess";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { statesCollection } from "@/lib/db/repositories/states";
import { stateBudgetsCollection } from "@/lib/db/repositories/stateBudgets";
import { legislationTypesCollection } from "@/lib/db/repositories/legislationTypes";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { enactedLawsCollection } from "@/lib/db/repositories/enactedLaws";
import { federalBudgetSnapshotsCollection } from "@/lib/db/repositories/federalBudgetSnapshots";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import { sovereignMaturityLadder } from "@/lib/budget/rules/maturityLadder";
import { spendingAreaForLaw, type SpendingAreaId } from "@/lib/budget/rules/portfolioSpendingLines";
import { sovereignBondOutstanding } from "@/lib/bonds/sovereignPrincipal";
import { regionalBudgetsCollection } from "@/lib/db/repositories/regionalBudgets";
import { loadResetTreasuryCashTargetsFromGameState } from "@/lib/resetFinance/treasuryTarget";

/** One point on the fiscal-year trend series (stat strip compare + debt sparkline). */
export interface FyHistoryPoint {
  fy: number;
  revenue: number;
  spending: number;
  debtToGdp: number;
  gdp: number;
  rating: CreditRating;
  /** Inputs for the prior close's rate breakdown, when the record carries them. */
  debtRate?: number;
  debtInterest?: number;
  debtPrincipal?: number;
  investorConfidence?: number;
  gdpGrowth?: number;
  inflationRate?: number;
  imfBailoutActive?: boolean;
}

type FyHistorySnap = {
  fiscalYear: number;
  budget: {
    revenue: { total: number };
    spending: { total: number; debtInterest?: number };
    debtToGdpRatio: number;
    gdp: number;
    creditRating: CreditRating;
    debt?: { interestRate?: number; principal?: number };
    economicFactors?: { gdpGrowth?: number; inflationRate?: number };
    investorConfidence?: number;
    imfSovereignBailoutActive?: boolean;
  };
};

type FyHistoryLive = {
  fiscalYear: number;
  revenue: { total: number };
  spending: { total: number; debtInterest?: number };
  debtToGdpRatio: number;
  gdp: number;
  creditRating: CreditRating;
  debt?: { interestRate?: number; principal?: number };
  economicFactors?: { gdpGrowth?: number; inflationRate?: number };
  investorConfidence?: number;
  imfSovereignBailoutActive?: boolean;
};

/**
 * Assemble the ascending FY trend series from frozen snapshots plus the live
 * resolved budget. The live year overrides any same-FY snapshot (the live
 * accounts are authoritative), so a trend never double-counts the current year.
 */
export function buildFyHistory(
  snaps: FyHistorySnap[],
  live: FyHistoryLive | null
): FyHistoryPoint[] {
  const byFy = new Map<number, FyHistoryPoint>();
  for (const s of snaps) {
    byFy.set(s.fiscalYear, {
      fy: s.fiscalYear,
      revenue: s.budget.revenue.total,
      spending: s.budget.spending.total,
      debtToGdp: s.budget.debtToGdpRatio,
      gdp: s.budget.gdp,
      rating: s.budget.creditRating,
      debtRate: s.budget.debt?.interestRate,
      debtInterest: s.budget.spending.debtInterest,
      debtPrincipal: s.budget.debt?.principal,
      investorConfidence: s.budget.investorConfidence,
      gdpGrowth: s.budget.economicFactors?.gdpGrowth,
      inflationRate: s.budget.economicFactors?.inflationRate,
      imfBailoutActive: s.budget.imfSovereignBailoutActive,
    });
  }
  if (live) {
    byFy.set(live.fiscalYear, {
      fy: live.fiscalYear,
      revenue: live.revenue.total,
      spending: live.spending.total,
      debtToGdp: live.debtToGdpRatio,
      gdp: live.gdp,
      rating: live.creditRating,
      debtRate: live.debt?.interestRate,
      debtInterest: live.spending.debtInterest,
      debtPrincipal: live.debt?.principal,
      investorConfidence: live.investorConfidence,
      gdpGrowth: live.economicFactors?.gdpGrowth,
      inflationRate: live.economicFactors?.inflationRate,
      imfBailoutActive: live.imfSovereignBailoutActive,
    });
  }
  return [...byFy.values()].sort((a, b) => a.fy - b.fy);
}

/** Live sovereign-health signals for the Sovereign Health panel (read-only). */
export type SovereignCeilingStatus = "clear" | "warning" | "critical" | "exceeded";

export interface SovereignProjection {
  state: SovereignCrisisState;
  demandRatio: number | null;
  failedAuctions: number;
  marketAccess: "Open" | "Locked";
  marketAccessUntilTurn: number | null;
  ceilingUseRatio: number | null;
  ceilingHeadroom: number | null;
  ceilingHeadroomYears: number | null;
  ceilingStatus: SovereignCeilingStatus;
  /** Latest austerity package while its approval cost is still fading. */
  consolidation: FiscalConsolidationSummary | null;
}

type SovereignProjectionBudget = {
  sovereignCrisisState?: SovereignCrisisState;
  lastAuctionDemandRatio?: number;
  failedAuctionConsecutiveCount?: number;
  marketAccessLockedUntilTurn?: number | null;
  debt?: Pick<FederalBudget["debt"], "principal" | "ceiling">;
  revenue?: Pick<FederalBudget["revenue"], "total">;
  spending?: Pick<FederalBudget["spending"], "total">;
  fiscalConsolidation?: { lastPackage?: ConsolidationPackageInput | null };
};

function projectCeiling(
  budget: SovereignProjectionBudget
): Pick<
  SovereignProjection,
  "ceilingUseRatio" | "ceilingHeadroom" | "ceilingHeadroomYears" | "ceilingStatus"
> {
  const principal = budget.debt?.principal;
  const ceiling = budget.debt?.ceiling;
  if (
    principal == null ||
    ceiling == null ||
    !Number.isFinite(principal) ||
    !Number.isFinite(ceiling) ||
    ceiling <= 0
  ) {
    return {
      ceilingUseRatio: null,
      ceilingHeadroom: null,
      ceilingHeadroomYears: null,
      ceilingStatus: "clear",
    };
  }

  const ceilingUseRatio = Math.max(0, principal) / ceiling;
  const ceilingHeadroom = Math.max(0, ceiling - Math.max(0, principal));
  const revenue = budget.revenue?.total;
  const spending = budget.spending?.total;
  const deficit =
    revenue != null && spending != null && Number.isFinite(revenue) && Number.isFinite(spending)
      ? Math.max(0, spending - revenue)
      : 0;
  const ceilingHeadroomYears =
    deficit > 0 && ceilingHeadroom > 0 ? ceilingHeadroom / deficit : null;

  let ceilingStatus: SovereignCeilingStatus = "clear";
  if (ceilingUseRatio > 1) {
    ceilingStatus = "exceeded";
  } else if (
    ceilingUseRatio >= 0.95 ||
    (ceilingHeadroomYears != null && ceilingHeadroomYears < 1)
  ) {
    ceilingStatus = "critical";
  } else if (
    ceilingUseRatio >= 0.85 ||
    (ceilingHeadroomYears != null && ceilingHeadroomYears < 2.5)
  ) {
    ceilingStatus = "warning";
  }

  return { ceilingUseRatio, ceilingHeadroom, ceilingHeadroomYears, ceilingStatus };
}

/**
 * Project the budget's live sovereign-default signals into the read shape the
 * Sovereign Health panel consumes. Absent fields default to a healthy "normal /
 * Open" posture (pre-migration / un-stressed countries).
 */
export function projectSovereign(
  budget: SovereignProjectionBudget,
  currentTurn: number
): SovereignProjection {
  const lockUntil = budget.marketAccessLockedUntilTurn ?? null;
  const locked = isSovereignMarketLocked(lockUntil, currentTurn);
  return {
    state: budget.sovereignCrisisState ?? "normal",
    demandRatio: budget.lastAuctionDemandRatio ?? null,
    failedAuctions: budget.failedAuctionConsecutiveCount ?? 0,
    marketAccess: locked ? "Locked" : "Open",
    marketAccessUntilTurn: locked ? lockUntil : null,
    ...projectCeiling(budget),
    consolidation: summariseFiscalConsolidation(
      budget.fiscalConsolidation?.lastPackage,
      currentTurn,
      TURNS_PER_YEAR
    ),
  };
}

export async function loadFederalBudgetDetail(params: {
  db: Db;
  countryId: CountryId;
  requestUrl: string;
  /**
   * Acting viewer's character id (for the Finance-Minister lens gate). When the
   * seated finance-minister-equivalent of this country, the response sets
   * `isFinanceMinister: true`. Omit for unauthenticated / character-less reads.
   */
  characterId?: ObjectId;
}) {
  const { db, countryId, requestUrl, characterId } = params;
  const budgetId = countryId === COUNTRY_CONFIGS.US.id ? "federal" : countryId;
  const budgetCountryId = countryId;
  const grantLabel = COUNTRY_CONFIGS[budgetCountryId].centralGovernmentLabel;
  const grantRecipientLabel =
    budgetCountryId === COUNTRY_CONFIGS.UK.id
      ? "Nation / Region"
      : budgetCountryId === COUNTRY_CONFIGS.DE.id
        ? "Land"
        : budgetCountryId === COUNTRY_CONFIGS.CN.id
          ? "Macro-Region"
          : COUNTRY_CONFIGS[budgetCountryId].regionLabel;

  const snapshotDocs = await federalBudgetSnapshotsCollection(db)
    .find<FyHistorySnap>(
      { countryId },
      {
        projection: {
          fiscalYear: 1,
          "budget.revenue.total": 1,
          "budget.spending.total": 1,
          "budget.spending.debtInterest": 1,
          "budget.debtToGdpRatio": 1,
          "budget.gdp": 1,
          "budget.creditRating": 1,
          "budget.debt.interestRate": 1,
          "budget.debt.principal": 1,
          "budget.economicFactors.gdpGrowth": 1,
          "budget.economicFactors.inflationRate": 1,
          "budget.investorConfidence": 1,
          "budget.imfSovereignBailoutActive": 1,
        },
      }
    )
    .toArray();
  const availableFiscalYears = snapshotDocs.map((s) => s.fiscalYear).sort((a, b) => b - a);
  const fyHistorySnaps = snapshotDocs;

  const { searchParams } = new URL(requestUrl);
  const rawFiscalYear = searchParams.get("fiscalYear");
  const requestedFY = rawFiscalYear ? parseInt(rawFiscalYear, 10) : null;

  if (requestedFY && !Number.isNaN(requestedFY)) {
    const snapshot = await federalBudgetSnapshotsCollection(db).findOne({
      _id: `${countryId}:FY${requestedFY}`,
    });
    if (!snapshot) return { ok: false as const, status: 404, error: "Snapshot not found" };

    const [snapshotGameState, snapshotGameConfig] = await Promise.all([
      gameStateCollection(db).findOne({ _id: "current" }, { projection: { currentYear: 1 } }),
      gameConfigCollection(db).findOne(
        { _id: "default" },
        { projection: { commandEconomyEnabled: 1 } }
      ),
    ]);

    const snapshotCurrencyCode =
      snapshot.budget.currencyCode ?? resolveCountryCurrencyCode({ countryId: snapshot.countryId });
    return {
      ok: true as const,
      body: {
        budget: {
          ...snapshot.budget,
          _id: budgetId,
          countryId: snapshot.countryId,
          fiscalYear: snapshot.fiscalYear,
          updatedAt: snapshot.createdAt,
        },
        currencyCode: snapshotCurrencyCode,
        primeRate: 0,
        turnsUntilFY: 0,
        stateGrantBreakdown: snapshot.stateGrants.map((g) => ({
          stateId: g.stateId,
          stateName: g.stateName,
          federalGrants: g.amount,
        })),
        enactedLaws: snapshot.enactedLaws,
        grantLabel,
        grantRecipientLabel,
        formulaGrants: [],
        isSnapshot: true,
        snapshotFiscalYear: snapshot.fiscalYear,
        availableFiscalYears,
        fyHistory: buildFyHistory(fyHistorySnaps, null),
        // Historical view: the sovereign state machine is a live-only concept,
        // and the minister lens is not offered on a frozen snapshot.
        sovereign: projectSovereign({}, 0),
        isFinanceMinister: false,
        // Regime banding for the Planned Economy panel (year ≈ FY on snapshots).
        currentYear: snapshot.fiscalYear ?? snapshotGameState?.currentYear ?? null,
        commandEconomyEnabled: snapshotGameConfig?.commandEconomyEnabled === true,
      },
    };
  }

  const [storedNationalBudgetDoc, gameState, centralBank, gameConfig] = await Promise.all([
    federalBudgetCollection(db).findOne({ _id: budgetId }),
    gameStateCollection(db).findOne(
      { _id: "current" },
      {
        projection: {
          currentTurn: 1,
          appropriationsEnabled: 1,
          appropriationsStartTurn: 1,
          currentYear: 1,
          startingYear: 1,
          preset: 1,
          resetWorldId: 1,
          metricsSystemVersion: 1,
          cabinetSystemVersion: 1,
          resetVersionSeeds: 1,
        },
      }
    ),
    centralBanksCollection(db).findOne(
      COUNTRY_CONFIGS[countryId].centralBank.sharedBankId
        ? { _id: COUNTRY_CONFIGS[countryId].centralBank.sharedBankId }
        : { countryId },
      { projection: { primeRate: 1, reserveBalance: 1 } }
    ),
    gameConfigCollection(db).findOne(
      { _id: "default" },
      {
        projection: {
          commandEconomyEnabled: 1,
          interstateMoneyWiringEnabled: 1,
          treasuryCashLedgerEnabled: 1,
          politicalEconomyV2Enabled: 1,
        },
      }
    ),
  ]);
  const resetTreasuryTarget = (
    await loadResetTreasuryCashTargetsFromGameState(db, gameState, [budgetCountryId], true)
  ).get(budgetCountryId);

  let storedNationalBudget = storedNationalBudgetDoc;
  let usingSeedFallback = false;
  if (!storedNationalBudget) {
    const { initialNationalBudgets } = await import("@/lib/seeds/reference/budgets");
    const fallbackBudget = initialNationalBudgets.find((budget) => budget.countryId === countryId);
    if (fallbackBudget) {
      storedNationalBudget = {
        ...fallbackBudget,
        updatedAt: new Date(),
      } as FederalBudget;
      usingSeedFallback = true;
    }
  }
  if (!storedNationalBudget) {
    return { ok: false as const, status: 404, error: "National budget not found" };
  }

  const borrowingLimit = effectiveBorrowingLimit({
    countryId: budgetCountryId,
    gdp: storedNationalBudget.gdpSmoothed ?? storedNationalBudget.gdp,
    storedCeiling: storedNationalBudget.debt?.ceiling ?? 0,
  });
  storedNationalBudget = {
    ...storedNationalBudget,
    debt: { ...storedNationalBudget.debt, ceiling: borrowingLimit },
  };

  const currentTurn = gameState?.currentTurn ?? 0;
  const turnInYear = ((currentTurn - 1) % TURNS_PER_YEAR) + 1;
  const rawTurnsUntilFY = FISCAL_YEAR_START_TURN_IN_YEAR - turnInYear;
  const turnsUntilFY = rawTurnsUntilFY <= 0 ? rawTurnsUntilFY + TURNS_PER_YEAR : rawTurnsUntilFY;

  // Preset-aware calendar year. Prefer the engine-maintained `currentYear`
  // (the SSOT updated every turn); fall back to the world's `startingYear`
  // (1991 / 2019 / …) plus elapsed game-years, then the global `STARTING_YEAR`
  // for legacy rows predating both fields. The old code used `STARTING_YEAR`
  // unconditionally, so a 1991 world's budget header showed 2019-based years.
  const startingYear = gameState?.startingYear ?? STARTING_YEAR;
  const currentYear =
    gameState?.currentYear ?? startingYear + Math.floor((currentTurn - 1) / TURNS_PER_YEAR);
  const liveFiscalYear = calculateFiscalYear(currentYear, currentTurn);

  let resolvedNationalBudget: FederalBudget;
  if (usingSeedFallback) {
    const spending = normalizeFederalSpending(storedNationalBudget.spending);
    resolvedNationalBudget = {
      ...storedNationalBudget,
      fiscalYear: liveFiscalYear,
      spending,
      surplus: federalSurplus({ revenue: storedNationalBudget.revenue, spending }),
    };
  } else {
    const accounts = await loadBudgetDisplayAccounts(
      db,
      storedNationalBudget,
      countryId,
      currentTurn,
      gameConfig?.interstateMoneyWiringEnabled === true
    );
    resolvedNationalBudget = {
      ...storedNationalBudget,
      fiscalYear: liveFiscalYear,
      ...accounts,
      surplus: federalSurplus(accounts),
    };
  }
  if (resetTreasuryTarget) {
    resolvedNationalBudget = {
      ...resolvedNationalBudget,
      treasuryCashLocal: resetTreasuryTarget.cashLocal,
    };
  }

  const states = await statesCollection(db).find({ countryId: budgetCountryId }).toArray();
  // A1 SSOT: national GDP is the live sum of regional gdp, not the fiscal-close
  // snapshot in `budget.gdp`, which runs up to 6.5% behind between rollovers.
  // See lib/budget/gdpDenominator.
  const liveGdpUnits = liveNationalGdpUnits(states);
  const stateIds = states.map((state) => state._id);
  const [stateBudgets, regionalBudgets] = await Promise.all([
    stateBudgetsCollection(db)
      .find({ stateId: { $in: stateIds } })
      .toArray(),
    isParliamentarySystem(COUNTRY_CONFIGS[budgetCountryId])
      ? regionalBudgetsCollection(db)
          .find({ _id: { $in: stateIds } })
          .toArray()
      : Promise.resolve([] as RegionalBudget[]),
  ]);
  const stateBudgetMap = new Map(stateBudgets.map((budget) => [budget.stateId, budget]));
  const regionalBudgetMap = new Map(regionalBudgets.map((budget) => [budget._id, budget]));

  const stateGrantBreakdown = states
    .map((state) => {
      const regionalBudget = regionalBudgetMap.get(state._id);
      const stateBudget = stateBudgetMap.get(state._id);
      // Table lookup, not an if/else chain with a default fallback: a chained default
      // would report DDM 0 instead of the correct figure for unnamed countries.
      // `undefined` here means "no grant field mapped for this country", which falls
      // back to the stateBudgets figure exactly as a missing regionalBudget does.
      const federalGrants =
        regionalGrantAmount(budgetCountryId, regionalBudget) ??
        stateBudget?.revenue?.federalGrants ??
        0;
      return {
        stateId: state._id,
        stateName: state.name,
        federalGrants,
      };
    })
    .sort((a, b) => b.federalGrants - a.federalGrants);

  const enactedLawQuery: Record<string, unknown> = {
    scope: "national",
    ...nationalLawCountryQuery(budgetCountryId),
    repealedAt: { $exists: false },
  };
  const enactedLaws = await enactedLawsCollection(db).find(enactedLawQuery).toArray();

  // Enrich tax statutes with the revenue line they govern: a tax law's
  // legislationType carries `taxRateChange.taxType`, which is a FederalTaxRates /
  // revenue key (e.g. "domesticCorporateTax"). Lets the budget UI file each
  // statutory tax law under its revenue line instead of a phantom "tax" bucket.
  const legislationTypeIds = Array.from(
    new Set(enactedLaws.map((l) => l.legislationTypeId).filter((id): id is string => !!id))
  );
  const revenueTaxTypeByLegId = new Map<string, string>();
  const spendingAreaByLegId = new Map<string, SpendingAreaId>();
  if (legislationTypeIds.length > 0) {
    const legislationTypes = await legislationTypesCollection<{
      _id: string;
      taxRateChange?: { taxType?: string };
      policyDomain?: string;
      administration?: { primaryPortfolioId?: string };
    }>(db)
      .find(
        { _id: { $in: legislationTypeIds } },
        {
          projection: {
            "taxRateChange.taxType": 1,
            policyDomain: 1,
            "administration.primaryPortfolioId": 1,
          },
        }
      )
      .toArray();
    for (const t of legislationTypes) {
      if (t.taxRateChange?.taxType) revenueTaxTypeByLegId.set(t._id, t.taxRateChange.taxType);
      const area = spendingAreaForLaw({
        legislationTypeId: t._id,
        policyDomain: t.policyDomain,
        portfolioId: t.administration?.primaryPortfolioId,
      });
      if (area) spendingAreaByLegId.set(t._id, area);
    }
  }
  const { items: federalLawCosts } = await calculateFederalLawAnnualCosts(
    db,
    resolvedNationalBudget
  );
  const annualCostByLawId = new Map(
    federalLawCosts.map(({ law, amount }) => [law._id.toString(), amount])
  );
  const enrichedLaws = enactedLaws.map((law) => {
    const revenueTaxType = law.legislationTypeId
      ? revenueTaxTypeByLegId.get(law.legislationTypeId)
      : undefined;
    const annualCost = annualCostByLawId.get(law._id.toString());
    const spendingArea = law.legislationTypeId
      ? spendingAreaByLegId.get(law.legislationTypeId)
      : undefined;
    return {
      ...law,
      ...(spendingArea ? { spendingArea } : {}),
      ...(revenueTaxType ? { revenueTaxType } : {}),
      ...(annualCost != null ? { annualCost } : {}),
    };
  });

  const preset = await getGameStatePresetOrDefault(db);
  const [
    // Signed per-turn State-enterprise (National Corporation) net, in local
    // currency, for the budget's revenue/expenditure State Enterprises line.
    stateEnterpriseNet,
    // State Ownership Concentration Index (SOCI, 0–100) for the State Enterprises card.
    stateOwnershipConcentration,
    // Defence funding position (live budgets only): the enacted line the
    // surplus tile counts vs the force's actual upkeep, plus the appropriation
    // pot. Upkeep beyond the line leaves the treasury as debt without touching
    // any spending row, which is the usual reason a balance falls under a
    // surplus. Read-only; the turn phase stays the sole writer.
    defenseFunding,
    // International organization dues or tribute debited directly from the
    // treasury. These are also read-only; the turn phase remains the sole writer.
    organizationContributions,
  ] = await Promise.all([
    estimateCountryOwnedBudgetNetLocal(db, budgetCountryId),
    readStateOwnershipConcentration(db, budgetCountryId),
    loadDefenseFunding(db, budgetCountryId, storedNationalBudget, preset, currentTurn),
    loadOrganizationContributions(db, budgetCountryId, preset),
  ]);

  // Finance-Minister lens gate: only the seated finance-minister-equivalent sees
  // the confidential lens.
  const isFinanceMinister = characterId
    ? await assertTreasuryAuthority(db, budgetCountryId, characterId)
    : false;

  // Outstanding sovereign face by maturity, for the refinancing ladder. One
  // projected read; the ladder itself is a pure rule.
  const sovereignBonds = await bondsCollection(db)
    .find(
      {
        issuerType: "sovereign",
        countryId: budgetCountryId,
        matured: { $ne: true },
        defaulted: { $ne: true },
      },
      {
        projection: {
          issuerType: 1,
          matured: 1,
          defaulted: 1,
          totalIssued: 1,
          restructureHaircutPercent: 1,
          couponRate: 1,
          maturityTurn: 1,
        },
      }
    )
    .toArray();
  // Same outstanding face the coupon book charges interest on, so the ladder
  // adds up to the interest line instead of drifting by restructure haircuts.
  const maturityLadder = sovereignMaturityLadder(
    sovereignBonds.map((bond) => ({
      principal: sovereignBondOutstanding(bond),
      couponRatePct: bond.couponRate,
      maturityTurn: bond.maturityTurn,
    })),
    {
      currentTurn,
      todayRatePct: (resolvedNationalBudget.debt?.interestRate ?? 0) * 100,
    }
  );

  // This transfer is already in treasury cash. The annual plan stays separate.
  const receipt = resolvedNationalBudget.wageWithholdingReceiptsLocal;
  const wageTaxReceipt =
    receipt &&
    receipt.turn === gameState?.currentTurn &&
    Number.isFinite(receipt.amountLocal) &&
    receipt.amountLocal >= 0
      ? { turn: receipt.turn, amountLocal: receipt.amountLocal }
      : undefined;

  return {
    ok: true as const,
    body: {
      wageTaxReceipt,
      serviceFunding:
        gameConfig?.politicalEconomyV2Enabled === true &&
        !usingSeedFallback &&
        gameState?.currentTurn != null
          ? nationalServiceFunding(
              { ...storedNationalBudget, countryId: budgetCountryId },
              currentTurn,
              resolveAppropriationsFlagsFromGameState(gameState).startTurn
            )
          : undefined,
      budget: resolvedNationalBudget,
      lastSettlement: resetTreasuryTarget?.lastSettlement,
      stateEnterpriseNet,
      stateOwnershipConcentration,
      defenseFunding,
      organizationContributions,
      // Keep the signed fiscal record for older clients. Funded payments use budget.treasuryCashLocal.
      treasuryReserve:
        resolvedNationalBudget.treasuryBalance ?? -(resolvedNationalBudget.debt?.principal ?? 0),
      /** Live national GDP in base currency units, summed from every region this
       *  turn. Prefer this over `budget.gdp` for display. */
      liveGdpUnits,
      currencyCode:
        resolvedNationalBudget.currencyCode ??
        resolveCountryCurrencyCode({ countryId: budgetCountryId }),
      primeRate: centralBank?.primeRate ?? 0,
      turnsUntilFY,
      stateGrantBreakdown,
      enactedLaws: enrichedLaws,
      grantLabel,
      grantRecipientLabel,
      formulaGrants: budgetCountryId === COUNTRY_CONFIGS.US.id ? formulaGrants : [],
      isSnapshot: false,
      availableFiscalYears,
      // FY trend series (stat-strip compare + debt sparkline): snapshots + the
      // live year (which overrides any same-FY snapshot).
      fyHistory: buildFyHistory(fyHistorySnaps, resolvedNationalBudget),
      // Live sovereign-default signals for the Sovereign Health panel.
      sovereign: projectSovereign(resolvedNationalBudget, currentTurn),
      maturityLadder,
      isFinanceMinister,
      currentYear,
      commandEconomyEnabled: gameConfig?.commandEconomyEnabled === true,
      treasuryCashLedgerEnabled: gameConfig?.treasuryCashLedgerEnabled === true,
    },
  };
}
