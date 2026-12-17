/**
 * Commit funded sovereign placements and their accounting witnesses through
 * the existing settlement journal. Partial settlements stay visible to its
 * recovery worker; callers never reconstruct a second cash move after a crash.
 */
import { createHash } from "node:crypto";
import { resolveLedgerTurn } from "@/lib/ledger/ledgerTurn";
import { ObjectId, type Db } from "mongodb";
import {
  COUNTRY_CURRENCY_MAP,
  FOREX_ACTIVE_COUNTRIES,
  eraRateForCurrency,
  type CurrencyCode,
} from "@/lib/constants/currencies";
import type { CountryId } from "@/lib/constants/countries";
import type { TransitionLeg, TransitionProjection } from "@/lib/banking/rules/boundary";
import { computeExpiresAtSync } from "@/lib/financialTxLog/expiresAt";
import { DEFAULT_TURN_LENGTH_MINUTES } from "@/lib/db/types/financialTxLog";
import { settleTransition } from "@/lib/banking/settlementJournal";
import { sovereignPrimaryTransition, type SovereignPrimaryFunding } from "./rules/sovereignPrimary";
import {
  FISCAL_SCALE_STAGE,
  fiscalScalePoolCashPerFace,
  fiscalScaleStageActive,
} from "@/lib/budget/rules/fiscalScale";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { exchangeRatesCollection } from "@/lib/db/repositories/exchangeRates";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";
import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";
import {
  loadResetTreasuryCashTargetsFromGameState,
  type ResetTreasuryCashTarget,
} from "@/lib/resetFinance/treasuryTarget";

export interface PrimaryAccountingContext {
  ledgerShadow: boolean;
  treasuryCashLedgerEnabled?: boolean;
  turnLengthMinutes: number;
  rates: Map<string, number>;
  /** World preset, for the authored era rate of a currency with no exchangeRates row. */
  preset?: string;
  /** The turn whose closing snapshot holds cash settled under this context (#3022). */
  ledgerTurn?: number | null;
  /** Active v2 Cabinet treasury targets keyed by country id when cash ledger is enabled. */
  resetTreasuryTargets?: ReadonlyMap<string, ResetTreasuryCashTarget>;
  /**
   * Real cash per unit of book face the bond pool pays a Treasury, by country.
   * Only filled under the fiscal scale debt service split; absent means 1.
   */
  poolCashPerFace?: ReadonlyMap<string, number>;
}

/** Cash per unit of book face the pool pays this country's Treasury. */
export function poolCashPerFace(
  accounting: Pick<PrimaryAccountingContext, "poolCashPerFace">,
  countryId: string | undefined
): number {
  return (countryId && accounting.poolCashPerFace?.get(countryId)) || 1;
}

/**
 * Each country's pool cash per unit of book face for this turn, read once from
 * the scale stored on its budget. Empty below stage 3, so the pool pays and is
 * repaid at book face exactly as before.
 */
export async function loadPoolCashPerFaceByCountry(
  db: Db,
  stage: unknown
): Promise<Map<string, number>> {
  const out = new Map<string, number>();
  if (!fiscalScaleStageActive(stage, FISCAL_SCALE_STAGE.DEBT_SERVICE_SPLIT)) return out;
  const budgets = await federalBudgetCollection<{
    _id: string;
    countryId?: string;
    fiscalScale?: { scale?: number };
  }>(db)
    .find({ "fiscalScale.scale": { $gt: 0 } }, { projection: { countryId: 1, fiscalScale: 1 } })
    .toArray();
  for (const budget of budgets) {
    const k = fiscalScalePoolCashPerFace(stage, budget.fiscalScale?.scale);
    if (k < 1) out.set(String(budget.countryId ?? budget._id), k);
  }
  return out;
}

/**
 * Rate for a sovereign primary placement. A live exchangeRates row wins. A
 * country outside the forex system issuing in its own currency (the
 * Warsaw-Pact currencies have no row by design) uses its authored era rate,
 * the same rule treasury accrual applies, instead of failing the bond turn.
 */
export function primaryFinancingRate(
  accounting: Pick<PrimaryAccountingContext, "rates" | "preset">,
  countryId: string,
  currency: string
): number | undefined {
  const observed = accounting.rates.get(currency);
  if (observed !== undefined) return observed;
  if (
    !FOREX_ACTIVE_COUNTRIES.includes(countryId as CountryId) &&
    COUNTRY_CURRENCY_MAP[countryId as CountryId] === currency
  ) {
    return eraRateForCurrency(currency as CurrencyCode, accounting.preset);
  }
  return undefined;
}

export async function loadPrimaryAccounting(db: Db): Promise<PrimaryAccountingContext> {
  const [config, rates, gameState, ledgerTurn] = await Promise.all([
    gameConfigCollection<{
      _id: string;
      ledgerShadow?: boolean;
      turnLengthMinutes?: number;
      treasuryCashLedgerEnabled?: boolean;
      fiscalScaleStage?: number;
    }>(db).findOne(
      { _id: "default" },
      {
        projection: {
          ledgerShadow: 1,
          turnLengthMinutes: 1,
          treasuryCashLedgerEnabled: 1,
          fiscalScaleStage: 1,
        },
      }
    ),
    exchangeRatesCollection<{ currencyCode: string; rate: number }>(db)
      .find({}, { projection: { currencyCode: 1, rate: 1 } })
      .toArray(),
    gameStateCollection<{
      _id: string;
      preset?: string;
      resetWorldId?: string;
      metricsSystemVersion?: string;
      cabinetSystemVersion?: string;
      resetVersionSeeds?: Record<string, Record<string, string>>;
    }>(db).findOne(
      { _id: "current" },
      {
        projection: {
          preset: 1,
          resetWorldId: 1,
          metricsSystemVersion: 1,
          cabinetSystemVersion: 1,
          resetVersionSeeds: 1,
        },
      }
    ),
    resolveLedgerTurn(db),
  ]);
  const [poolScale, resetTreasuryTargets] = await Promise.all([
    loadPoolCashPerFaceByCountry(db, config?.fiscalScaleStage),
    config?.treasuryCashLedgerEnabled === true
      ? loadResetTreasuryCashTargetsFromGameState(db, gameState)
      : Promise.resolve(new Map<string, ResetTreasuryCashTarget>()),
  ]);
  return {
    ...(poolScale.size > 0 ? { poolCashPerFace: poolScale } : {}),
    ...(resetTreasuryTargets.size > 0 ? { resetTreasuryTargets } : {}),
    ledgerShadow: config?.ledgerShadow === true,
    treasuryCashLedgerEnabled: config?.treasuryCashLedgerEnabled === true,
    turnLengthMinutes: config?.turnLengthMinutes ?? DEFAULT_TURN_LENGTH_MINUTES,
    rates: new Map(rates.map((r) => [r.currencyCode, r.rate])),
    preset: gameState?.preset ?? "",
    ledgerTurn,
  };
}

export function primaryDocumentId(key: string): ObjectId {
  return new ObjectId(createHash("sha256").update(key).digest("hex").slice(0, 24));
}

/** A recorded intent wins over any freshly recomputed quote. */
export async function primarySettlementExists(db: Db, key: string): Promise<boolean> {
  const record = await bankMoneyMovesCollection<{
    _id: string;
    status: string;
    projectionsCompletedAt?: Date;
  }>(db).findOne({ _id: key }, { projection: { status: 1, projectionsCompletedAt: 1 } });
  if (!record) return false;
  if (record.status !== "applied" || !record.projectionsCompletedAt) {
    throw new Error(`Sovereign placement ${key} awaits settlement recovery`);
  }
  return true;
}

/**
 * Which of `keys` already have a settlement record, in one read. Presence only:
 * a caller still runs `primarySettlementExists` on a present key for its
 * status check, so a record awaiting recovery throws exactly as before.
 */
export async function existingPrimarySettlementKeys(
  db: Db,
  keys: readonly string[]
): Promise<Set<string>> {
  if (keys.length === 0) return new Set();
  const rows = await bankMoneyMovesCollection<{ _id: string }>(db)
    .find({ _id: { $in: [...keys] } }, { projection: { _id: 1 } })
    .toArray();
  return new Set(rows.map((row) => String(row._id)));
}

export function buildSovereignPrimaryTransition(
  input: SovereignPrimaryFunding & { countryId: string; now: Date },
  projections: TransitionProjection[],
  accounting: PrimaryAccountingContext,
  /**
   * Proceeds paid straight on to a claim in the same receipt instead of into
   * Treasury cash (a refunding issue funding a bank claim escrow). The
   * issuer's cash credit shrinks by `routedLocal` and `legs` are appended.
   * The journal applies every debit before any credit, so a leg here may only
   * debit cash that already exists, never the proceeds themselves.
   */
  route?: { routedLocal: number; legs: TransitionLeg[]; kind: "bank" | "holders" }
) {
  const resetTarget = accounting.resetTreasuryTargets?.get(input.countryId);
  const transition = sovereignPrimaryTransition({
    ...input,
    treasuryCashLedgerEnabled: accounting.treasuryCashLedgerEnabled === true,
    ...(resetTarget ? { resetTarget } : {}),
  });
  if (route && route.routedLocal > 0) {
    const issuerCredit = transition.legs.findIndex(
      (leg) =>
        leg.kind === "credit" &&
        (leg.collection === "federalBudget" || leg.collection === "resetNationalTreasuries")
    );
    const credit = transition.legs[issuerCredit];
    if (!credit || route.routedLocal > credit.amount)
      throw new Error(`Sovereign placement ${input.key} cannot route more than it raised`);
    if (credit.amount === route.routedLocal) transition.legs.splice(issuerCredit, 1);
    else transition.legs[issuerCredit] = { ...credit, amount: credit.amount - route.routedLocal };
  }
  transition.legs.push(...(route?.legs ?? []));
  transition.projections.push(...projections);
  const observedRate = primaryFinancingRate(accounting, input.countryId, input.currency);
  if (
    input.poolCash + input.monetaryCash > 0 &&
    (observedRate === undefined || !Number.isFinite(observedRate) || observedRate <= 0)
  ) {
    throw new Error(`Missing valid primary-financing exchange rate for ${input.currency}`);
  }
  // Unfunded offers have no cash receipt or anchor witness to convert.
  const rate = observedRate ?? 1;
  if (input.poolCash + input.monetaryCash > 0) {
    transition.projections.push({
      collection: "financialTxLog",
      note: "Durable issuer cash receipt",
      insert: {
        _id: primaryDocumentId(`${input.key}:receipt`),
        type: "gov_bond_issuance",
        turn: input.turn,
        createdAt: input.now,
        expiresAt: computeExpiresAtSync(input.now, accounting.turnLengthMinutes),
        subjectType: "government",
        countryId: input.countryId,
        subjectName: `${input.countryId} Government`,
        amount: input.poolCash + input.monetaryCash,
        currencyCode: input.currency,
        anchorAmount: (input.poolCash + input.monetaryCash) / rate,
        meta: {
          settlementKey: input.key,
          ledgerOwnedBySettlement: true,
          poolCash: input.poolCash,
          monetaryCash: input.monetaryCash,
          face: input.face,
        },
        flagged: false,
      },
    });
  }
  if (accounting.ledgerShadow && input.poolCash + input.monetaryCash > 0) {
    const currency = input.currency as CurrencyCode;
    const legs = [
      {
        account: `government:${input.countryId}:${currency}`,
        amount: input.poolCash + input.monetaryCash,
        currencyCode: currency,
        anchorAmount: (input.poolCash + input.monetaryCash) / rate,
        role: "primary",
      },
    ];
    if (input.poolCash > 0)
      legs.push({
        account: `bond_pool:${currency}:${currency}`,
        amount: -input.poolCash,
        currencyCode: currency,
        anchorAmount: -input.poolCash / rate,
        role: "primary",
      });
    if (input.monetaryCash > 0)
      legs.push({
        account: `mint:sovereign_primary:${currency}`,
        amount: -input.monetaryCash,
        currencyCode: currency,
        anchorAmount: -input.monetaryCash / rate,
        role: "contra",
      });
    transition.projections.push({
      collection: "ledgerEntries",
      note: "Primary financing stock-flow witness",
      insert: {
        _id: primaryDocumentId(`${input.key}:ledger`),
        turn: accounting.ledgerTurn ?? input.turn,
        createdAt: input.now,
        txType: "gov_bond_issuance",
        legs,
        balanced: true,
        emitSite: "bonds/sovereignPrimarySettlement",
      },
    });
  }
  // The bank follow-on already witnesses a full Treasury debit. Direct holder
  // funding has no such offset, so its issuance witness records only excess.
  const treasuryCashCredit = input.poolCash - (route?.kind === "holders" ? route.routedLocal : 0);
  if (accounting.ledgerShadow && accounting.treasuryCashLedgerEnabled && treasuryCashCredit > 0) {
    const currency = input.currency as CurrencyCode;
    transition.projections.push({
      collection: "ledgerEntries",
      note: "Funded treasury cash stock-flow witness",
      insert: {
        _id: primaryDocumentId(`${input.key}:treasury-cash-ledger`),
        turn: accounting.ledgerTurn ?? input.turn,
        createdAt: input.now,
        txType: "gov_bond_issuance",
        legs: [
          {
            account: `government_cash:${input.countryId}:${currency}`,
            amount: treasuryCashCredit,
            currencyCode: currency,
            anchorAmount: treasuryCashCredit / rate,
            role: "primary",
          },
          {
            account: `bond_pool:${currency}:${currency}`,
            amount: -treasuryCashCredit,
            currencyCode: currency,
            anchorAmount: -treasuryCashCredit / rate,
            role: "contra",
          },
        ],
        balanced: true,
        emitSite: "bonds/sovereignPrimarySettlement:treasuryCash",
      },
    });
  }
  return transition;
}

export async function commitSovereignPrimary(
  db: Db,
  input: SovereignPrimaryFunding & { countryId: string; now: Date },
  projections: TransitionProjection[],
  accounting: PrimaryAccountingContext,
  /**
   * Proceeds paid straight on to a claim in the same receipt instead of into
   * Treasury cash (a refunding issue funding a bank claim escrow). The
   * issuer's cash credit shrinks by `routedLocal` and `legs` are appended.
   * The journal applies every debit before any credit, so a leg here may only
   * debit cash that already exists, never the proceeds themselves.
   */
  route?: { routedLocal: number; legs: TransitionLeg[]; kind: "bank" | "holders" }
): Promise<void> {
  const transition = buildSovereignPrimaryTransition(input, projections, accounting, route);
  const result = await settleTransition(db, transition);
  if (result.status === "partial" || result.status === "rejected" || result.error) {
    throw new Error(result.error ?? `Sovereign placement ${input.key} is incomplete`);
  }
}
