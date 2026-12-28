import { ObjectId, type Db } from "mongodb";
import { getCountryConfig, type CountryId } from "@/lib/constants/countries";
import { COUNTRY_CURRENCY_MAP, type CurrencyCode } from "@/lib/constants/currencies";
import { getNationalBudgetId } from "@/lib/budget/budgetId";
import { resolveRatioGdp } from "@/lib/budget/rules/gdpDenominator";
import { resolveCountryCurrencyCode } from "@/lib/currency/govBudgetFields";
import { isForexEnabled } from "@/lib/currency/featureFlag";
import { buildPersonalBalanceInc } from "@/lib/currency/characterFunds";
import {
  anchorToCorpCapital,
  corpCapitalToAnchor,
  fxRateForCorpFromMap,
  loadFxRatesRecord,
  resolveCorpLiquidCurrencyCode,
} from "@/lib/currency/corporationCapital";
import { resolveCountryOfficeLayout } from "@/lib/countries/rules/officeLayout";
import { assertTreasuryAuthority } from "@/lib/nationalization/authority";
import { bondPoolCurrency } from "@/lib/bonds/marketPool";
import { freeTreasuryCash } from "@/lib/bonds/rules/sovereignCash";
import { markBankTreasury } from "@/lib/banking/bankTreasuryReceipt";
import { applySovereignDebtAdjustment } from "@/lib/bonds/sovereignDebtHelpers";
import { sovereignMaturityCentralBankId } from "@/lib/bonds/sovereignMaturityPayoutTargets";
import {
  allocateProportionalBuybackUnits,
  calculateSovereignBuybackQuote,
  computeSovereignBuybackCashFloor,
  computeSovereignBuybackTurnLimitFace,
  isSovereignBondBuybackEligible,
  totalSovereignBondUnits,
  type SovereignBuybackQuote,
} from "@/lib/bonds/rules/sovereignBuyback";
import { resolveCanonicalTreasuryCashTarget } from "@/lib/resetFinance/treasuryTarget";
import type { ResetNationalTreasurySnapshot } from "@/lib/resetFinance/rules/treasurySnapshot";
import { BOND_UNIT_FACE_VALUE, type BondHolder } from "@/lib/db/types/bond";
import type { FederalBudget } from "@/lib/db/types/budget";
import type { Corporation } from "@/lib/db/types/corporation";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import { bondMarketPoolsCollection } from "@/lib/db/repositories/bondMarketPools";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { imperialCharactersCollection } from "@/lib/db/repositories/imperialCharacters";
import { indexFundsCollection } from "@/lib/db/repositories/indexFunds";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { resetNationalTreasuriesCollection } from "@/lib/db/repositories/resetNationalTreasuries";
import { getGovernmentFormationsCollection } from "@/lib/db/collections/governmentFormation";
import { boundSession, withSessionDb } from "@/lib/db/sessionDb";
import { emitTx, type TxInput } from "@/lib/financialTxLog/emit";
import { createSystemNewsPost } from "@/lib/news";
import { formatFundsCompact } from "@/lib/utils/formattersCore";
import { getCurrencyPrefix } from "@/lib/utils/budgetCalculations";

export interface EligibleSovereignBuybackTranche {
  bondId: string;
  issuerName: string;
  couponRate: number;
  maturityTurn: number;
  remainingTurns: number;
  totalUnits: number;
  outstandingFaceLocal: number;
  publicFloatUnits: number;
  centralBankUnits: number;
  holderUnits: number;
  currencyCode: CurrencyCode;
  callPremiumRate: number;
  pricePerUnit: number;
}

export interface SovereignBuybackOverview {
  countryId: CountryId;
  currencyCode: CurrencyCode;
  currentTurn: number;
  canExecute: boolean;
  ledgerKind: "resetNationalTreasuries" | "federalBudget.treasuryCashLocal" | "treasuryBalance";
  treasuryCashLocal: number;
  cashFloorLocal: number;
  maxSpendableCashLocal: number;
  annualPrimarySpendingLocal: number;
  totalNationalDebtLocal: number;
  ratioGdpLocal: number;
  turnRetirementCapFaceLocal: number;
  alreadyRetiredFaceThisTurn: number;
  remainingTurnCapFaceLocal: number;
  tranches: EligibleSovereignBuybackTranche[];
}

export interface SovereignBuybackExecutionInput {
  countryId: CountryId;
  bondId: string;
  units: number;
  actorName: string;
  actorCharacterId?: ObjectId;
  isAdmin?: boolean;
}

export interface SovereignBuybackReceipt {
  countryId: CountryId;
  bondId: string;
  currencyCode: CurrencyCode;
  unitsRetired: number;
  retiredFaceLocal: number;
  pricePerUnit: number;
  totalCashCostLocal: number;
  annualInterestSavingsLocal: number;
  remainingInterestSavingsLocal: number;
  fullRetirement: boolean;
  postBuybackCashLocal: number;
  postBuybackDebtLocal: number;
  postBuybackDebtToGdp: number;
  ledgerKind: "resetNationalTreasuries" | "federalBudget.treasuryCashLocal" | "treasuryBalance";
  holderPayoutsCount: number;
}

export type SovereignBuybackExecutionResult =
  { ok: true; receipt: SovereignBuybackReceipt } | { ok: false; status: number; error: string };

class SovereignBuybackConflictError extends Error {
  constructor(message: string) {
    super(message);
    this.name = "SovereignBuybackConflictError";
  }
}

/**
 * Authorize sovereign debt buybacks for the country's seated Finance Minister /
 * Treasury Secretary, sitting Head of Government (President / Prime Minister),
 * or an admin.
 */
export async function canAuthorizeSovereignBuyback(
  db: Db,
  countryId: CountryId,
  characterId: ObjectId | null | undefined,
  isAdmin = false
): Promise<boolean> {
  if (isAdmin) return true;
  if (!characterId) return false;
  if (await assertTreasuryAuthority(db, countryId, characterId)) return true;

  const [state, government] = await Promise.all([
    gameStateCollection(db).findOne({ _id: "current" }, { projection: { preset: 1 } }),
    getGovernmentFormationsCollection(db).findOne(
      { _id: countryId, status: "formed" },
      { projection: { pmCharacterId: 1 } }
    ),
  ]);
  if (government?.pmCharacterId?.equals(characterId)) return true;

  const layout = resolveCountryOfficeLayout(getCountryConfig(countryId, state?.preset));
  const headOffice = layout.headOfGovernmentOfficeKey;
  if (!headOffice) return false;
  const executive = await electedOfficialsCollection(db).findOne(
    {
      countryId,
      officeType: headOffice,
      characterId,
      isNPP: { $ne: true },
    },
    { projection: { _id: 1 } }
  );
  return executive !== null;
}

function resolveAnnualPrimarySpending(budget: FederalBudget): number {
  const total = budget.spending?.total ?? 0;
  const interest = budget.spending?.debtInterest ?? 0;
  return Math.max(0, total - interest);
}

function resolveSpendableCash(
  budget: FederalBudget,
  treasuryCashLedgerEnabled: boolean,
  target: Awaited<ReturnType<typeof resolveCanonicalTreasuryCashTarget>>
): {
  ledgerKind: SovereignBuybackOverview["ledgerKind"];
  cashLocal: number;
} {
  if (treasuryCashLedgerEnabled && target?.isResetTreasury) {
    return {
      ledgerKind: "resetNationalTreasuries",
      cashLocal: freeTreasuryCash(target.cashLocal, budget.bankSovereignClaims),
    };
  }
  if (treasuryCashLedgerEnabled) {
    return {
      ledgerKind: "federalBudget.treasuryCashLocal",
      cashLocal: freeTreasuryCash(
        target?.cashLocal ?? Math.max(0, budget.treasuryCashLocal ?? 0),
        budget.bankSovereignClaims
      ),
    };
  }
  return {
    ledgerKind: "treasuryBalance",
    cashLocal: freeTreasuryCash(
      Math.max(0, budget.treasuryBalance ?? 0),
      budget.bankSovereignClaims
    ),
  };
}

export async function loadSovereignBuybackOverview(
  db: Db,
  countryId: CountryId,
  viewer?: { characterId?: ObjectId | null; isAdmin?: boolean }
): Promise<SovereignBuybackOverview | null> {
  const budgetId = getNationalBudgetId(countryId);
  const [state, config, budget, bonds] = await Promise.all([
    gameStateCollection(db).findOne(
      { _id: "current" },
      {
        projection: {
          currentTurn: 1,
          preset: 1,
          resetWorldId: 1,
          metricsSystemVersion: 1,
          cabinetSystemVersion: 1,
          resetVersionSeeds: 1,
        },
      }
    ),
    gameConfigCollection(db).findOne(
      { _id: "default" },
      { projection: { treasuryCashLedgerEnabled: 1 } }
    ),
    federalBudgetCollection(db).findOne({ _id: budgetId }),
    bondsCollection(db)
      .find({
        issuerType: "sovereign",
        countryId,
        matured: { $ne: true },
        defaulted: { $ne: true },
      })
      .sort({ couponRate: -1, maturityTurn: 1 })
      .toArray(),
  ]);
  if (!budget) return null;

  const currentTurn = state?.currentTurn ?? 0;
  const treasuryCashLedgerEnabled = config?.treasuryCashLedgerEnabled === true;
  const target = treasuryCashLedgerEnabled
    ? await resolveCanonicalTreasuryCashTarget(db, state, countryId, budgetId)
    : null;
  const { ledgerKind, cashLocal } = resolveSpendableCash(budget, treasuryCashLedgerEnabled, target);
  const currencyCode: CurrencyCode =
    resolveCountryCurrencyCode(budget) ?? COUNTRY_CURRENCY_MAP[countryId] ?? "USD";
  const annualPrimarySpendingLocal = resolveAnnualPrimarySpending(budget);
  const cashFloorLocal = computeSovereignBuybackCashFloor(annualPrimarySpendingLocal);
  const maxSpendableCashLocal = Math.max(0, Math.round((cashLocal - cashFloorLocal) * 100) / 100);
  const totalNationalDebtLocal = Math.max(0, budget.debt?.principal ?? 0);
  const ratioGdpLocal = resolveRatioGdp(budget);
  const turnRetirementCapFaceLocal = computeSovereignBuybackTurnLimitFace(totalNationalDebtLocal);
  const alreadyRetiredFaceThisTurn =
    budget.sovereignBuybackTurn === currentTurn
      ? Math.max(0, budget.sovereignBuybackFaceThisTurn ?? 0)
      : 0;
  const remainingTurnCapFaceLocal = Math.max(
    0,
    turnRetirementCapFaceLocal - alreadyRetiredFaceThisTurn
  );

  const tranches: EligibleSovereignBuybackTranche[] = [];
  for (const bond of bonds) {
    const check = isSovereignBondBuybackEligible(bond, currentTurn);
    if (!check.eligible) continue;
    const sampleQuote = calculateSovereignBuybackQuote({
      bond,
      unitsToRetire: 1,
      currentTurn,
      treasuryCashLocal: Number.MAX_SAFE_INTEGER,
      annualPrimarySpendingLocal: 0,
      totalNationalDebtLocal: Math.max(totalNationalDebtLocal, bond.totalIssued),
      ratioGdpLocal,
    });
    const quote = sampleQuote.quote;
    if (!quote) continue;
    const holderUnits = (bond.holders ?? []).reduce(
      (sum, holder) => sum + Math.max(0, holder.units),
      0
    );
    tranches.push({
      bondId: bond._id.toHexString(),
      issuerName: bond.issuerName ?? `${countryId} Sovereign`,
      couponRate: bond.couponRate,
      maturityTurn: bond.maturityTurn,
      remainingTurns: quote.remainingTurns,
      totalUnits: check.totalUnits,
      outstandingFaceLocal: check.totalUnits * BOND_UNIT_FACE_VALUE,
      publicFloatUnits: Math.max(0, bond.publicFloat),
      centralBankUnits: Math.max(0, bond.centralBankHoldings ?? 0),
      holderUnits,
      currencyCode: bond.currencyCode ?? currencyCode,
      callPremiumRate: quote.callPremiumRate,
      pricePerUnit: quote.pricePerUnit,
    });
  }

  const canExecute = viewer
    ? await canAuthorizeSovereignBuyback(db, countryId, viewer.characterId, viewer.isAdmin === true)
    : false;

  return {
    countryId,
    currencyCode,
    currentTurn,
    canExecute,
    ledgerKind,
    treasuryCashLocal: cashLocal,
    cashFloorLocal,
    maxSpendableCashLocal,
    annualPrimarySpendingLocal,
    totalNationalDebtLocal,
    ratioGdpLocal,
    turnRetirementCapFaceLocal,
    alreadyRetiredFaceThisTurn,
    remainingTurnCapFaceLocal,
    tranches,
  };
}

function roundMoney(value: number): number {
  return Math.round(value * 100) / 100;
}

async function runSovereignBuybackInSession(
  db: Db,
  input: SovereignBuybackExecutionInput
): Promise<{ result: SovereignBuybackExecutionResult; newsLine?: string }> {
  if (!ObjectId.isValid(input.bondId)) {
    return { result: { ok: false, status: 400, error: "Invalid bond ID." } };
  }

  const budgetId = getNationalBudgetId(input.countryId);
  const [state, config, budget, bond, fxRatesRecord, forexEnabled] = await Promise.all([
    gameStateCollection(db).findOne(
      { _id: "current" },
      {
        projection: {
          currentTurn: 1,
          preset: 1,
          resetWorldId: 1,
          metricsSystemVersion: 1,
          cabinetSystemVersion: 1,
          resetVersionSeeds: 1,
        },
      }
    ),
    gameConfigCollection(db).findOne(
      { _id: "default" },
      { projection: { treasuryCashLedgerEnabled: 1 } }
    ),
    federalBudgetCollection(db).findOne({ _id: budgetId }),
    bondsCollection(db).findOne({ _id: new ObjectId(input.bondId) }),
    loadFxRatesRecord(db),
    isForexEnabled(),
  ]);

  if (!budget) {
    return { result: { ok: false, status: 404, error: "National budget not found." } };
  }
  if (!bond || bond.issuerType !== "sovereign" || bond.countryId !== input.countryId) {
    return { result: { ok: false, status: 404, error: "Sovereign bond tranche not found." } };
  }

  if (
    budget.imfSovereignBailoutActive === true ||
    budget.sovereignCrisisState === "crisisPending" ||
    budget.sovereignCrisisState === "crisisResolving"
  ) {
    return {
      result: {
        ok: false,
        status: 409,
        error: "Sovereign debt buybacks are suspended during an active debt crisis or IMF bailout.",
      },
    };
  }

  const currentTurn = state?.currentTurn ?? 0;
  if (bond.maturityTurn <= currentTurn) {
    return {
      result: {
        ok: false,
        status: 409,
        error: "Bonds that have reached maturity must settle through scheduled redemption.",
      },
    };
  }
  const treasuryCashLedgerEnabled = config?.treasuryCashLedgerEnabled === true;
  const cashTarget = treasuryCashLedgerEnabled
    ? await resolveCanonicalTreasuryCashTarget(db, state, input.countryId, budgetId)
    : null;
  const { ledgerKind, cashLocal } = resolveSpendableCash(
    budget,
    treasuryCashLedgerEnabled,
    cashTarget
  );
  const currencyCode: CurrencyCode =
    resolveCountryCurrencyCode(budget) ?? COUNTRY_CURRENCY_MAP[input.countryId] ?? "USD";
  const bondCurrency: CurrencyCode = bond.currencyCode ?? currencyCode;
  if (bondCurrency !== currencyCode) {
    return {
      result: {
        ok: false,
        status: 400,
        error: "Sovereign bond currency differs from national treasury currency.",
      },
    };
  }

  const annualPrimarySpendingLocal = resolveAnnualPrimarySpending(budget);
  const totalNationalDebtLocal = Math.max(0, budget.debt?.principal ?? 0);
  const ratioGdpLocal = resolveRatioGdp(budget);
  const alreadyRetiredFaceThisTurn =
    budget.sovereignBuybackTurn === currentTurn
      ? Math.max(0, budget.sovereignBuybackFaceThisTurn ?? 0)
      : 0;

  const quoteOutcome = calculateSovereignBuybackQuote({
    bond,
    unitsToRetire: input.units,
    currentTurn,
    treasuryCashLocal: cashLocal,
    annualPrimarySpendingLocal,
    totalNationalDebtLocal,
    ratioGdpLocal,
    alreadyRetiredFaceThisTurn,
  });
  if (!quoteOutcome.ok) {
    return { result: { ok: false, status: 400, error: quoteOutcome.reason } };
  }
  const quote: SovereignBuybackQuote = quoteOutcome.quote;

  const fxByCurrency = new Map<CurrencyCode, number>(
    Object.entries(fxRatesRecord).map(([code, rate]) => [code as CurrencyCode, rate])
  );
  const bondFxRate = fxByCurrency.get(bondCurrency) ?? 1;
  if (!Number.isFinite(bondFxRate) || bondFxRate <= 0) {
    return { result: { ok: false, status: 503, error: "Exchange rate unavailable." } };
  }

  // Build proportional allocation buckets matching the bond's live ownership.
  const holders = bond.holders ?? [];
  const buckets: Array<{ id: string; units: number }> = [];
  if (bond.publicFloat > 0) {
    buckets.push({ id: "publicFloat", units: bond.publicFloat });
  }
  if ((bond.centralBankHoldings ?? 0) > 0) {
    buckets.push({ id: "centralBank", units: bond.centralBankHoldings ?? 0 });
  }
  holders.forEach((holder, index) => {
    if (holder.units > 0) {
      buckets.push({ id: `holder:${index}`, units: holder.units });
    }
  });

  const allocations = allocateProportionalBuybackUnits(buckets, quote.unitsToRetire);
  const allocById = new Map(allocations.map((entry) => [entry.id, entry]));

  // Refuse buybacks against holder lots reserved for open bank trades or sale intents.
  const nextHolders: BondHolder[] = [];
  let hasReservedHolder = false;
  for (let index = 0; index < holders.length; index += 1) {
    const holder = holders[index]!;
    const alloc = allocById.get(`holder:${index}`);
    const retiredUnits = alloc?.retiredUnits ?? 0;
    const holderAny = holder as BondHolder & {
      bankTreasuryTradeId?: unknown;
      saleIntentId?: unknown;
    };
    if (holderAny.bankTreasuryTradeId != null || holderAny.saleIntentId != null) {
      hasReservedHolder = true;
      if (retiredUnits > 0) {
        return {
          result: {
            ok: false,
            status: 409,
            error: "One or more allocated bondholder lots are reserved in an active trade.",
          },
        };
      }
    }
    const remainingUnits = Math.max(0, holder.units - retiredUnits);
    if (remainingUnits > 0) {
      nextHolders.push({ ...holder, units: remainingUnits });
    }
  }

  const floatAlloc = allocById.get("publicFloat");
  const cbAlloc = allocById.get("centralBank");
  const nextPublicFloat = Math.max(0, bond.publicFloat - (floatAlloc?.retiredUnits ?? 0));
  const nextCentralBankHoldings = Math.max(
    0,
    (bond.centralBankHoldings ?? 0) - (cbAlloc?.retiredUnits ?? 0)
  );
  const remainingUnits = totalSovereignBondUnits({
    publicFloat: nextPublicFloat,
    centralBankHoldings: nextCentralBankHoldings,
    holders: nextHolders,
  });
  const nextTotalIssued = Math.max(0, remainingUnits * BOND_UNIT_FACE_VALUE);

  // 1) Debit canonical Treasury cash atomically with cash-floor protection.
  const minCashRequired = quote.totalCashCostLocal + quote.cashFloorLocal;
  const now = new Date();
  if (ledgerKind === "resetNationalTreasuries" && cashTarget?.isResetTreasury) {
    const debited = await resetNationalTreasuriesCollection<ResetNationalTreasurySnapshot>(
      db
    ).updateOne(
      { ...cashTarget.filter, cash: { $gte: minCashRequired } },
      {
        $inc: {
          cash: -quote.totalCashCostLocal,
          debt: -quote.retiredFaceLocal,
        },
      }
    );
    if (debited.matchedCount !== 1) {
      throw new SovereignBuybackConflictError(
        "Treasury cash changed or cannot maintain the mandatory reserve floor."
      );
    }
  } else if (ledgerKind === "federalBudget.treasuryCashLocal") {
    const debited = await federalBudgetCollection(db).updateOne(
      { _id: budgetId, treasuryCashLocal: { $gte: minCashRequired } },
      { $inc: { treasuryCashLocal: -quote.totalCashCostLocal } }
    );
    if (debited.matchedCount !== 1) {
      throw new SovereignBuybackConflictError(
        "Treasury cash changed or cannot maintain the mandatory reserve floor."
      );
    }
  } else {
    const debited = await federalBudgetCollection(db).updateOne(
      { _id: budgetId, treasuryBalance: { $gte: minCashRequired } },
      { $set: { updatedAt: now } }
    );
    if (debited.matchedCount !== 1) {
      throw new SovereignBuybackConflictError(
        "Insufficient Treasury balance above the mandatory 4-turn reserve floor."
      );
    }
  }

  // 2) Claim the bond tranche BEFORE paying out any holder, central bank, or pool.
  const bondClaimFilter: Record<string, unknown> = {
    _id: bond._id,
    matured: false,
    defaulted: false,
    totalIssued: bond.totalIssued,
    publicFloat: bond.publicFloat,
    ...(hasReservedHolder
      ? {}
      : {
          "holders.bankTreasuryTradeId": { $exists: false },
          "holders.saleIntentId": { $exists: false },
        }),
  };
  const bondWrite = await bondsCollection(db).updateOne(bondClaimFilter, {
    $set: {
      publicFloat: nextPublicFloat,
      centralBankHoldings: nextCentralBankHoldings,
      holders: nextHolders,
      totalIssued: nextTotalIssued,
      ...(remainingUnits === 0
        ? { matured: true, redeemedAtTurn: currentTurn, marketPrice: 1.0 }
        : {}),
      updatedAt: now,
    },
  });
  if (bondWrite.matchedCount !== 1) {
    throw new SovereignBuybackConflictError(
      "Bond ownership changed concurrently. Refresh and retry."
    );
  }

  // 3) Preload corporate/bank and fund holders for currency-accurate payouts.
  const corpIds: ObjectId[] = [];
  const fundIds: ObjectId[] = [];
  for (const holder of holders) {
    if (holder.corporationId) corpIds.push(holder.corporationId);
    if (holder.bankId) corpIds.push(holder.bankId);
    if (holder.fundId) fundIds.push(holder.fundId);
  }
  const [corpRows, fundRows] = await Promise.all([
    corpIds.length > 0
      ? corporationsCollection<Corporation>(db)
          .find(
            { _id: { $in: corpIds } },
            {
              projection: {
                _id: 1,
                name: 1,
                countryId: 1,
                liquidCurrencyCode: 1,
                bankCharter: 1,
              },
            }
          )
          .toArray()
      : Promise.resolve([]),
    fundIds.length > 0
      ? indexFundsCollection(db)
          .find({ _id: { $in: fundIds } }, { projection: { _id: 1, name: 1, currencyCode: 1 } })
          .toArray()
      : Promise.resolve([]),
  ]);
  const corpMap = new Map(corpRows.map((corp) => [corp._id.toHexString(), corp]));
  const fundMap = new Map(
    fundRows.map((fund) => [
      fund._id.toHexString(),
      fund as { _id: ObjectId; name?: string; currencyCode?: CurrencyCode },
    ])
  );

  let poolCreditLocal = 0;
  let holderPayoutsCount = 0;
  const txRows: TxInput[] = [];
  const paidBanksToMark = new Map<
    string,
    { bankId: ObjectId; charter: NonNullable<Corporation["bankCharter"]> }
  >();

  if (floatAlloc && floatAlloc.retiredUnits > 0) {
    poolCreditLocal += roundMoney(floatAlloc.retiredUnits * quote.pricePerUnit);
    holderPayoutsCount += 1;
  }

  if (cbAlloc && cbAlloc.retiredUnits > 0) {
    const cbPayoutLocal = roundMoney(cbAlloc.retiredUnits * quote.pricePerUnit);
    const bankId = sovereignMaturityCentralBankId(input.countryId);
    const credited = await centralBanksCollection(db).updateOne(
      { _id: bankId },
      { $inc: { reserveBalance: cbPayoutLocal }, $set: { updatedAt: now } }
    );
    if (credited.matchedCount === 1) {
      holderPayoutsCount += 1;
    } else {
      poolCreditLocal += cbPayoutLocal;
    }
  }

  for (let index = 0; index < holders.length; index += 1) {
    const holder = holders[index]!;
    const alloc = allocById.get(`holder:${index}`);
    const retiredUnits = alloc?.retiredUnits ?? 0;
    if (retiredUnits <= 0) continue;

    const payoutLocal = roundMoney(retiredUnits * quote.pricePerUnit);
    const payoutAnchor = corpCapitalToAnchor(payoutLocal, bondCurrency, bondFxRate);

    if (holder.characterId) {
      const inc = buildPersonalBalanceInc(payoutLocal, bondCurrency, forexEnabled);
      const credited = await charactersCollection(db).updateOne(
        { _id: holder.characterId },
        { $inc: inc, $set: { updatedAt: now } }
      );
      if (credited.matchedCount === 1) {
        holderPayoutsCount += 1;
        txRows.push({
          type: "bond_buyback",
          turn: currentTurn,
          createdAt: now,
          subjectType: "character",
          subjectId: holder.characterId,
          subjectName: "Bondholder",
          amount: payoutLocal,
          currencyCode: bondCurrency,
          anchorAmount: payoutAnchor,
          counterpartyType: "government",
          counterpartyName: `${input.countryId} Treasury`,
          meta: {
            bondId: bond._id.toHexString(),
            units: retiredUnits,
            pricePerUnit: quote.pricePerUnit,
            sovereignBuyback: true,
          },
        });
      } else {
        poolCreditLocal += payoutLocal;
      }
    } else if (holder.imperialCharacterId) {
      const inc = buildPersonalBalanceInc(payoutLocal, bondCurrency, forexEnabled);
      const credited = await imperialCharactersCollection(db).updateOne(
        { _id: holder.imperialCharacterId },
        { $inc: inc, $set: { updatedAt: now } }
      );
      if (credited.matchedCount === 1) {
        holderPayoutsCount += 1;
      } else {
        poolCreditLocal += payoutLocal;
      }
    } else if (holder.bankId) {
      const bankCorp = corpMap.get(holder.bankId.toHexString());
      const activeCharter =
        bankCorp?.bankCharter?.status === "active" &&
        (holder.charteredTurn === undefined ||
          bankCorp.bankCharter.charteredTurn === holder.charteredTurn);
      if (bankCorp && activeCharter) {
        const charterCurrency = (bankCorp.bankCharter?.currency ??
          resolveCorpLiquidCurrencyCode(bankCorp) ??
          bondCurrency) as CurrencyCode;
        const charterFxRate = fxByCurrency.get(charterCurrency) ?? 1;
        const localCredit = roundMoney(
          anchorToCorpCapital(payoutAnchor, charterCurrency, charterFxRate)
        );
        const credited = await corporationsCollection(db).updateOne(
          { _id: holder.bankId },
          { $inc: { "bankCharter.cashReserves": localCredit }, $set: { updatedAt: now } }
        );
        if (credited.matchedCount === 1) {
          holderPayoutsCount += 1;
          if (bankCorp.bankCharter) {
            paidBanksToMark.set(holder.bankId.toHexString(), {
              bankId: holder.bankId,
              charter: {
                ...bankCorp.bankCharter,
                cashReserves: (bankCorp.bankCharter.cashReserves ?? 0) + localCredit,
              },
            });
          }
          txRows.push({
            type: "bond_buyback",
            turn: currentTurn,
            createdAt: now,
            subjectType: "corporation",
            subjectId: holder.bankId,
            subjectName: bankCorp.name,
            amount: localCredit,
            currencyCode: charterCurrency,
            anchorAmount: payoutAnchor,
            counterpartyType: "government",
            counterpartyName: `${input.countryId} Treasury`,
            meta: {
              bondId: bond._id.toHexString(),
              units: retiredUnits,
              pricePerUnit: quote.pricePerUnit,
              bankTreasury: true,
              sovereignBuyback: true,
            },
          });
        } else {
          poolCreditLocal += payoutLocal;
        }
      } else {
        poolCreditLocal += payoutLocal;
      }
    } else if (holder.corporationId) {
      const holderCorp = corpMap.get(holder.corporationId.toHexString());
      if (holderCorp) {
        const bankProp =
          holder.bankPropBook === true && holderCorp.bankCharter?.status === "active";
        const targetCurrency = (
          bankProp
            ? (holderCorp.bankCharter?.currency ??
              resolveCorpLiquidCurrencyCode(holderCorp) ??
              "USD")
            : (resolveCorpLiquidCurrencyCode(holderCorp) ?? "USD")
        ) as CurrencyCode;
        const targetFxRate = bankProp
          ? (fxByCurrency.get(targetCurrency) ?? 1)
          : fxRateForCorpFromMap(holderCorp, fxByCurrency);
        const localCredit = roundMoney(
          anchorToCorpCapital(payoutAnchor, targetCurrency, targetFxRate)
        );
        const creditPath = bankProp ? "bankCharter.cashReserves" : "liquidCapital";
        const credited = await corporationsCollection(db).updateOne(
          { _id: holder.corporationId },
          { $inc: { [creditPath]: localCredit }, $set: { updatedAt: now } }
        );
        if (credited.matchedCount === 1) {
          holderPayoutsCount += 1;
          txRows.push({
            type: "bond_buyback",
            turn: currentTurn,
            createdAt: now,
            subjectType: "corporation",
            subjectId: holder.corporationId,
            subjectName: holderCorp.name,
            amount: localCredit,
            currencyCode: targetCurrency,
            anchorAmount: payoutAnchor,
            counterpartyType: "government",
            counterpartyName: `${input.countryId} Treasury`,
            meta: {
              bondId: bond._id.toHexString(),
              units: retiredUnits,
              pricePerUnit: quote.pricePerUnit,
              ...(bankProp ? { bankPropBook: true } : {}),
              sovereignBuyback: true,
            },
          });
        } else {
          poolCreditLocal += payoutLocal;
        }
      } else {
        poolCreditLocal += payoutLocal;
      }
    } else if (holder.fundId) {
      const fundDoc = fundMap.get(holder.fundId.toHexString());
      const fundCurrency: CurrencyCode = fundDoc?.currencyCode ?? bondCurrency;
      const credited = await indexFundsCollection(db).updateOne(
        { _id: holder.fundId },
        { $inc: { cashAnchor: payoutAnchor }, $set: { updatedAt: now } }
      );
      if (credited.matchedCount === 1) {
        holderPayoutsCount += 1;
        txRows.push({
          type: "bond_buyback",
          turn: currentTurn,
          createdAt: now,
          subjectType: "fund",
          subjectId: holder.fundId,
          subjectName: fundDoc?.name ?? "Index Fund",
          amount: payoutAnchor,
          anchorAmount: payoutAnchor,
          currencyCode: fundCurrency,
          counterpartyType: "government",
          counterpartyName: `${input.countryId} Treasury`,
          meta: {
            bondId: bond._id.toHexString(),
            units: retiredUnits,
            pricePerUnit: quote.pricePerUnit,
            sovereignBuyback: true,
          },
        });
      } else {
        poolCreditLocal += payoutLocal;
      }
    } else if (holder.nppId) {
      const credited = await nppsCollection(db).updateOne(
        { _id: holder.nppId },
        { $inc: { nppInvestmentCashAnchor: payoutAnchor }, $set: { updatedAt: now } }
      );
      if (credited.matchedCount === 1) {
        holderPayoutsCount += 1;
      } else {
        poolCreditLocal += payoutLocal;
      }
    } else {
      poolCreditLocal += payoutLocal;
    }
  }

  poolCreditLocal = roundMoney(poolCreditLocal);
  if (poolCreditLocal > 0) {
    const poolCurrency = bondPoolCurrency(bond);
    await bondMarketPoolsCollection(db).updateOne(
      { _id: poolCurrency },
      { $inc: { cashLocal: poolCreditLocal }, $set: { updatedAt: now } },
      { upsert: true }
    );
  }

  // Re-mark bank sovereign treasury holdings immediately so retired bond value
  // and paid cash reserves are not double-counted in bank equity.
  for (const paidBank of paidBanksToMark.values()) {
    await markBankTreasury(db, paidBank.bankId, paidBank.charter, currentTurn);
  }

  // 4) Update national budget debt stock, debt service, and per-turn retirement cap.
  const debtUpdate = applySovereignDebtAdjustment(
    budget,
    -quote.retiredFaceLocal,
    -quote.annualInterestSavingsLocal,
    currentTurn,
    treasuryCashLedgerEnabled
  );
  await federalBudgetCollection(db).updateOne(
    { _id: budgetId },
    {
      ...(ledgerKind === "treasuryBalance"
        ? { $inc: { treasuryBalance: -quote.totalCashCostLocal } }
        : {}),
      $set: {
        debt: debtUpdate.debt,
        spending: debtUpdate.spending,
        surplus: debtUpdate.surplus,
        debtToGdpRatio: debtUpdate.debtToGdpRatio,
        creditRating: debtUpdate.creditRating,
        sovereignBuybackTurn: currentTurn,
        sovereignBuybackFaceThisTurn: alreadyRetiredFaceThisTurn + quote.retiredFaceLocal,
        updatedAt: now,
      },
    }
  );

  // 5) Emit conserved financial transaction receipts.
  const govAnchorAmount = -corpCapitalToAnchor(quote.totalCashCostLocal, bondCurrency, bondFxRate);
  await emitTx(db, {
    type: "bond_buyback",
    turn: currentTurn,
    createdAt: now,
    subjectType: "government",
    countryId: input.countryId,
    subjectName: `${input.countryId} Treasury`,
    amount: -quote.totalCashCostLocal,
    currencyCode: bondCurrency,
    anchorAmount: govAnchorAmount,
    counterpartyType: "system",
    counterpartyName: "Sovereign bondholders",
    meta: {
      bondId: bond._id.toHexString(),
      units: quote.unitsToRetire,
      retiredFaceLocal: quote.retiredFaceLocal,
      pricePerUnit: quote.pricePerUnit,
      callPremiumPerUnit: quote.callPremiumPerUnit,
      accruedCouponPerUnit: quote.accruedCouponPerUnit,
      annualInterestSavingsLocal: quote.annualInterestSavingsLocal,
      fullRetirement: remainingUnits === 0,
      ledgerKind,
      actorName: input.actorName,
      sovereignBuyback: true,
    },
  });
  for (const row of txRows) {
    await emitTx(db, row);
  }

  const sym = getCurrencyPrefix(input.countryId, bondCurrency);
  const newsLine =
    `Sovereign Debt Buyback in ${input.countryId}: Treasury retired ` +
    `${formatFundsCompact(quote.retiredFaceLocal, sym)} of ${bond.couponRate.toFixed(2)}% sovereign paper ` +
    `for ${formatFundsCompact(quote.totalCashCostLocal, sym)}, saving ` +
    `${formatFundsCompact(quote.annualInterestSavingsLocal, sym)}/yr in debt service ` +
    `(debt-to-GDP ${(debtUpdate.debtToGdpRatio * 100).toFixed(1)}%).`;

  return {
    result: {
      ok: true,
      receipt: {
        countryId: input.countryId,
        bondId: bond._id.toHexString(),
        currencyCode: bondCurrency,
        unitsRetired: quote.unitsToRetire,
        retiredFaceLocal: quote.retiredFaceLocal,
        pricePerUnit: quote.pricePerUnit,
        totalCashCostLocal: quote.totalCashCostLocal,
        annualInterestSavingsLocal: quote.annualInterestSavingsLocal,
        remainingInterestSavingsLocal: quote.remainingInterestSavingsLocal,
        fullRetirement: remainingUnits === 0,
        postBuybackCashLocal: quote.postBuybackCashLocal,
        postBuybackDebtLocal: debtUpdate.debt.principal,
        postBuybackDebtToGdp: debtUpdate.debtToGdpRatio,
        ledgerKind,
        holderPayoutsCount,
      },
    },
    newsLine,
  };
}

export async function executeSovereignBondBuyback(
  db: Db,
  input: SovereignBuybackExecutionInput
): Promise<SovereignBuybackExecutionResult> {
  let outcome: { result: SovereignBuybackExecutionResult; newsLine?: string };
  try {
    outcome = boundSession(db)
      ? await runSovereignBuybackInSession(db, input)
      : await withSessionDb(db, (txDb) => runSovereignBuybackInSession(txDb, input));
  } catch (error) {
    if (error instanceof SovereignBuybackConflictError && !boundSession(db)) {
      return { ok: false, status: 409, error: error.message };
    }
    throw error;
  }

  if (outcome.result.ok && outcome.newsLine) {
    try {
      await createSystemNewsPost(outcome.newsLine, "sovereign");
    } catch {
      // News wire publication is best-effort after atomic settlement succeeds.
    }
  }
  return outcome.result;
}
