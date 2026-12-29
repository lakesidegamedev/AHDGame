import { loadWorldEraUnitScale } from "@/lib/currency/gdpAnchorRate";
import { defaultReserveRequirement } from "./rules/reserves";
/** Types and small helpers shared by bank treasury trading and its receipt state machine. */
import type { Corporation } from "@/lib/db/types/corporation";
import { type CurrencyCode, getCountryIdForCurrency } from "@/lib/constants/currencies";
import {
  computeBankTreasuryCashFloor,
  bankTreasuryHolderUnits,
  computeBankTreasuryDueInterest,
  computeBankTreasuryFundingRatePercent,
} from "@/lib/banking/rules/bankTreasury";
import { roundSavingsAmount } from "@/lib/currency/rules/savingsInterest";
import type { BondHolder } from "@/lib/db/types/bond";
import type {
  BankTreasuryHolderSnapshot,
  BankTreasuryTradeReceipt,
  BankCharter,
  InterbankLoan,
} from "@/lib/db/types/bank";
import { ObjectId, type Db } from "mongodb";
import type { BondPoolQuoteSnapshot } from "@/lib/bonds/marketPool";
import { getBankId } from "@/lib/centralBank/helpers";
import { getReserveRequirement } from "@/lib/banking/reserves";
import { interestBearingCbMarginDebt } from "@/lib/banking/rules/facilityInterest";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { interbankLoansCollection } from "@/lib/db/repositories/interbankLoans";

export const BANK_TREASURY_TRADES_COLLECTION = "bankTreasuryTrades";

export type BankState = Pick<Corporation, "_id" | "name" | "bankCharter" | "bankTreasuryEscrows">;

export interface BankTreasuryPosition {
  bondId: string;
  issuer: string;
  countryId: string;
  currency: CurrencyCode;
  units: number;
  maturityTurn: number;
  remainingTurns: number;
  couponRate: number;
  bidPerUnitLocal: number;
  askPerUnitLocal: number;
  annualizedContractYieldPercent?: number;
  executablePoolDepthUnits: number;
  publicFloatUnits?: number;
  markedValueLocal: number;
  eligibleToBuy: boolean;
}

export interface BankTreasuryOverview {
  currency: CurrencyCode;
  cashReserves: number;
  cashFloor: ReturnType<typeof computeBankTreasuryCashFloor>;
  spendableCash: number;
  markValueLocal: number;
  autoSweep: boolean;
  fundingRatePercent: number;
  positions: BankTreasuryPosition[];
  /** Present only for explicitly enabled investment-bank primary subscriptions. */
  primaryOffers?: Array<BankTreasuryPosition & { unsoldUnits: number }>;
}

export type BankTreasuryTradeResult =
  | {
      status: "completed";
      tradeId: string;
      side: "buy" | "sell";
      units: number;
      amountLocal: number;
    }
  | {
      status: "pending";
      tradeId: string;
      side: "buy" | "sell";
      units: number;
      amountLocal: number;
      error?: string;
    }
  | {
      status: "rejected";
      tradeId: string;
      side: "buy" | "sell";
      units: number;
      amountLocal: number;
      error: string;
    };

export function roundLocal(amount: number, currency: CurrencyCode): number {
  return roundSavingsAmount(amount, currency);
}

export function holderLotInputs(holders: readonly BondHolder[]) {
  return holders.map((holder) => ({
    bankId: holder.bankId?.toHexString(),
    charteredTurn: holder.charteredTurn,
    lotId: holder.bankTreasuryLotId,
    tradeId: holder.bankTreasuryTradeId,
    units: holder.units,
    avgCostPerUnit: holder.avgCostPerUnit,
  }));
}

export const HOLDER_OBJECT_ID_FIELDS = [
  "characterId",
  "imperialCharacterId",
  "corporationId",
  "fundId",
  "nppId",
  "bankId",
] as const;

export function freezeHolderSnapshot(holders: readonly BondHolder[]): BankTreasuryHolderSnapshot[] {
  return holders.map((holder) => {
    const frozen = { ...holder } as Record<string, unknown>;
    for (const field of HOLDER_OBJECT_ID_FIELDS) {
      const id = holder[field];
      if (id instanceof ObjectId) frozen[field] = id.toHexString();
    }
    return frozen as BankTreasuryHolderSnapshot;
  });
}

function thawObjectId(value: string | undefined): ObjectId | undefined {
  if (typeof value !== "string" || value.length !== 24 || !ObjectId.isValid(value)) {
    return undefined;
  }
  const parsed = new ObjectId(value);
  return parsed.toHexString() === value.toLowerCase() ? parsed : undefined;
}

export function thawHolderSnapshot(
  snapshot: BankTreasuryTradeReceipt["holderSnapshot"],
  fallback: readonly BondHolder[]
): BondHolder[] {
  if (!snapshot) return [...fallback];
  return snapshot.map((holder) => {
    const thawed: BondHolder = {
      units: holder.units,
      ...(holder.bankPropBook !== undefined ? { bankPropBook: holder.bankPropBook } : {}),
      ...(holder.charteredTurn !== undefined ? { charteredTurn: holder.charteredTurn } : {}),
      ...(holder.bankTreasuryTradeId !== undefined
        ? { bankTreasuryTradeId: holder.bankTreasuryTradeId }
        : {}),
      ...(holder.bankTreasuryLotId !== undefined
        ? { bankTreasuryLotId: holder.bankTreasuryLotId }
        : {}),
      ...(holder.avgCostPerUnit !== undefined ? { avgCostPerUnit: holder.avgCostPerUnit } : {}),
    };
    for (const field of HOLDER_OBJECT_ID_FIELDS) {
      const id = thawObjectId(holder[field]);
      if (id) thawed[field] = id;
    }
    return thawed;
  });
}

export function activeHolderUnits(
  holders: readonly BondHolder[],
  bankId: ObjectId,
  charteredTurn: number
): number {
  return bankTreasuryHolderUnits(holderLotInputs(holders), bankId.toHexString(), charteredTurn);
}

export function poolSnapshot(pool: BondPoolQuoteSnapshot | undefined): BondPoolQuoteSnapshot {
  return pool ?? { cashLocal: 0, targetCashLocal: 0 };
}

type CashFloorBank = Pick<
  import("@/lib/db/types").CentralBank,
  "_id" | "primeRate" | "inflationHistory" | "bankReserveRequirement"
>;
type CashFloorLoan = Pick<InterbankLoan, "outstanding" | "ratePercent">;
const cashFloorLoanKey = (bankId: ObjectId, currency: CurrencyCode) => `${bankId}:${currency}`;

export interface CashFloorContext {
  centralBanks: ReadonlyMap<string, CashFloorBank>;
  reserveRequirements: ReadonlyMap<string, number>;
  defaultReserveRatio: number;
  interbankLoans: ReadonlyMap<string, CashFloorLoan[]>;
}

export async function loadCashFloorContext(
  db: Db,
  banks: ReadonlyArray<Pick<BankState, "_id" | "bankCharter">>
): Promise<CashFloorContext> {
  const centralBankIds = [
    ...new Set(
      banks.flatMap(({ bankCharter }) =>
        bankCharter ? [getBankId(getCountryIdForCurrency(bankCharter.currency))] : []
      )
    ),
  ];
  const [centralBanks, loans] = await Promise.all([
    centralBanksCollection(db)
      .find(
        { _id: { $in: centralBankIds } },
        {
          projection: { primeRate: 1, inflationHistory: 1, bankReserveRequirement: 1 },
        }
      )
      .toArray(),
    interbankLoansCollection(db)
      .find({ borrowerCorporationId: { $in: banks.map(({ _id }) => _id) }, status: "current" })
      .project<
        Pick<InterbankLoan, "borrowerCorporationId" | "currency" | "outstanding" | "ratePercent">
      >({
        borrowerCorporationId: 1,
        currency: 1,
        outstanding: 1,
        ratePercent: 1,
      })
      .toArray(),
  ]);
  const reserveRequirements = new Map<string, number>();
  for (const bank of centralBanks) {
    const ratio = bank.bankReserveRequirement;
    if (typeof ratio === "number" && Number.isFinite(ratio))
      reserveRequirements.set(String(bank._id), ratio);
  }
  const interbankLoans = new Map<string, CashFloorLoan[]>();
  for (const loan of loans) {
    const key = cashFloorLoanKey(loan.borrowerCorporationId, loan.currency);
    const group = interbankLoans.get(key) ?? [];
    group.push(loan);
    interbankLoans.set(key, group);
  }
  return {
    centralBanks: new Map(centralBanks.map((bank) => [String(bank._id), bank])),
    reserveRequirements,
    defaultReserveRatio:
      reserveRequirements.size < centralBankIds.length
        ? defaultReserveRequirement(await loadWorldEraUnitScale(db))
        : 0,
    interbankLoans,
  };
}

export async function bankCashFloor(
  db: Db,
  charter: BankCharter,
  playerDepositsAreLiabilities: boolean,
  bankId: ObjectId,
  context?: CashFloorContext
): Promise<ReturnType<typeof computeBankTreasuryCashFloor> & { fundingRatePercent: number }> {
  const countryId = getCountryIdForCurrency(charter.currency);
  const centralBankId = getBankId(countryId);
  const [reserveRatio, centralBank, interbankLoans] = context
    ? ([
        context.reserveRequirements.get(centralBankId) ?? context.defaultReserveRatio,
        context.centralBanks.get(centralBankId),
        context.interbankLoans.get(cashFloorLoanKey(bankId, charter.currency)) ?? [],
      ] as const)
    : await Promise.all([
        getReserveRequirement(db, charter.currency),
        centralBanksCollection(db).findOne(
          { _id: centralBankId },
          { projection: { primeRate: 1, inflationHistory: 1 } }
        ),
        interbankLoansCollection(db)
          .find({
            borrowerCorporationId: bankId,
            currency: charter.currency,
            status: "current",
          })
          .project<Pick<InterbankLoan, "outstanding" | "ratePercent">>({
            outstanding: 1,
            ratePercent: 1,
          })
          .toArray(),
      ]);
  const prime =
    typeof centralBank?.primeRate === "number" && Number.isFinite(centralBank.primeRate)
      ? centralBank.primeRate
      : 0;
  const inflation = centralBank?.inflationHistory?.at(-1)?.rate ?? 0;
  const cashBacked =
    Math.max(0, charter.npcDeposits ?? 0) +
    (playerDepositsAreLiabilities ? Math.max(0, charter.playerDeposits ?? 0) : 0);
  // Origination fees are real cash only after a new loan's receipt settles.
  // They are not forecast against this floor, and past fees are not recurring.
  const dueInterestInput = {
    currency: charter.currency,
    primeRate: prime,
    inflationRate: inflation,
    depositOffset: charter.depositOffset,
    npcDeposits: charter.npcDeposits ?? 0,
    totalDeposits:
      charter.totalDeposits ?? (charter.npcDeposits ?? 0) + (charter.playerDeposits ?? 0),
    playerDeposits: charter.playerDeposits ?? 0,
    playerDepositsAreLiabilities,
    discountWindowDebt: charter.discountWindowDebt ?? 0,
    // Interest floor counts only the interest-bearing margin line.
    cbMarginDebt: interestBearingCbMarginDebt(charter),
    interbankLoans: interbankLoans.map((loan) => ({
      outstanding: loan.outstanding ?? 0,
      ratePercent: loan.ratePercent,
    })),
  };
  return {
    ...computeBankTreasuryCashFloor({
      cashBackedDeposits: cashBacked,
      npcDeposits: charter.npcDeposits ?? 0,
      reserveRatio,
      nextTurnDueInterest: computeBankTreasuryDueInterest(dueInterestInput),
      liquidityAdvanceDebt: Math.min(
        Math.max(0, charter.cbLiquidityAdvanceDebt ?? 0),
        Math.max(0, charter.cbMarginDebt ?? 0)
      ),
    }),
    fundingRatePercent: computeBankTreasuryFundingRatePercent(dueInterestInput),
  };
}
