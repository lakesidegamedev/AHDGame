import type { AnyBulkWriteOperation } from "mongodb";
import { boundSession, withSessionDb } from "@/lib/db/sessionDb";
import { isDuplicateKeyError } from "@/lib/api/errors";
import {
  BankStageBatchGuardMiss,
  insertBankStageAliases,
  requireFreshBankStageKeys,
} from "@/lib/banking/bankStageAlias";
import {
  cashDeltaIsRepresented,
  representedCashDelta,
} from "@/lib/banking/rules/representedCashDelta";
import { forgetSettlementTarget } from "@/lib/banking/settlementReadSnapshot";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { resetNationalTreasuriesCollection } from "@/lib/db/repositories/resetNationalTreasuries";
import type { ResetNationalTreasurySnapshot } from "@/lib/resetFinance/rules/treasurySnapshot";
import type { ResetTreasuryCashTarget } from "@/lib/resetFinance/treasuryTarget";
import { bondMarketPoolsCollection } from "@/lib/db/repositories/bondMarketPools";
import { ledgerEntriesCollection } from "@/lib/db/repositories/ledgerEntries";
import { getNationalBudgetId } from "@/lib/budget/budgetId";
import {
  buildSovereignMaturityQuoteFreeze,
  marketSovereignRolloverCoupon,
} from "./sovereignMaturityQuote";
import {
  noPublicFloatMaturityDisposition,
  type SovereignMaturityPlan,
  type SovereignMaturityWave,
} from "./sovereignMaturityWave";
import { runInLanes } from "@/lib/turn/settlementLanes";
import { computeExpiresAtSync } from "@/lib/financialTxLog/expiresAt";
import { primaryFinancingRate, type PrimaryAccountingContext } from "./sovereignPrimarySettlement";
import type { BankingTransition } from "@/lib/banking/rules/boundary";
import { sovereignPrimaryTransition } from "./rules/sovereignPrimary";
/** Fund a frozen sovereign maturity from a journaled primary placement. */
import type { Db, ObjectId } from "mongodb";
import type { TransitionLeg, TransitionProjection } from "@/lib/banking/rules/boundary";
import type { Bond } from "@/lib/db/types/bond";
import { BOND_UNIT_FACE_VALUE } from "@/lib/db/types/bond";
import type { CurrencyCode } from "@/lib/constants/currencies";
import type { CountryId } from "@/lib/constants/countries";
import { planSovereignUnderwriting, readPoolForPrimary } from "./primaryMarket";
import {
  commitSovereignPrimary,
  loadPrimaryAccounting,
  poolCashPerFace,
  primaryDocumentId,
  primarySettlementExists,
} from "./sovereignPrimarySettlement";
import { FORCED_ROLLOVER_MATURITY } from "./forcedSovereignRollover";
import {
  planSovereignMaturityRefunding,
  sovereignRefundingKey,
  type SovereignRefundingRefusal,
} from "./rules/sovereignMaturityRefunding";
import {
  sovereignRolloverBondId,
  sovereignRolloverBondShell,
  sovereignRolloverBondUpsert,
  type SovereignRolloverBondIdentity,
} from "./sovereignRolloverBond";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import { treasuryPaymentWitness } from "@/lib/budget/treasuryPaymentWitness";
import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";
import { resumeSettlement, unfinishedSettlementFilter } from "@/lib/banking/settlementJournal";
import { financialTxLogCollection } from "@/lib/db/repositories/financialTxLog";

export interface SovereignMaturityRefundingInput {
  /** The maturing bond; its issuer identity is copied onto the refunding issue. */
  sourceBond: Pick<
    Bond,
    "_id" | "countryId" | "corporationId" | "issuerName" | "restructureHaircutPercent"
  >;
  claimId: string;
  shortfallLocal: number;
  countryId: string;
  budgetId: string;
  currencyCode: CurrencyCode;
  couponRate: number;
  scope: "bank" | "holders";
  maturityWave?: SovereignMaturityWave;
  /**
   * Cash this scope of the claim owes in total, and what earlier refundings
   * already raised for it. Bounds every refunding ever made for the scope, so
   * proceeds that went astray can never be re-borrowed without limit.
   */
  scopeOwedLocal: number;
  scopeRefundedLocal: number;
  /**
   * Legs and projections that carry the proceeds straight on to the claim in
   * the same receipt (the bank claim escrow funding). When present the issue
   * must cover the whole shortfall or nothing is sold, because the follow-on
   * debit needs the full amount in Treasury cash.
   */
  followOn?: { legs: TransitionLeg[]; projections: TransitionProjection[] };
  /** Frozen non-bank claim escrow and valuation for a direct market fill. */
  holderEscrow?: { escrowLocal: number; localPerAnchor: number };
  turn: number;
  now: Date;
  /** Add the issue to the issuer's shared rollover bond for the turn. */
  consolidateReplacement?: boolean;
}

const SCOPE_COUNTER = {
  bank: "sovereignMaturityClaim.refundedBankFaceLocal",
  holders: "sovereignMaturityClaim.refundedHolderFaceLocal",
} as const;

export type SovereignMaturityRefundingResult =
  | { status: "issued" | "replayed"; key: string; bondId: ObjectId; faceLocal: number }
  | { status: "refused"; key: string; refusal: SovereignRefundingRefusal | "not_settled" };

export async function recoverBankSovereignRefundingReceipts(
  db: Db,
  claimId: string,
  prefetched?: readonly { _id: string }[]
): Promise<boolean> {
  const bankPrefix = `sovereign-refunding:${claimId}:bank:`;
  const pending = prefetched
    ? prefetched.filter(({ _id }) => _id.startsWith(bankPrefix))
    : await bankMoneyMovesCollection<{ _id: string }>(db)
        .find(
          {
            _id: { $regex: `^${bankPrefix}` },
            ...unfinishedSettlementFilter(),
          },
          { projection: { _id: 1 } }
        )
        .sort({ createdAt: 1 })
        .toArray();
  for (const { _id } of pending) {
    const result = await resumeSettlement(db, _id);
    if (result.status !== "applied" && (result.status !== "replayed" || result.error)) return false;
  }
  return true;
}

// Batch and per-claim refunding use the same turn's rates, ledger settings
// and fiscal scales. Never share settlement receipts or spendable balances.
function refundingAccounting(
  db: Db,
  turn: number,
  wave?: SovereignMaturityWave
): Promise<PrimaryAccountingContext> {
  if (!wave) return loadPrimaryAccounting(db);
  if (wave.refundingAccounting?.turn === turn) return wave.refundingAccounting.context;
  const context = loadPrimaryAccounting(db).catch((error: unknown) => {
    if (wave.refundingAccounting?.context === context) delete wave.refundingAccounting;
    throw error;
  });
  wave.refundingAccounting = { turn, context };
  return context;
}

export async function refundSovereignMaturityShortfall(
  db: Db,
  input: SovereignMaturityRefundingInput
): Promise<SovereignMaturityRefundingResult> {
  const key = sovereignRefundingKey(input.claimId, input.scope, input.turn);
  const shared: SovereignRolloverBondIdentity | null =
    input.consolidateReplacement === true &&
    input.sourceBond.issuerName &&
    input.sourceBond.corporationId &&
    Number.isFinite(input.couponRate)
      ? {
          countryId: input.countryId as CountryId,
          currencyCode: input.currencyCode,
          issuerName: input.sourceBond.issuerName,
          corporationId: input.sourceBond.corporationId,
          couponRate: input.couponRate,
          maturityTurns: FORCED_ROLLOVER_MATURITY,
          issuedAtTurn: input.turn,
        }
      : null;
  const bondId = shared ? sovereignRolloverBondId(shared) : primaryDocumentId(`${key}:0`);
  try {
    if (await primarySettlementExists(db, key)) {
      if (shared) {
        // The shared bond carries every refunding of the turn, so this sale's
        // own face is the one its cash receipt recorded.
        const receipt = await financialTxLogCollection<{ _id: ObjectId; meta?: { face?: number } }>(
          db
        ).findOne({ _id: primaryDocumentId(`${key}:receipt`) }, { projection: { meta: 1 } });
        return { status: "replayed", key, bondId, faceLocal: receipt?.meta?.face ?? 0 };
      }
      const issued = await bondsCollection(db).findOne(
        { _id: bondId },
        { projection: { totalIssued: 1 } }
      );
      return { status: "replayed", key, bondId, faceLocal: issued?.totalIssued ?? 0 };
    }
  } catch {
    // The receipt owns this turn's key. Recovery must finish any landed legs
    // before a later quote can use the claim's remaining cap.
    return { status: "refused", key, refusal: "not_settled" };
  }
  if (!Number.isFinite(input.couponRate) || input.couponRate < 0)
    return { status: "refused", key, refusal: "invalid_input" };

  const [pool, accounting] = await Promise.all([
    readPoolForPrimary(db, input.currencyCode),
    refundingAccounting(db, input.turn, input.maturityWave),
  ]);
  // The funded cash ledger is the only world a maturity claim pays from, and
  // it forbids central-bank minting: the market is the only buyer.
  if (accounting.treasuryCashLedgerEnabled !== true)
    return { status: "refused", key, refusal: "invalid_input" };
  // Under the fiscal scale split the pool buys at book face times the scale,
  // the rate it was repaid at, so a refunding cycle neither drains nor inflates it.
  const cashPerUnitLocal = BOND_UNIT_FACE_VALUE * poolCashPerFace(accounting, input.countryId);
  const capacity = planSovereignUnderwriting({
    requestedUnits: Math.ceil(Math.max(0, input.shortfallLocal) / cashPerUnitLocal),
    poolCashLocal: Math.max(0, pool?.cashLocal ?? 0),
    appetite: pool?.appetiteByCountry?.[input.countryId as CountryId],
    pricePerUnitLocal: cashPerUnitLocal,
  });
  const plan = planSovereignMaturityRefunding({
    shortfallLocal: input.shortfallLocal,
    retiringFaceLocal: input.scopeOwedLocal,
    alreadyRefundedLocal: input.scopeRefundedLocal,
    marketCapacityUnits: capacity.placedUnits,
    cashPerUnitLocal,
  });
  if (plan.refusal) return { status: "refused", key, refusal: plan.refusal };
  if (
    (input.followOn ||
      (input.holderEscrow && (input.sourceBond.restructureHaircutPercent ?? 0) !== 0)) &&
    plan.cashLocal < input.shortfallLocal
  )
    return { status: "refused", key, refusal: "no_market_capacity" };

  const { units, faceLocal, cashLocal } = plan;
  const annualCoupon = (faceLocal * input.couponRate) / 100;
  const refunding: Bond = {
    _id: bondId,
    issuerType: "sovereign",
    corporationId: input.sourceBond.corporationId,
    countryId: input.sourceBond.countryId,
    issuerName: input.sourceBond.issuerName,
    faceValue: BOND_UNIT_FACE_VALUE,
    couponRate: input.couponRate,
    maturityTurns: FORCED_ROLLOVER_MATURITY,
    issuedAtTurn: input.turn,
    maturityTurn: input.turn + FORCED_ROLLOVER_MATURITY,
    marketPrice: 1,
    totalIssued: faceLocal,
    publicFloat: units,
    holders: [],
    defaulted: false,
    defaultedAtTurn: null,
    matured: false,
    restructureHaircutPercent: null,
    restructureExtendedMaturityTurn: null,
    originalMaturityTurn: null,
    originalTotalIssued: null,
    currencyCode: input.currencyCode,
    requestedUnits: units,
    unsoldUnits: 0,
    primaryFillRatio: 1,
    refundsSovereignMaturityClaimId: input.claimId,
    createdAt: input.now,
    updatedAt: input.now,
  };
  if (shared) {
    // The receipt's projection adds the units under the journal's replay
    // guard; it can only target a document that exists, so the first sale
    // of the turn creates the shared bond empty. Idempotent and safe under
    // concurrent writers: an upsert on a fixed id with no amounts.
    await bondsCollection(db).updateOne(
      { _id: bondId },
      {
        $setOnInsert: {
          ...sovereignRolloverBondShell(shared, input.now),
          totalIssued: 0,
          publicFloat: 0,
          requestedUnits: 0,
        },
      },
      { upsert: true }
    );
  }
  const issueProjection: TransitionProjection = shared
    ? {
        collection: "bonds",
        filter: { _id: bondId },
        update: {
          $inc: { totalIssued: faceLocal, publicFloat: units, requestedUnits: units },
          $set: { updatedAt: input.now },
        },
        note: "Refunding issue added to the issuer's shared rollover bond",
      }
    : {
        collection: "bonds",
        insert: { ...refunding },
        note: "Refunding issue for an unfunded sovereign maturity",
      };
  const resetTarget = accounting.treasuryCashLedgerEnabled
    ? accounting.resetTreasuryTargets?.get(input.countryId)
    : undefined;
  const holderFunding = input.holderEscrow;
  const holderProjections: TransitionProjection[] = [];
  let route: Parameters<typeof commitSovereignPrimary>[4];
  if (holderFunding) {
    const remaining = input.scopeOwedLocal - holderFunding.escrowLocal;
    const routedLocal = Math.min(cashLocal, remaining);
    route = {
      kind: "holders",
      routedLocal,
      legs: [
        {
          kind: "credit",
          amount: routedLocal,
          collection: "bonds",
          filter: {
            _id: input.sourceBond._id,
            "sovereignMaturityClaim.id": input.claimId,
            "sovereignMaturityClaim.escrowLocal": holderFunding.escrowLocal,
          },
          path: "sovereignMaturityClaim.escrowLocal",
          note: "Route market proceeds to the frozen maturity claim",
        },
      ],
    };
    // Book the fiscal payment when the full escrow is ready for payout.
    // If Treasury cash is still needed, the separate funding receipt owns it.
    if (routedLocal === remaining) {
      holderProjections.push(
        {
          collection: "federalBudget",
          filter: { _id: input.budgetId },
          update: { $inc: { treasuryBalance: -input.scopeOwedLocal } },
          note: "Record fully market-funded principal payment in signed fiscal position",
        },
        ...treasuryPaymentWitness({
          key,
          country: input.countryId,
          currency: input.currencyCode,
          amount: 0,
          rate: holderFunding.localPerAnchor,
          turn: input.turn,
          signedPositionOwned: true,
          signedPositionAmount: input.scopeOwedLocal,
          txType: "gov_bond_maturity_payment",
          now: input.now,
        })
      );
    }
  } else if (input.followOn) {
    route = {
      kind: "bank",
      ...routeProceeds(input.followOn.legs, cashLocal, input.budgetId, resetTarget),
    };
  }
  try {
    await commitSovereignPrimary(
      db,
      {
        key,
        countryId: input.countryId,
        turn: input.turn,
        currency: input.currencyCode,
        budgetId: input.budgetId,
        poolCash: cashLocal,
        monetaryCash: 0,
        face: faceLocal,
        annualCoupon,
        now: input.now,
      },
      [
        issueProjection,
        {
          collection: "bonds",
          filter: { _id: input.sourceBond._id, "sovereignMaturityClaim.id": input.claimId },
          update: {
            $inc: {
              // The caps are the cash the claim owes, so the counters count cash.
              "sovereignMaturityClaim.refundedFaceLocal": cashLocal,
              [SCOPE_COUNTER[input.scope]]: cashLocal,
            },
            $set: { updatedAt: input.now },
          },
          note: "Record refunded face on the maturing claim",
        },
        ...(input.followOn?.projections ?? []),
        ...holderProjections,
      ],
      accounting,
      route
    );
  } catch {
    // The pool cash guard refused or the receipt is still settling: no new
    // cash this turn. The settlement recovery worker owns a partial receipt.
    return { status: "refused", key, refusal: "not_settled" };
  }
  return { status: "issued", key, bondId, faceLocal };
}

/**
 * Net a follow-on escrow funding against the sale in one receipt. The escrows
 * are credited in full; the sale's proceeds cover as much as they can and the
 * Treasury's existing cash covers the rest. Proceeds above the escrows (unit
 * rounding) stay in Treasury cash. The journal runs debits before credits, so
 * the Treasury debit is sized to cash that already exists.
 */
function routeProceeds(
  followOnLegs: readonly TransitionLeg[],
  faceLocal: number,
  budgetId: string,
  resetTarget?: ResetTreasuryCashTarget
): { routedLocal: number; legs: TransitionLeg[] } {
  const credits = followOnLegs.filter((leg) => leg.kind === "credit");
  const owed = credits.reduce((sum, leg) => sum + leg.amount, 0);
  const routedLocal = Math.min(faceLocal, owed);
  const fromTreasury = owed - routedLocal;
  return {
    routedLocal,
    legs: [
      ...(fromTreasury > 0
        ? [
            {
              kind: "debit" as const,
              amount: fromTreasury,
              collection: resetTarget ? resetTarget.collection : "federalBudget",
              filter: resetTarget ? resetTarget.filter : { _id: budgetId },
              path: resetTarget ? resetTarget.path : "treasuryCashLocal",
              note: "Treasury cash share of a refinanced bank claim escrow",
            },
          ]
        : []),
      ...credits,
    ],
  };
}

/** Freeze the pool-funded placement receipt and its accounting witnesses. */
export function poolPrimaryBatchMember(
  input: Parameters<typeof commitSovereignPrimary>[1],
  accounting: PrimaryAccountingContext,
  routedToHolders = 0
): BankingTransition {
  const resetTarget = accounting.treasuryCashLedgerEnabled
    ? accounting.resetTreasuryTargets?.get(input.countryId)
    : undefined;
  const transition = sovereignPrimaryTransition({
    ...input,
    treasuryCashLedgerEnabled: accounting.treasuryCashLedgerEnabled === true,
    ...(resetTarget ? { resetTarget } : {}),
  });
  const { key, countryId, currency, face, now, poolCash, turn } = input;
  if (!(poolCash > 0)) return transition;
  const rate = primaryFinancingRate(accounting, countryId, currency);
  if (!(rate && rate > 0 && Number.isFinite(rate)))
    throw new Error(`Missing valid primary-financing exchange rate for ${currency}`);
  const issuer = transition.legs.findIndex(
    (leg) => leg.collection === "federalBudget" || leg.collection === "resetNationalTreasuries"
  );
  if (routedToHolders === poolCash) transition.legs.splice(issuer, 1);
  else if (routedToHolders > 0) transition.legs[issuer]!.amount -= routedToHolders;
  transition.projections.push({
    collection: "financialTxLog",
    note: "Durable issuer cash receipt",
    insert: {
      _id: primaryDocumentId(`${key}:receipt`),
      type: "gov_bond_issuance",
      turn,
      createdAt: now,
      expiresAt: computeExpiresAtSync(now, accounting.turnLengthMinutes),
      subjectType: "government",
      countryId,
      subjectName: `${countryId} Government`,
      amount: poolCash,
      currencyCode: currency,
      anchorAmount: poolCash / rate,
      meta: { settlementKey: key, ledgerOwnedBySettlement: true, poolCash, monetaryCash: 0, face },
      flagged: false,
    },
  });
  const ledger = (account: string, amount: number, cash: boolean): TransitionProjection => ({
    collection: "ledgerEntries",
    note: cash ? "Funded treasury cash stock-flow witness" : "Primary financing stock-flow witness",
    insert: {
      _id: primaryDocumentId(`${key}:${cash ? "treasury-cash-ledger" : "ledger"}`),
      turn: accounting.ledgerTurn ?? turn,
      createdAt: now,
      txType: "gov_bond_issuance",
      legs: [
        {
          account,
          amount,
          currencyCode: currency,
          anchorAmount: amount / rate,
          role: "primary",
        },
        {
          account: `bond_pool:${currency}:${currency}`,
          amount: -amount,
          currencyCode: currency,
          anchorAmount: -amount / rate,
          role: cash ? "contra" : "primary",
        },
      ],
      balanced: true,
      emitSite: cash
        ? "bonds/sovereignPrimarySettlement:treasuryCash"
        : "bonds/sovereignPrimarySettlement",
    },
  });
  if (accounting.ledgerShadow) {
    transition.projections.push(ledger(`government:${countryId}:${currency}`, poolCash, false));
    if (accounting.treasuryCashLedgerEnabled && poolCash > routedToHolders)
      transition.projections.push(
        ledger(`government_cash:${countryId}:${currency}`, poolCash - routedToHolders, true)
      );
  }
  return transition;
}

/** Refinance a country prefix whose cash and claim custody can be planned together. */
export async function batchSovereignMaturityRefunding(
  db: Db,
  ordered: readonly Bond[],
  plans: ReadonlyMap<string, SovereignMaturityPlan>,
  wave: SovereignMaturityWave,
  turn: number,
  now: Date
): Promise<void> {
  if (!ordered.length || boundSession(db) || typeof db.client?.startSession !== "function") return;
  const byCountry = new Map<CountryId, Bond[]>();
  for (const bond of ordered) {
    if (!bond.countryId) continue;
    const group = byCountry.get(bond.countryId) ?? [];
    group.push(bond);
    byCountry.set(bond.countryId, group);
  }
  const countries = [...byCountry].flatMap(([countryId, bonds]) => {
    const budgetId = getNationalBudgetId(countryId);
    if (
      !bonds.length ||
      wave.budgetsWithBankClaims.has(budgetId) ||
      wave.partialWaveReceipts.has(countryId)
    )
      return [];
    const currency = plans.get(String(bonds[0]!._id))?.currencyCode;
    if (!currency) return [];
    return [{ countryId, budgetId, currency, bonds }];
  });
  if (!countries.length) return;
  const [accounting, budgets, pools] = await Promise.all([
    refundingAccounting(db, turn, wave),
    federalBudgetCollection(db)
      .find(
        { _id: { $in: countries.map(({ budgetId }) => budgetId) } },
        {
          projection: {
            treasuryCashLocal: 1,
            countryId: 1,
            currencyCode: 1,
            bankSovereignClaims: 1,
          },
        }
      )
      .toArray(),
    bondMarketPoolsCollection(db)
      .find(
        { _id: { $in: [...new Set(countries.map(({ currency }) => currency))] } },
        { projection: { cashLocal: 1, appetiteByCountry: 1 } }
      )
      .toArray(),
  ]);
  if (!accounting.treasuryCashLedgerEnabled) return;
  const resetTargetsList = [...(accounting.resetTreasuryTargets?.values() ?? [])];
  const resetRows = resetTargetsList.length
    ? await resetNationalTreasuriesCollection<ResetNationalTreasurySnapshot>(db)
        .find(
          {
            _id: { $in: resetTargetsList.map((target) => target.filter._id) },
            worldId: { $in: [...new Set(resetTargetsList.map((target) => target.worldId))] },
          },
          { projection: { _id: 1, worldId: 1, cash: 1 } }
        )
        .toArray()
    : [];
  const resetCashByKey = new Map(resetRows.map((row) => [`${row._id}:${row.worldId}`, row.cash]));
  const budgetById = new Map(budgets.map((budget) => [budget._id, budget]));
  const poolByCurrency = new Map(pools.map((pool) => [pool._id, pool]));
  const byCurrency = new Map<CurrencyCode, typeof countries>();
  for (const row of countries) {
    const group = byCurrency.get(row.currency) ?? [];
    group.push(row);
    byCurrency.set(row.currency, group);
  }
  await runInLanes([...byCurrency], 8, async ([currency, group]) => {
    const pool = poolByCurrency.get(currency);
    if (!pool) return;
    for (const { countryId, budgetId, bonds } of group) {
      const budget = budgetById.get(budgetId);
      const resetTarget = accounting.resetTreasuryTargets?.get(countryId);
      const openingRaw = resetTarget
        ? resetCashByKey.get(`${resetTarget.filter._id}:${resetTarget.worldId}`)
        : budget?.treasuryCashLocal;
      if (
        budget?.countryId !== countryId ||
        budget.bankSovereignClaims?.length ||
        !(pool.cashLocal > 0) ||
        typeof openingRaw !== "number" ||
        !Number.isFinite(openingRaw)
      )
        continue;
      const openingTreasury = openingRaw;
      const openingPool = pool.cashLocal;
      const cashPerUnitLocal = BOND_UNIT_FACE_VALUE * poolCashPerFace(accounting, countryId);
      let treasuryCash = Math.max(0, openingTreasury);
      let poolCash = openingPool;
      let amount = 0;
      let totalFace = 0;
      let totalUnits = 0;
      let signedPaid = 0;
      let coupon = 0;
      let couponRate: number | undefined;
      let identity: SovereignRolloverBondIdentity | undefined;
      const updates: AnyBulkWriteOperation<Bond>[] = [];
      const members: BankingTransition[] = [];
      for (const bond of bonds) {
        const plan = plans.get(String(bond._id));
        if (
          !plan ||
          !Number.isSafeInteger(bond.maturityTurn) ||
          !Number.isFinite(plan.nonBankRepaymentLocal) ||
          plan.nonBankRepaymentLocal < 0 ||
          plan.holderLegs.some(({ amount }) => !Number.isFinite(amount) || amount < 0) ||
          plan.bankUnits ||
          plan.currencyCode !== currency ||
          !bond.issuerName ||
          !bond.corporationId ||
          (bond.currencyCode && bond.currencyCode !== currency) ||
          !(plan.treasuryValuation.anchorRate > 0) ||
          !Number.isFinite(plan.treasuryValuation.anchorRate)
        )
          break;
        const frozen = buildSovereignMaturityQuoteFreeze({
          bond,
          dueTurn: bond.maturityTurn,
          currencyCode: currency,
          treasuryLocalPerAnchor: plan.treasuryValuation.anchorRate,
          nonBankRepaymentLocal: plan.nonBankRepaymentLocal,
          holderLegs: plan.holderLegs,
          now,
        });
        if (!frozen) break;
        const claim = frozen.claim;
        const disposition = claim.publicFloatDisposition;
        if (claim.currencyCode !== currency) break;
        const novation = disposition?.mode === "novation" ? disposition : undefined;
        if (
          claim.paid ||
          claim.fundingAttemptTurn !== undefined ||
          claim.forcedRollover ||
          wave.inFlightMaturityClaimIds.has(claim.id) ||
          wave.waveOwnedBondIds.has(String(bond._id)) ||
          (novation &&
            (novation.status !== "applied" ||
              novation.budgetCountryId !== countryId ||
              novation.budgetId !== budgetId ||
              novation.budgetCurrencyCode !== (budget.currencyCode ?? null))) ||
          bond.publicFloat > (novation?.acceptedUnits ?? 0)
        )
          break;
        const owed = novation?.residualAmountLocal ?? claim.amountLocal;
        const remaining = owed - claim.escrowLocal;
        if (!Number.isFinite(remaining) || remaining < 0) break;
        if (remaining <= treasuryCash) {
          treasuryCash -= remaining;
          continue;
        }
        const shortfallLocal = remaining - treasuryCash;
        const capacity = planSovereignUnderwriting({
          requestedUnits: Math.ceil(shortfallLocal / cashPerUnitLocal),
          poolCashLocal: poolCash,
          appetite: pool.appetiteByCountry?.[countryId],
          pricePerUnitLocal: cashPerUnitLocal,
        });
        const refund = planSovereignMaturityRefunding({
          shortfallLocal,
          retiringFaceLocal: owed,
          alreadyRefundedLocal: claim.refundedHolderFaceLocal ?? 0,
          marketCapacityUnits: capacity.placedUnits,
          cashPerUnitLocal,
        });
        if (
          refund.refusal ||
          ((bond.restructureHaircutPercent ?? 0) !== 0 && refund.cashLocal < shortfallLocal) ||
          refund.cashLocal > remaining ||
          poolCash < refund.cashLocal ||
          !cashDeltaIsRepresented(poolCash, -refund.cashLocal)
        )
          break;
        couponRate ??= await marketSovereignRolloverCoupon(db, countryId, wave, turn);
        if (!Number.isFinite(couponRate) || couponRate < 0) break;
        const nextIdentity: SovereignRolloverBondIdentity = {
          countryId,
          currencyCode: currency,
          corporationId: bond.corporationId,
          issuerName: bond.issuerName,
          couponRate,
          maturityTurns: FORCED_ROLLOVER_MATURITY,
          issuedAtTurn: turn,
        };
        if (
          identity &&
          !sovereignRolloverBondId(identity).equals(sovereignRolloverBondId(nextIdentity))
        )
          break;
        identity = nextIdentity;
        const key = sovereignRefundingKey(claim.id, "holders", turn);
        const fullyFunded = refund.cashLocal === remaining;
        const nextClaim = {
          ...claim,
          publicFloatDisposition: disposition ?? noPublicFloatMaturityDisposition(currency),
          escrowLocal: claim.escrowLocal + refund.cashLocal,
          refundedFaceLocal: (claim.refundedFaceLocal ?? 0) + refund.cashLocal,
          refundedHolderFaceLocal: (claim.refundedHolderFaceLocal ?? 0) + refund.cashLocal,
        };
        const member = poolPrimaryBatchMember(
          {
            key,
            countryId,
            budgetId,
            currency,
            turn,
            now,
            poolCash: refund.cashLocal,
            face: refund.faceLocal,
            annualCoupon: (refund.faceLocal * couponRate) / 100,
            monetaryCash: 0,
          },
          accounting,
          refund.cashLocal
        );
        const claimFilter = frozen.filter ?? {
          _id: bond._id,
          sovereignMaturityClaim: bond.sovereignMaturityClaim,
        };
        member.legs.push({
          kind: "credit",
          collection: "bonds",
          filter: { _id: bond._id, "sovereignMaturityClaim.id": claim.id },
          amount: refund.cashLocal,
          path: "sovereignMaturityClaim.escrowLocal",
          note: "Route market proceeds to the frozen maturity claim",
        });
        if (fullyFunded) {
          signedPaid += owed;
          member.projections.push(
            ...treasuryPaymentWitness({
              key,
              country: countryId,
              currency,
              amount: 0,
              rate: claim.treasuryLocalPerAnchor,
              turn,
              signedPositionOwned: true,
              signedPositionAmount: owed,
              txType: "gov_bond_maturity_payment",
              now,
            })
          );
        }
        updates.push({
          updateOne: {
            filter: {
              ...claimFilter,
              matured: false,
              pendingMoneyMoveReceipt: { $exists: false },
              pendingSettlementProjection: { $exists: false },
            },
            update: {
              $set: { sovereignMaturityClaim: nextClaim, updatedAt: now },
              $inc: { moneyMoveRevision: 1 },
            },
          },
        });
        members.push(member);
        amount += refund.cashLocal;
        totalFace += refund.faceLocal;
        totalUnits += refund.units;
        coupon += (refund.faceLocal * couponRate) / 100;
        poolCash -= refund.cashLocal;
        if (refund.cashLocal >= shortfallLocal) treasuryCash -= remaining - refund.cashLocal;
      }
      if (
        !identity ||
        !Number.isSafeInteger(totalUnits) ||
        !members.length ||
        Math.abs(openingPool - amount - poolCash) > 0.005
      )
        continue;
      const rollover = sovereignRolloverBondUpsert(identity, totalUnits, now);
      const receipts = members.flatMap(({ projections }) =>
        projections.flatMap(({ collection, insert }) =>
          collection === "financialTxLog" && insert ? [insert] : []
        )
      );
      const entries = members.flatMap(({ projections }) =>
        projections.flatMap(({ collection, insert }) =>
          collection === "ledgerEntries" && insert ? [insert] : []
        )
      );
      try {
        await withSessionDb(db, async (tx) => {
          await requireFreshBankStageKeys(
            tx,
            members.map(({ key }) => key)
          );
          const debited = await bondMarketPoolsCollection(tx).updateOne(
            {
              _id: currency,
              cashLocal: openingPool,
              ...representedCashDelta("cashLocal", -amount),
              pendingMoneyMoveReceipt: { $exists: false },
              pendingSettlementProjection: { $exists: false },
            },
            {
              $set: { cashLocal: poolCash, updatedAt: now },
              $inc: { "lifetime.issuanceOut": amount, moneyMoveRevision: 1 },
            }
          );
          if (debited.matchedCount !== 1) throw new BankStageBatchGuardMiss();
          if (resetTarget) {
            const resetGuard =
              await resetNationalTreasuriesCollection<ResetNationalTreasurySnapshot>(tx).updateOne(
                {
                  ...resetTarget.filter,
                  cash: openingTreasury,
                  pendingMoneyMoveReceipt: { $exists: false },
                  pendingSettlementProjection: { $exists: false },
                },
                { $set: { updatedAt: now } }
              );
            if (resetGuard.matchedCount !== 1) throw new BankStageBatchGuardMiss();
          }
          const current = await federalBudgetCollection(tx).updateOne(
            {
              _id: budgetId,
              countryId,
              currencyCode: budget.currencyCode ?? { $exists: false },
              ...(resetTarget ? {} : { treasuryCashLocal: openingTreasury }),
              bankSovereignClaims: budget.bankSovereignClaims ?? { $exists: false },
              pendingMoneyMoveReceipt: { $exists: false },
              pendingSettlementProjection: { $exists: false },
            },
            {
              $inc: {
                treasuryBalance: amount - signedPaid,
                "debt.principal": totalFace,
                "spending.debtInterest": coupon,
                "spending.total": coupon,
                surplus: -coupon,
              },
            }
          );
          if (current.matchedCount !== 1) throw new BankStageBatchGuardMiss();
          const guarded = await bondsCollection(tx).bulkWrite(updates);
          if (guarded.matchedCount !== updates.length) throw new BankStageBatchGuardMiss();
          const issued = await bondsCollection(tx).updateOne(
            {
              ...rollover.filter,
              matured: false,
              defaulted: false,
              pendingMoneyMoveReceipt: { $exists: false },
              pendingSettlementProjection: { $exists: false },
            },
            rollover.update,
            { upsert: true }
          );
          if (issued.matchedCount + issued.upsertedCount !== 1) throw new BankStageBatchGuardMiss();
          if (receipts.length)
            await financialTxLogCollection<Record<string, unknown>>(tx).insertMany(receipts);
          if (entries.length)
            await ledgerEntriesCollection<Record<string, unknown>>(tx).insertMany(entries);
          await insertBankStageAliases(tx, `sovereign-refunding-wave:${budgetId}:${turn}`, members);
        });
      } catch (error) {
        if (error instanceof BankStageBatchGuardMiss || isDuplicateKeyError(error)) return;
        throw error;
      }
      pool.cashLocal = poolCash;
      forgetSettlementTarget(db, "cash", "bondMarketPools", currency);
      forgetSettlementTarget(db, "projection", "federalBudget", budgetId);
      for (const { updateOne } of updates.flatMap((op) => ("updateOne" in op ? [op] : []))) {
        const id = updateOne.filter._id as ObjectId;
        forgetSettlementTarget(db, "cash", "bonds", id);
        forgetSettlementTarget(db, "projection", "bonds", id);
      }
    }
  });
}
