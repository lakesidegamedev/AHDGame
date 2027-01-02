import { ObjectId, type AnyBulkWriteOperation, type Db } from "mongodb";
import type { Bond } from "@/lib/db/types/bond";
import type { CentralBank } from "@/lib/db/types/centralBank";
import type { CountryId } from "@/lib/constants/countries";
import { BOND_UNIT_FACE_VALUE } from "@/lib/db/types/bond";
import type { treasuryAnchorValuation } from "@/lib/budget/rules/treasuryAccrual";
import type { PartialTxEntry } from "@/lib/turn/bondTurnLedger";
import { canRedeemQuarter } from "./rules/sovereignCash";
import { getNationalBudgetId } from "@/lib/budget/budgetId";
import { COUNTRY_CURRENCY_MAP, type CurrencyCode } from "@/lib/constants/currencies";
import { resolveCountryCurrencyCode } from "@/lib/currency/govBudgetFields";
import { getBankId } from "@/lib/centralBank/helpers";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { bondMarketPoolsCollection } from "@/lib/db/repositories/bondMarketPools";
import type { BondMarketPool } from "@/lib/db/types/bondMarketPool";
import type {
  BankingTransition,
  TransitionLeg,
  TransitionProjection,
} from "@/lib/banking/rules/boundary";
import {
  batchSovereignPublicFloatNovations,
  refusedPublicFloatDisposition,
  sovereignPublicFloatDispositionForWave,
} from "@/lib/bonds/publicFloatSovereignNovation";
import type { PrimaryAccountingContext } from "./sovereignPrimarySettlement";
import { buildSovereignMaturityQuoteFreeze } from "./sovereignMaturityQuote";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import { planPublicFloatNovation } from "@/lib/bonds/rules/publicFloatNovation";
import {
  sovereignMaturityBondRetireProjection,
  sovereignMaturityBudgetRetirementInc,
  type SovereignMaturityRetirementFigures,
} from "@/lib/bonds/sovereignMaturityRetirement";
import {
  frozenClaimPoolCashPerFace,
  type SovereignMaturityCashLeg,
} from "@/lib/bonds/sovereignMaturityPayoutTargets";
import { sovereignPoolMaturityWitness } from "./sovereignPoolMaturityLedger";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { resetNationalTreasuriesCollection } from "@/lib/db/repositories/resetNationalTreasuries";
import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";
import { treasuryPaymentWitness } from "@/lib/budget/treasuryPaymentWitness";
import type { ResetNationalTreasurySnapshot } from "@/lib/resetFinance/rules/treasurySnapshot";
import {
  loadResetTreasuryCashTargets,
  type ResetTreasuryCashTarget,
} from "@/lib/resetFinance/treasuryTarget";

/** Everything one sovereign maturity settles, built before any money moves. */
export interface SovereignMaturityPlan {
  treasuryValuation: NonNullable<ReturnType<typeof treasuryAnchorValuation>>;
  /** The bond's treasury currency; every leg and the funding debit are in it. */
  currencyCode: CurrencyCode;
  bankUnits: number;
  nonBankRepaymentLocal: number;
  holderLegs: SovereignMaturityCashLeg[];
  maturityEntries: PartialTxEntry[];
}

/** What a wave of maturing sovereign bonds needs to know about its Treasuries, read once. */
export interface SovereignMaturityWave {
  /** Treasury cash in local currency when the bond phase reached the maturities. */
  phaseStartTreasuryCash: Map<string, number>;
  /** Budgets that already hold bank sovereign claims. */
  budgetsWithBankClaims: Set<string>;
  openBankClaimsLocal?: Map<string, number>;
  /** Maturity claims with a half-applied funding or payout receipt. */
  inFlightMaturityClaimIds: Set<string>;
  /** Bank maturity claims with a partial funding receipt already loaded. */
  partialBankFundingClaimIds?: Set<string>;
  /** Country waves a crash left half-applied, oldest receipt first per country. */
  partialWaveReceipts: Map<string, SovereignMaturityWaveReceipt[]>;
  /** Bonds a half-applied wave receipt still owns; the per-bond path must not touch them. */
  waveOwnedBondIds: Set<string>;
  cashRedemptionCountries?: Set<string>;
  verifiedAppliedNovationIds?: Set<string>;
  budgetById: Map<
    string,
    {
      countryId?: CountryId;
      currencyCode?: CurrencyCode;
      treasuryCashLocal?: number | null;
    }
  >;
  centralBankById: Map<string, Pick<CentralBank, "_id" | "primeRate">>;
  /** Turn-level accounting only. Pool and Treasury cash are read at settlement. */
  refundingAccounting?: { turn: number; context: Promise<PrimaryAccountingContext> };
  rolloverCouponByCountry: Map<CountryId, Promise<number>>;
  poolByCurrency: Map<CurrencyCode, Pick<BondMarketPool, "appetiteByCountry">>;
  unfinishedReceiptsByClaim: Map<string, Array<{ _id: string; status?: string; createdAt?: Date }>>;
  /** Active v2 Cabinet treasury targets keyed by country id when cash ledger is active. */
  resetTreasuryTargets?: Map<string, ResetTreasuryCashTarget>;
}

/** One country wave receipt a crash left unfinished. */
export interface SovereignMaturityWaveReceipt {
  key: string;
  /** Bond ids named by the receipt's own legs. */
  bondIds: string[];
}

/**
 * One projected budget read answers both questions the settlement needs per
 * bond: whether the Treasury holds bank claims, and its spendable cash at this
 * phase. Partial receipts from a crash are rare.
 */
export async function loadSovereignMaturityWave(
  db: Db,
  dueSovereignBonds: readonly Bond[],
  beforeBudgetRead?: Promise<unknown>,
  resetTreasuryTargets?: ReadonlyMap<string, ResetTreasuryCashTarget>,
  faceDue?: ReadonlyMap<string, number>
): Promise<SovereignMaturityWave> {
  const wave: SovereignMaturityWave = {
    phaseStartTreasuryCash: new Map(),
    budgetsWithBankClaims: new Set(),
    openBankClaimsLocal: new Map(),
    inFlightMaturityClaimIds: new Set(),
    partialBankFundingClaimIds: new Set(),
    partialWaveReceipts: new Map(),
    waveOwnedBondIds: new Set(),
    budgetById: new Map(),
    centralBankById: new Map(),
    rolloverCouponByCountry: new Map(),
    poolByCurrency: new Map(),
    unfinishedReceiptsByClaim: new Map(),
    resetTreasuryTargets: new Map(),
  };
  if (dueSovereignBonds.length === 0) return wave;
  const dueBudgetIds = [
    ...new Set(
      dueSovereignBonds.flatMap((bond) =>
        bond.countryId ? [getNationalBudgetId(bond.countryId)] : []
      )
    ),
  ];
  const countryIds = [
    ...new Set(dueSovereignBonds.flatMap((bond) => (bond.countryId ? [bond.countryId] : []))),
  ];
  const currencies = [
    ...new Set(
      dueSovereignBonds.flatMap((bond) => {
        const currency =
          bond.currencyCode ?? (bond.countryId ? COUNTRY_CURRENCY_MAP[bond.countryId] : undefined);
        return currency ? [currency] : [];
      })
    ),
  ];
  const receipts = bankMoneyMovesCollection<{
    _id: string;
    kind?: string;
    status?: string;
    createdAt?: Date;
    legs?: Array<{ collection?: string; path?: string; filter?: { _id?: unknown } }>;
  }>(db);
  const projection = {
    _id: 1,
    kind: 1,
    status: 1,
    createdAt: 1,
    "legs.collection": 1,
    "legs.path": 1,
    "legs.filter._id": 1,
  };
  const maturityPrefixes = ["^sovereign-maturity", "^sovereign-refunding:sovereign-maturity:"].map(
    ($regex) => ({ _id: { $regex } })
  );
  const loadBudgets = async () => {
    if (beforeBudgetRead) await beforeBudgetRead;
    const resolvedResetTargets =
      resetTreasuryTargets ?? (await loadResetTreasuryCashTargets(db, countryIds));
    for (const [countryId, target] of resolvedResetTargets) {
      wave.resetTreasuryTargets!.set(countryId, { ...target, filter: { ...target.filter } });
    }
    const targets = [...wave.resetTreasuryTargets!.values()];
    const [budgetRows, resetRows] = await Promise.all([
      federalBudgetCollection<{
        _id: string;
        treasuryCashLocal?: number;
        revenue?: { total: number };
        spending?: { total: number };
        countryId?: CountryId;
        currencyCode?: CurrencyCode;
        bankSovereignClaims?: Array<{ id?: string; amountLocal?: number }>;
      }>(db)
        .find(
          { _id: { $in: dueBudgetIds } },
          {
            projection: {
              _id: 1,
              treasuryCashLocal: 1,
              "revenue.total": 1,
              "spending.total": 1,
              countryId: 1,
              currencyCode: 1,
              "bankSovereignClaims.id": 1,
              "bankSovereignClaims.amountLocal": 1,
            },
          }
        )
        .toArray(),
      targets.length
        ? resetNationalTreasuriesCollection<ResetNationalTreasurySnapshot>(db)
            .find(
              {
                _id: { $in: targets.map((t) => t.filter._id) },
                worldId: { $in: [...new Set(targets.map((t) => t.worldId))] },
              },
              { projection: { _id: 1, worldId: 1, cash: 1 } }
            )
            .toArray()
        : Promise.resolve([]),
    ]);
    return { budgetRows, resetRows };
  };
  const [
    { budgetRows, resetRows },
    centralBankRows,
    poolRows,
    partialReceipts,
    unprojectedReceipts,
  ] = await Promise.all([
    loadBudgets(),
    centralBanksCollection<Pick<CentralBank, "_id" | "primeRate">>(db)
      .find(
        { _id: { $in: countryIds.map((countryId) => getBankId(countryId)) } },
        { projection: { primeRate: 1 } }
      )
      .toArray(),
    bondMarketPoolsCollection<BondMarketPool>(db)
      .find({ _id: { $in: currencies } }, { projection: { appetiteByCountry: 1 } })
      .toArray(),
    receipts
      .find(
        {
          status: "partial",
          $or: [
            ...maturityPrefixes,
            { _id: { $gte: "bank-sovereign-maturity:", $lt: "bank-sovereign-maturity;" } },
            { kind: { $in: ["sovereign_maturity_funding", "sovereign_maturity_payout"] } },
          ],
        },
        { projection }
      )
      .toArray(),
    receipts
      .find(
        {
          status: "applied",
          $or: maturityPrefixes,
          "projections.0": { $exists: true },
          projectionsCompletedAt: { $exists: false },
        },
        { projection }
      )
      .toArray(),
  ]);
  const resetCashByKey = new Map(resetRows.map((row) => [`${row._id}:${row.worldId}`, row.cash]));
  wave.cashRedemptionCountries = new Set();
  for (const row of budgetRows) {
    const countryId = String(row.countryId ?? row._id);
    const resetTarget = wave.resetTreasuryTargets?.get(countryId);
    if (resetTarget) {
      const resetCash = resetCashByKey.get(`${resetTarget.filter._id}:${resetTarget.worldId}`);
      if (typeof resetCash === "number" && Number.isFinite(resetCash)) {
        resetTarget.cashLocal = resetCash;
        wave.phaseStartTreasuryCash.set(String(row._id), resetCash);
      }
    } else if (typeof row.treasuryCashLocal === "number") {
      wave.phaseStartTreasuryCash.set(String(row._id), row.treasuryCashLocal);
    }
    if (canRedeemQuarter(row, wave.phaseStartTreasuryCash.get(row._id), faceDue?.get(countryId))) {
      wave.cashRedemptionCountries.add(countryId);
    }
    if ((row.bankSovereignClaims?.length ?? 0) > 0) {
      wave.budgetsWithBankClaims.add(String(row._id));
      wave.openBankClaimsLocal?.set(
        String(row._id),
        row.bankSovereignClaims!.reduce((sum, claim) => sum + (claim.amountLocal ?? 0), 0)
      );
    }
  }
  for (const row of centralBankRows) wave.centralBankById.set(String(row._id), row);
  for (const row of poolRows) wave.poolByCurrency.set(row._id, row);
  for (const row of budgetRows) wave.budgetById.set(String(row._id), row);
  for (const row of [...partialReceipts, ...unprojectedReceipts]) {
    const key = String(row._id);
    if (key.startsWith("bank-sovereign-maturity:")) {
      const fundingIdx = key.indexOf(":funding:");
      if (row.status === "partial" && fundingIdx > 0) {
        wave.partialBankFundingClaimIds!.add(key.slice(0, fundingIdx));
      }
      continue;
    }
    const isMaturityKind =
      row.status === "partial" &&
      (row.kind === "sovereign_maturity_funding" || row.kind === "sovereign_maturity_payout");
    if (
      !isMaturityKind &&
      !key.startsWith("sovereign-maturity:") &&
      !key.startsWith("sovereign-refunding:sovereign-maturity:") &&
      !key.startsWith("sovereign-maturity-wave:")
    )
      continue;
    if (key.startsWith("sovereign-maturity-wave:")) {
      if (row.status !== "partial") continue;
      const countryId = key.split(":")[1] ?? "";
      const bondIds = (row.legs ?? []).flatMap((leg) =>
        leg.collection === "bonds" &&
        leg.path === "sovereignMaturityClaim.escrowLocal" &&
        leg.filter?._id !== undefined
          ? [String(leg.filter._id)]
          : []
      );
      const receipts = wave.partialWaveReceipts.get(countryId);
      const receipt = { key, bondIds };
      if (receipts) receipts.push(receipt);
      else wave.partialWaveReceipts.set(countryId, [receipt]);
      for (const id of bondIds) wave.waveOwnedBondIds.add(id);
      continue;
    }
    const claimId = key
      .replace(/^sovereign-refunding:/, "")
      .replace(/:(fund:.*|payout|(?:bank|holders):[0-9]+)$/, "");
    wave.inFlightMaturityClaimIds.add(claimId);
    const receipts = wave.unfinishedReceiptsByClaim.get(claimId);
    if (receipts) receipts.push(row);
    else wave.unfinishedReceiptsByClaim.set(claimId, [row]);
  }
  for (const receipts of wave.partialWaveReceipts.values())
    receipts.sort((a, b) => a.key.localeCompare(b.key));
  for (const receipts of wave.unfinishedReceiptsByClaim.values())
    receipts.sort((a, b) => (a.createdAt?.getTime() ?? 0) - (b.createdAt?.getTime() ?? 0));
  return wave;
}

/** Freeze eligible pool exchanges together before their residual cash claims settle. */
export async function prepareSovereignPublicFloatNovationWave(
  db: Db,
  dueSovereignBonds: readonly Bond[],
  maturityPlans: ReadonlyMap<string, SovereignMaturityPlan>,
  wave: SovereignMaturityWave,
  turn: number,
  now: Date
): Promise<Map<string, NonNullable<Bond["sovereignMaturityClaim"]>>> {
  const frozenQuotes = new Map<string, NonNullable<Bond["sovereignMaturityClaim"]>>();
  const candidates: Bond[] = [];
  for (const bond of dueSovereignBonds) {
    const plan = maturityPlans.get(bond._id.toHexString());
    if (!bond.countryId || bond.publicFloat <= 0 || !plan || plan.bankUnits > 0) continue;
    if (wave.waveOwnedBondIds.has(bond._id.toHexString())) continue;
    const claim = bond.sovereignMaturityClaim;
    if (
      claim &&
      (claim.escrowLocal !== 0 ||
        claim.fundingAttemptTurn !== undefined ||
        claim.paid ||
        claim.dueTurn !== bond.maturityTurn ||
        wave.inFlightMaturityClaimIds.has(claim.id) ||
        !claim.publicFloatDisposition)
    )
      continue;
    candidates.push(bond);
  }
  if (candidates.length < 2) return frozenQuotes;
  const writes: AnyBulkWriteOperation<Bond>[] = [];
  const awaitingReadback: Array<{ bond: Bond; claimId: string }> = [];
  for (const bond of candidates) {
    const id = bond._id.toHexString();
    const plan = maturityPlans.get(id)!;
    const freeze = buildSovereignMaturityQuoteFreeze({
      bond,
      dueTurn: bond.maturityTurn,
      currencyCode: plan.currencyCode,
      treasuryLocalPerAnchor: plan.treasuryValuation.anchorRate,
      nonBankRepaymentLocal: plan.nonBankRepaymentLocal,
      holderLegs: plan.holderLegs,
      now,
    });
    if (!freeze) continue;
    const { claim, filter } = freeze;
    if (claim.publicFloatDisposition) {
      frozenQuotes.set(id, claim);
      continue;
    }
    const disposition = sovereignPublicFloatDispositionForWave(bond, claim, turn, now, wave);
    writes.push({
      updateOne: filter
        ? {
            filter,
            update: {
              $set: {
                sovereignMaturityClaim: { ...claim, publicFloatDisposition: disposition },
                updatedAt: now,
              },
            },
          }
        : {
            filter: {
              _id: bond._id,
              "sovereignMaturityClaim.id": claim.id,
              "sovereignMaturityClaim.publicFloatDisposition": { $exists: false },
            },
            update: {
              $set: {
                "sovereignMaturityClaim.publicFloatDisposition": disposition,
                updatedAt: now,
              },
            },
          },
    });
    awaitingReadback.push({ bond, claimId: claim.id });
  }
  if (writes.length) {
    await bondsCollection(db).bulkWrite(writes);
    const rows = await bondsCollection(db)
      .find(
        { _id: { $in: awaitingReadback.map(({ bond }) => bond._id) } },
        { projection: { sovereignMaturityClaim: 1 } }
      )
      .toArray();
    const claimsByBondId = new Map(
      rows.map((row) => [row._id.toHexString(), row.sovereignMaturityClaim])
    );
    for (const { bond, claimId } of awaitingReadback) {
      const id = bond._id.toHexString();
      const claim = claimsByBondId.get(id);
      if (!claim || claim.id !== claimId || claim.dueTurn !== bond.maturityTurn)
        throw new Error("Sovereign maturity quote changed after it was frozen");
      // A concurrent quote-only freeze can be resumed by the per-bond settlement.
      if (claim.publicFloatDisposition) frozenQuotes.set(id, claim);
    }
  }
  const prepared = candidates.flatMap((bond) => {
    const claim = frozenQuotes.get(bond._id.toHexString());
    return claim ? [{ bond, claim }] : [];
  });
  const orderByBondId = new Map(
    dueSovereignBonds.map((bond, index) => [bond._id.toHexString(), index])
  );
  prepared.sort(
    (a, b) =>
      (orderByBondId.get(a.bond._id.toHexString()) ?? 0) -
      (orderByBondId.get(b.bond._id.toHexString()) ?? 0)
  );
  const verified = await batchSovereignPublicFloatNovations(db, prepared, turn);
  wave.verifiedAppliedNovationIds = verified;
  for (const id of verified) {
    const claim = frozenQuotes.get(id)!;
    const disposition = claim.publicFloatDisposition;
    if (disposition?.mode === "novation")
      frozenQuotes.set(id, {
        ...claim,
        publicFloatDisposition: { ...disposition, status: "applied" },
      });
  }
  return frozenQuotes;
}

/** Receipt key of a country's funding or payout move for one settlement turn. */
export function sovereignMaturityWaveKey(
  countryId: string,
  turn: number,
  leg: "fund" | "payout"
): string {
  return `sovereign-maturity-wave:${countryId}:${turn}:${leg}`;
}

/**
 * A frozen claim that already asked for more spendable cash than its Treasury
 * held when the phase started, and that has no refunding headroom left, cannot
 * settle this turn. Skipping it is the same outcome as the guarded funding
 * debit refusing it, without re-reading the budget, the quote and the receipts
 * on every turn the bond stays overdue.
 *
 * Never skipped: a claim that could still roll its pool float over (the
 * rollover can pay a zero cash residual), a claim the Treasury can still
 * refinance with a refunding issue, a paid claim whose payout is still
 * being published, an unfinished novation, and a claim with a half-applied
 * funding or payout receipt. Those must reach the code that resumes them.
 */
export function isUnfundableOverdueMaturity(
  bond: Bond,
  bondCurrency: string,
  wave: SovereignMaturityWave,
  poolCashPerFace: number
): boolean {
  const claim = bond.sovereignMaturityClaim;
  if (!claim || !bond.countryId) return false;
  const disposition = claim.publicFloatDisposition;
  const requiredCashLocal =
    disposition?.mode === "novation" ? (disposition.residualAmountLocal ?? 0) : claim.amountLocal;
  const remainingCashLocal = requiredCashLocal - (claim.escrowLocal ?? 0);
  const couldRollOver =
    !claim.forcedRollover &&
    claim.escrowLocal === 0 &&
    claim.fundingAttemptTurn === undefined &&
    (bond.restructureHaircutPercent ?? 0) === 0 &&
    bond.publicFloat > 0 &&
    (disposition?.mode !== "novation" || disposition.status === "applied") &&
    claim.holderLegs.some(
      (leg) => leg.collection === "bondMarketPools" && String(leg.filter._id) === bondCurrency
    );
  // A Treasury short of cash refinances the gap with a refunding issue in the
  // bond phase, so a claim is only out of reach once its refunding cap (the
  // face it retires) is spent.
  const couldRefund =
    (claim.refundedFaceLocal ?? 0) + BOND_UNIT_FACE_VALUE * poolCashPerFace <=
    Math.max(0, bond.totalIssued);
  const inFlight =
    claim.paid === true ||
    wave.inFlightMaturityClaimIds.has(claim.id) ||
    (disposition?.mode === "novation" && disposition.status !== "applied");
  const phaseStartCash = wave.phaseStartTreasuryCash.get(getNationalBudgetId(bond.countryId));
  return (
    !couldRollOver &&
    !couldRefund &&
    !inFlight &&
    Number.isFinite(remainingCashLocal) &&
    remainingCashLocal > 0 &&
    phaseStartCash !== undefined &&
    phaseStartCash < remainingCashLocal
  );
}

/**
 * Plan every due maturity first, so the payees of the whole wave can be read
 * once per holder kind. A retry pays the frozen quote, not today's snapshot, so
 * its payees are part of the same wave-wide read.
 */
export function planSovereignMaturityWave<
  Plan extends { holderLegs: readonly SovereignMaturityCashLeg[] },
>(
  dueSovereignBonds: readonly Bond[],
  build: (bond: Bond) => Plan | null
): { maturityPlans: Map<string, Plan>; waveLegs: Array<readonly SovereignMaturityCashLeg[]> } {
  const maturityPlans = new Map<string, Plan>();
  const waveLegs: Array<readonly SovereignMaturityCashLeg[]> = [];
  for (const bond of dueSovereignBonds) {
    const plan = build(bond);
    if (!plan) continue;
    maturityPlans.set(bond._id.toHexString(), plan);
    waveLegs.push(plan.holderLegs);
    const frozenLegs = bond.sovereignMaturityClaim?.holderLegs;
    if (frozenLegs?.length) waveLegs.push(frozenLegs);
  }
  return { maturityPlans, waveLegs };
}

/** One Treasury's maturing sovereign bonds, settled as one journaled move. */
export interface SovereignMaturityWaveCountry {
  countryId: string;
  budgetId: string;
  currencyCode: CurrencyCode;
  localPerAnchor: number;
  bankClaimReserveLocal?: number;
  resetTarget?: ResetTreasuryCashTarget;
  /** Due bonds in bond-phase order, with the plan built for each. */
  bonds: Array<{ bond: Bond; plan: SovereignMaturityPlan }>;
}

type MaturityClaim = NonNullable<Bond["sovereignMaturityClaim"]>;

function appliedNovation(claim: MaturityClaim | undefined) {
  const disposition = claim?.publicFloatDisposition;
  return disposition?.mode === "novation" && disposition.status === "applied"
    ? disposition
    : undefined;
}

function maturityCashLocal(claim: MaturityClaim): number {
  return appliedNovation(claim)?.residualAmountLocal ?? claim.amountLocal;
}

export function isCashSovereignMaturityDisposition(
  disposition: MaturityClaim["publicFloatDisposition"]
): boolean {
  return disposition?.mode === "novation"
    ? disposition.status === "applied" &&
        Number.isFinite(disposition.residualAmountLocal) &&
        disposition.residualAmountLocal! >= 0
    : disposition?.status === "refused" && disposition.acceptedUnits === 0;
}

/**
 * The disposition a bond with no pool float freezes: cash, nothing accepted.
 * `planPublicFloatNovation` refuses `no_source_units` before it ever looks at
 * pool appetite, so this needs no reads and matches the per-bond freeze.
 */
export function noPublicFloatMaturityDisposition(currencyCode: CurrencyCode): {
  mode: "cash";
  status: "refused";
  acceptedUnits: 0;
  refusal: string;
} {
  return refusedPublicFloatDisposition(
    planPublicFloatNovation({
      sourceUnits: 0,
      sourceCurrency: currencyCode,
      replacementCurrency: currencyCode,
      sourceFacePerUnitLocal: BOND_UNIT_FACE_VALUE,
      replacementPricePerUnitLocal: BOND_UNIT_FACE_VALUE,
      appetite: undefined,
      maturityTurns: 0,
    }),
    true
  );
}

/** Admit frozen cash quotes whose remaining funding and custody can settle together. */
export function sovereignMaturityWaveIneligibility(
  bond: Bond,
  plan: SovereignMaturityPlan,
  wave: SovereignMaturityWave,
  budgetId: string,
  waveTotal?: number,
  allowFrozenPoolCash = false
): string | undefined {
  if (!bond.countryId) return "no-country";
  if (!Number.isSafeInteger(bond.maturityTurn)) return "due-turn";
  if (plan.bankUnits > 0) return "bank-lots";
  if (
    wave.budgetsWithBankClaims.has(budgetId) &&
    (waveTotal === undefined ||
      (wave.phaseStartTreasuryCash.get(budgetId) ?? 0) <
        waveTotal + (wave.openBankClaimsLocal?.get(budgetId) ?? Number.POSITIVE_INFINITY))
  )
    return "bank-claims";
  if (wave.waveOwnedBondIds.has(bond._id.toHexString())) return "wave-receipt-in-flight";
  const claim = bond.sovereignMaturityClaim;
  const novation = appliedNovation(claim);
  if (bond.publicFloat > 0 && !novation) {
    const budget = wave.budgetById.get(budgetId);
    if (
      !allowFrozenPoolCash ||
      budget?.countryId !== bond.countryId ||
      resolveCountryCurrencyCode(budget) !== plan.currencyCode ||
      claim?.publicFloatDisposition?.mode !== "cash" ||
      claim.sourcePublicFloat !== bond.publicFloat ||
      claim.treasuryLocalPerAnchor !== plan.treasuryValuation.anchorRate ||
      ![claim.holderLegs, plan.holderLegs].every((legs) =>
        legs.some(
          (leg) => leg.collection === "bondMarketPools" && leg.filter._id === plan.currencyCode
        )
      )
    )
      return "public-float";
  }
  if (
    novation &&
    (novation.budgetId !== budgetId ||
      novation.budgetCountryId !== wave.budgetById.get(budgetId)?.countryId ||
      novation.budgetCurrencyCode !== (wave.budgetById.get(budgetId)?.currencyCode ?? null))
  )
    return "novation-budget";
  if (claim) {
    const claimId = `sovereign-maturity:${bond._id.toHexString()}:${bond.maturityTurn}`;
    if (claim.id !== claimId) return "claim-id";
    if (claim.dueTurn !== bond.maturityTurn) return "claim-due-turn";
    if (claim.currencyCode !== plan.currencyCode) return "claim-currency";
    if (novation && claim.treasuryLocalPerAnchor !== plan.treasuryValuation.anchorRate)
      return "novation-valuation";
    if (claim.amountLocal !== plan.nonBankRepaymentLocal) return "claim-amount";
    if (claim.escrowLocal !== 0) return "claim-funded";
    if (claim.fundingAttemptTurn !== undefined) return "claim-funding-attempt";
    if (claim.paid === true) return "claim-paid";
    if (claim.forcedRollover) return "forced-rollover";
    if (!isCashSovereignMaturityDisposition(claim.publicFloatDisposition))
      return "public-float-disposition";
    if (wave.inFlightMaturityClaimIds.has(claim.id)) return "receipt-in-flight";
  }
  const cashAtStart = wave.phaseStartTreasuryCash.get(budgetId);
  if (cashAtStart === undefined) return "treasury-cash-unknown";
  if (!(plan.nonBankRepaymentLocal >= 0) || !Number.isFinite(plan.nonBankRepaymentLocal))
    return "amount-not-finite";
  if (cashAtStart < (claim ? maturityCashLocal(claim) : plan.nonBankRepaymentLocal))
    return "treasury-short";
  // The per-bond freezer throws on these; keep that failure on the per-bond path.
  if (
    !(plan.treasuryValuation.anchorRate > 0) ||
    !Number.isFinite(plan.treasuryValuation.anchorRate)
  )
    return "valuation-not-finite";
  if (plan.holderLegs.some((leg) => !Number.isFinite(leg.amount) || leg.amount < 0))
    return "holder-leg-amount";
  if (bond.currencyCode && bond.currencyCode !== plan.currencyCode) return "bond-currency";
  return undefined;
}

/**
 * Split funded plain-cash bonds into country waves and leave unsupported
 * claims on the per-bond path. Bonds owned by an interrupted wave stay out of
 * both lists so only their original receipt can finish them.
 */
export function planSovereignMaturityCountryWaves(
  dueSovereignBonds: readonly Bond[],
  maturityPlans: ReadonlyMap<string, SovereignMaturityPlan>,
  wave: SovereignMaturityWave
): { waves: SovereignMaturityWaveCountry[]; perBond: Bond[] } {
  // Paying a pool early can change which other issuer it can refinance.
  // Only include refused exchanges if every due bond using that currency
  // can settle from opening cash. Keep recovery and shortfalls in their
  // original order, even when two countries share one pool.
  const pools = new Set<CurrencyCode>();
  if (!wave.partialWaveReceipts.size && !wave.waveOwnedBondIds.size) {
    for (const bond of dueSovereignBonds) {
      const plan = maturityPlans.get(bond._id.toHexString());
      if (
        !plan ||
        !bond.countryId ||
        (bond.currencyCode && bond.currencyCode !== plan.currencyCode)
      ) {
        pools.clear();
        break;
      }
      if (
        bond.publicFloat > 0 &&
        bond.sovereignMaturityClaim?.publicFloatDisposition?.mode === "cash"
      )
        pools.add(plan.currencyCode);
    }
  }
  const proposed = groupCountryWaves(dueSovereignBonds, maturityPlans, wave, pools);
  if (!pools.size) return proposed;
  const count = pools.size;
  for (const bond of proposed.perBond)
    pools.delete(maturityPlans.get(bond._id.toHexString())!.currencyCode);
  for (const country of proposed.waves)
    if (wave.budgetsWithBankClaims.has(country.budgetId)) pools.delete(country.currencyCode);
  return count === pools.size
    ? proposed
    : groupCountryWaves(dueSovereignBonds, maturityPlans, wave, pools);
}

function groupCountryWaves(
  dueSovereignBonds: readonly Bond[],
  maturityPlans: ReadonlyMap<string, SovereignMaturityPlan>,
  wave: SovereignMaturityWave,
  pools: ReadonlySet<CurrencyCode>
): { waves: SovereignMaturityWaveCountry[]; perBond: Bond[] } {
  const byCountry = new Map<string, Array<{ bond: Bond; plan: SovereignMaturityPlan }>>();
  for (const bond of dueSovereignBonds) {
    if (!bond.countryId) continue;
    const plan = maturityPlans.get(bond._id.toHexString());
    if (!plan) continue;
    if (wave.waveOwnedBondIds.has(bond._id.toHexString())) continue;
    const group = byCountry.get(bond.countryId);
    if (group) group.push({ bond, plan });
    else byCountry.set(bond.countryId, [{ bond, plan }]);
  }
  const waves: SovereignMaturityWaveCountry[] = [];
  const perBond: Bond[] = [];
  for (const [countryId, group] of byCountry) {
    const budgetId = getNationalBudgetId(countryId as CountryId);
    const currencyCode = group[0]!.plan.currencyCode;
    const localPerAnchor = group[0]!.plan.treasuryValuation.anchorRate;
    const cashAtStart = wave.phaseStartTreasuryCash.get(budgetId);
    const bankClaimReserveLocal = wave.budgetsWithBankClaims.has(budgetId)
      ? (wave.openBankClaimsLocal?.get(budgetId) ?? Number.POSITIVE_INFINITY)
      : 0;
    const eligible: typeof group = [];
    let waveTotal = 0;
    let reachedCashLimit = false;
    for (const row of group) {
      const { bond, plan } = row;
      const amount = bond.sovereignMaturityClaim
        ? maturityCashLocal(bond.sovereignMaturityClaim)
        : plan.nonBankRepaymentLocal;
      const next = waveTotal + amount;
      const reason = sovereignMaturityWaveIneligibility(
        bond,
        plan,
        wave,
        budgetId,
        0,
        pools.has(currencyCode)
      );
      if (reason === "bank-claims" || reason === "treasury-short") reachedCashLimit = true;
      if (
        reachedCashLimit ||
        reason ||
        plan.currencyCode !== currencyCode ||
        plan.treasuryValuation.anchorRate !== localPerAnchor
      ) {
        perBond.push(bond);
        continue;
      }
      if (cashAtStart === undefined || cashAtStart < next + bankClaimReserveLocal) {
        reachedCashLimit = true;
        perBond.push(bond);
        continue;
      }
      eligible.push(row);
      waveTotal = next;
    }
    if (!eligible.length) continue;
    const resetTarget = wave.resetTreasuryTargets?.get(countryId);
    waves.push({
      countryId,
      budgetId,
      currencyCode,
      localPerAnchor,
      bonds: eligible,
      bankClaimReserveLocal,
      ...(resetTarget ? { resetTarget } : {}),
    });
  }
  return { waves, perBond };
}

/**
 * One Treasury debit funds every bond in the wave: the summed principal leaves
 * Treasury cash once and lands in each bond's own immutable claim escrow. One
 * projection keeps the signed fiscal position in step, as the per-bond funding
 * moved it once per bond.
 */
export function sovereignMaturityWaveFundingTransition(input: {
  wave: SovereignMaturityWaveCountry;
  turn: number;
  now: Date;
}): BankingTransition {
  const { wave, turn } = input;
  const valuation = { currencyCode: wave.currencyCode, localPerAnchor: wave.localPerAnchor };
  const claims = input.wave.bonds.map(({ bond }) => {
    const claim = bond.sovereignMaturityClaim;
    if (!claim) throw new Error("Sovereign maturity wave requires a frozen due quote");
    return { bond, claim };
  });
  const totalLocal = claims.reduce((sum, row) => sum + maturityCashLocal(row.claim), 0);
  const novation = claims
    .map(({ claim }) => appliedNovation(claim))
    .find((candidate) => candidate !== undefined);
  const budgetIdentity = novation
    ? {
        countryId: novation.budgetCountryId,
        currencyCode: novation.budgetCurrencyCode ?? { $exists: false },
      }
    : {};
  return {
    key: sovereignMaturityWaveKey(wave.countryId, turn, "fund"),
    kind: "sovereign_maturity_funding",
    turn,
    currency: wave.currencyCode,
    legs: [
      {
        kind: "debit",
        amount: totalLocal,
        valuation,
        collection: wave.resetTarget ? wave.resetTarget.collection : "federalBudget",
        filter: wave.resetTarget
          ? {
              ...wave.resetTarget.filter,
              cash: { $gte: totalLocal + (wave.bankClaimReserveLocal ?? 0) },
            }
          : {
              _id: wave.budgetId,
              ...budgetIdentity,
              treasuryCashLocal: { $gte: totalLocal + (wave.bankClaimReserveLocal ?? 0) },
            },
        path: wave.resetTarget ? wave.resetTarget.path : "treasuryCashLocal",
        note: "Fund the whole sovereign maturity wave from Treasury cash",
      },
      ...claims.map(({ bond, claim }) => ({
        kind: "credit" as const,
        amount: maturityCashLocal(claim),
        valuation,
        collection: "bonds",
        filter: {
          _id: bond._id,
          "sovereignMaturityClaim.id": claim.id,
          "sovereignMaturityClaim.escrowLocal": claim.escrowLocal,
          ...novationIdentity(claim),
        },
        path: "sovereignMaturityClaim.escrowLocal",
        note: "Hold funded sovereign maturity cash in its immutable bond claim",
      })),
    ],
    projections: [
      {
        collection: "federalBudget",
        filter: { _id: wave.budgetId },
        update: { $inc: { treasuryBalance: -totalLocal } },
        note: "Record funded sovereign principal payment in signed fiscal position",
      },
      ...treasuryPaymentWitness({
        key: sovereignMaturityWaveKey(wave.countryId, turn, "fund"),
        country: wave.countryId,
        currency: wave.currencyCode,
        amount: totalLocal,
        rate: wave.localPerAnchor,
        turn,
        signedPositionOwned: true,
        txType: "gov_bond_maturity_payment",
        now: input.now,
      }),
    ],
    event: {
      kind: "monetary.executed",
      command: "turn.sovereign.maturity.waveFund",
      subjectType: "government",
      subjectId: wave.countryId,
      amount: totalLocal,
      meta: { bonds: claims.length },
    },
  };
}

/**
 * One credit per payee for the whole wave, the same amounts summed across that
 * payee's bonds, behind one escrow debit and one retirement per bond. The debit
 * legs stay per bond because each has its own frozen claim guard, and they are
 * independent targets, so the journal delivers them in one batch.
 */
export function sovereignMaturityWavePayoutTransition(input: {
  wave: SovereignMaturityWaveCountry;
  turn: number;
  now: Date;
  /** Index of this bond chunk's receipt within the country wave. */
  chunk: number;
  /** The payout legs `buildSovereignMaturityPayoutLegs` produced for each bond. */
  payoutLegsByBond: ReadonlyMap<string, readonly TransitionLeg[]>;
  /** The debt each bond retires, from `sovereignMaturityRetirementFigures`. */
  figuresByBond: ReadonlyMap<string, SovereignMaturityRetirementFigures>;
}): BankingTransition {
  const { wave, turn, now } = input;
  const debits: TransitionLeg[] = [];
  const credits = new Map<string, TransitionLeg>();
  const poolWitnesses: TransitionProjection[] = [];
  let totalLocal = 0;
  for (const { bond, plan } of wave.bonds) {
    const claim = bond.sovereignMaturityClaim!;
    const novation = appliedNovation(claim);
    const residual = maturityCashLocal(claim);
    const poolReduction = novation
      ? novation.acceptedUnits * BOND_UNIT_FACE_VALUE * frozenClaimPoolCashPerFace(claim)
      : 0;
    let originalPoolCreditReduced = false;
    const paidPoolLegs: SovereignMaturityCashLeg[] = [];
    for (const source of input.payoutLegsByBond.get(bond._id.toHexString()) ?? []) {
      let leg = source;
      if (novation && source.kind === "debit") {
        leg = {
          ...source,
          amount: residual,
          filter: {
            ...source.filter,
            "sovereignMaturityClaim.escrowLocal": { $gte: residual },
            ...novationIdentity(claim),
          },
        };
      } else if (
        novation &&
        !originalPoolCreditReduced &&
        source.collection === "bondMarketPools" &&
        String(source.filter?._id) === claim.currencyCode &&
        claim.holderLegs.some(
          (holder) =>
            holder.collection === source.collection &&
            String(holder.filter._id) === claim.currencyCode &&
            holder.note === source.note &&
            holder.amount === source.amount
        )
      ) {
        leg = { ...source, amount: Math.max(0, source.amount - poolReduction) };
        originalPoolCreditReduced = true;
      }
      if (leg.amount === 0) continue;
      if (
        leg.collection === "bondMarketPools" &&
        leg.kind === "credit" &&
        leg.valuation &&
        leg.path
      ) {
        paidPoolLegs.push({
          collection: leg.collection,
          filter: leg.filter!,
          path: leg.path,
          amount: leg.amount,
          currencyCode: leg.valuation.currencyCode as CurrencyCode,
          localPerAnchor: leg.valuation.localPerAnchor,
          note: leg.note,
        });
      }
      if (leg.kind === "debit") {
        debits.push(leg);
        totalLocal += leg.amount;
        continue;
      }
      // The same payee can hold several of the country's bonds, and the per-bond
      // path credited it once per bond. One summed credit leaves the same cash
      // behind, so only the leg count changes. Different valuations stay apart:
      // their amounts are in different currencies and cannot be added.
      const id = leg.filter?._id;
      const key = [
        leg.collection,
        id instanceof ObjectId ? id.toHexString() : String(id),
        leg.path,
        leg.valuation?.currencyCode,
        leg.valuation?.localPerAnchor,
      ].join("\u0000");
      const existing = credits.get(key);
      if (existing) {
        existing.amount += leg.amount;
        continue;
      }
      credits.set(key, { ...leg, filter: { ...leg.filter } });
    }
    poolWitnesses.push(
      ...sovereignPoolMaturityWitness(
        `${claim.id}:payout`,
        turn,
        now,
        paidPoolLegs,
        plan.holderLegs
      )
    );
  }
  const budgetInc: Record<string, number> = {};
  const retirements: TransitionProjection[] = [];
  for (const { bond } of wave.bonds) {
    const claim = bond.sovereignMaturityClaim;
    const figures = input.figuresByBond.get(bond._id.toHexString());
    if (!claim || !figures)
      throw new Error("Sovereign maturity wave payout requires a frozen due quote");
    for (const [path, value] of Object.entries(sovereignMaturityBudgetRetirementInc(figures)))
      budgetInc[path] = (budgetInc[path] ?? 0) + value;
    retirements.push(
      sovereignMaturityBondRetireProjection({
        bond,
        quote: claim,
        claimId: claim.id,
        dueTurn: bond.maturityTurn,
        sourceCountryId: wave.countryId,
        figures,
        frozenSourceIdentity: novationIdentity(claim),
        turn,
        now,
      })
    );
  }
  return {
    key: `${sovereignMaturityWaveKey(wave.countryId, turn, "payout")}:${input.chunk}`,
    kind: "sovereign_maturity_payout",
    turn,
    currency: wave.currencyCode,
    batchIndependentDebits: true,
    legs: [...debits, ...credits.values()],
    projections: [
      {
        collection: "federalBudget",
        filter: { _id: wave.budgetId },
        update: { $inc: budgetInc, $set: { updatedAt: now } },
        note: "Retire matured sovereign debt after funded payouts",
      },
      ...poolWitnesses,
      ...retirements,
    ],
    event: {
      kind: "monetary.executed",
      command: "turn.sovereign.maturity.wavePayout",
      subjectType: "government",
      subjectId: wave.countryId,
      amount: totalLocal,
      meta: { bonds: wave.bonds.length },
    },
  };
}

function novationIdentity(claim: MaturityClaim): Record<string, unknown> {
  const disposition = appliedNovation(claim);
  if (!disposition) return {};
  return {
    issuerName: disposition.sourceIssuerName,
    corporationId: disposition.sourceCorporationId,
    couponRate: disposition.sourceCouponRate,
    totalIssued: disposition.sourceTotalIssued - disposition.acceptedUnits * BOND_UNIT_FACE_VALUE,
    publicFloat: claim.sourcePublicFloat - disposition.acceptedUnits,
    ...(disposition.sourceCurrencyCode === null
      ? { currencyCode: { $exists: false } }
      : { currencyCode: disposition.sourceCurrencyCode }),
    restructureHaircutPercent: disposition.sourceRestructureHaircutPercent,
    "sovereignMaturityClaim.publicFloatDisposition.status": "applied",
  };
}
