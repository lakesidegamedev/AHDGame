/**
 * One sovereign bond's funded maturity, end to end: freeze its due-turn quote,
 * settle any bank sovereign claim standing on the same Treasury, then fund and
 * pay the bond's non-bank holders from that Treasury.
 *
 * This is the per-bond shell. It is the path for every maturity a country wave
 * cannot express as one move, and the reference the wave must reproduce: same
 * Treasury debit, same amount per payee, same bond fields, same ledger rows.
 */
import { ObjectId, type Db } from "mongodb";
import type { Bond } from "@/lib/db/types/bond";
import type { FederalBudget } from "@/lib/db/types/budget";
import { BOND_UNIT_FACE_VALUE } from "@/lib/db/types/bond";
import type { CurrencyCode } from "@/lib/constants/currencies";
import type { PartialTxEntry } from "@/lib/turn/bondTurnLedger";
import {
  addBankMaturityClaims,
  ensureClaimEscrowSlot,
  maturityPassEscrowFunding,
  settleBankSovereignClaims,
} from "@/lib/banking/bankSovereignClaims";
import { resumeSettlement, settleTransition } from "@/lib/banking/settlementJournal";
import {
  freezeFundedSovereignBondMaturityQuote,
  marketSovereignRolloverCoupon,
  settleFundedSovereignBondMaturity,
} from "@/lib/bonds/sovereign";
import {
  recoverBankSovereignRefundingReceipts,
  refundSovereignMaturityShortfall,
} from "@/lib/bonds/sovereignMaturityRefunding";
import type { CountryId } from "@/lib/constants/countries";
import type { BankSovereignClaim } from "@/lib/db/types/budget";
import type { SovereignMaturityLiveTargets } from "@/lib/bonds/sovereignMaturityPayoutTargets";
import type {
  SovereignMaturityPlan,
  SovereignMaturityWave,
} from "@/lib/bonds/sovereignMaturityWave";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { resetNationalTreasuriesCollection } from "@/lib/db/repositories/resetNationalTreasuries";
import type { ResetNationalTreasurySnapshot } from "@/lib/resetFinance/rules/treasurySnapshot";
import {
  loadResetTreasuryCashTargets,
  type ResetTreasuryCashTarget,
} from "@/lib/resetFinance/treasuryTarget";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { bankMoneyMovesCollection } from "@/lib/db/repositories/bankMoneyMoves";

type ClaimBudget = Pick<
  FederalBudget,
  "_id" | "countryId" | "bankSovereignClaims" | "treasuryCashLocal" | "treasuryBalance"
>;

type PrefetchedBondDoc = Pick<
  Bond,
  "_id" | "sovereignMaturityClaim" | "matured" | "restructureHaircutPercent"
>;

type PrefetchedBankEscrowDoc = {
  _id: ObjectId;
  bankSovereignEscrows?: Record<string, { amountLocal?: number }>;
};

const CLAIM_BUDGET_PROJECTION = {
  _id: 1,
  countryId: 1,
  bankSovereignClaims: 1,
  treasuryCashLocal: 1,
  treasuryBalance: 1,
} as const;

/** Per-country read cache reused across one country's sequential remaining bonds. */
export interface SovereignCountryMaturityPrefetch {
  budget?: ClaimBudget | null;
  cashStale?: boolean;
  resetCash?: number | null;
  bondsById?: Map<string, PrefetchedBondDoc>;
  banksById?: Map<string, PrefetchedBankEscrowDoc>;
  prefetchedClaimIds?: Set<string>;
}

export async function prefetchSovereignCountryMaturityState(
  db: Db,
  input: {
    budgetId: string;
    bonds: readonly Bond[];
    resetTarget?: ResetTreasuryCashTarget;
  }
): Promise<SovereignCountryMaturityPrefetch> {
  const budget = await federalBudgetCollection(db).findOne(
    { _id: input.budgetId },
    { projection: CLAIM_BUDGET_PROJECTION }
  );
  const bondIdSet = new Set(input.bonds.map((bond) => bond._id.toHexString()));
  const dueClaims = (budget?.bankSovereignClaims ?? []).filter(
    (claim) =>
      claim.kind === "maturity" && claim.bondId !== undefined && bondIdSet.has(claim.bondId)
  );
  if (dueClaims.length === 0) return { budget };

  const dueBondIds = [...new Set(dueClaims.map((claim) => claim.bondId))].map(
    (id) => new ObjectId(id)
  );
  const bankIds = [
    ...new Set(dueClaims.filter((c) => ObjectId.isValid(c.bankId)).map((c) => c.bankId)),
  ];
  const escrowProjection = Object.fromEntries(
    dueClaims.map((claim) => [`bankSovereignEscrows.${claim.id}`, 1])
  );
  const [bondRows, bankRows, resetRow] = await Promise.all([
    bondsCollection(db)
      .find(
        { _id: { $in: dueBondIds } },
        { projection: { sovereignMaturityClaim: 1, matured: 1, restructureHaircutPercent: 1 } }
      )
      .toArray(),
    bankIds.length > 0
      ? corporationsCollection<PrefetchedBankEscrowDoc>(db)
          .find(
            { _id: { $in: bankIds.map((id) => new ObjectId(id)) } },
            { projection: escrowProjection }
          )
          .toArray()
      : Promise.resolve([]),
    input.resetTarget
      ? resetNationalTreasuriesCollection<ResetNationalTreasurySnapshot>(db).findOne(
          input.resetTarget.filter,
          { projection: { cash: 1 } }
        )
      : Promise.resolve(null),
  ]);
  return {
    budget,
    cashStale: false,
    ...(input.resetTarget ? { resetCash: resetRow?.cash ?? 0 } : {}),
    bondsById: new Map(bondRows.map((row) => [row._id.toHexString(), row])),
    banksById: new Map(bankRows.map((row) => [String(row._id), row])),
    prefetchedClaimIds: new Set(dueClaims.map((claim) => claim.id)),
  };
}

export interface SovereignBondMaturitySettlementInput {
  db: Db;
  bond: Bond;
  plan: SovereignMaturityPlan;
  turn: number;
  now: Date;
  countryId: string;
  budgetId: string;
  bondCcy: CurrencyCode;
  /** Treasuries that already hold bank sovereign claims, cleared as they pay out. */
  budgetsWithBankClaims: Set<string>;
  /** Payee existence for the whole maturity wave, so this bond need not read it. */
  liveTargets?: SovereignMaturityLiveTargets;
  maturityWave?: SovereignMaturityWave;
  countryPrefetch?: SovereignCountryMaturityPrefetch;
  frozenQuote?: NonNullable<Bond["sovereignMaturityClaim"]>;
  /** `sovereignRolloverConsolidationEnabled` for this turn. */
  consolidateRollover?: boolean;
}

/**
 * Settle one funded sovereign maturity. The caller has already locked the
 * bond, its Treasury and its holder targets. Returns the bond's ledger rows, or
 * null when the maturity did not settle this turn.
 */
export async function settleSovereignBondMaturityBond(
  input: SovereignBondMaturitySettlementInput
): Promise<PartialTxEntry[] | null> {
  const {
    db,
    bond,
    plan,
    turn,
    now,
    countryId,
    budgetId,
    bondCcy,
    budgetsWithBankClaims,
    countryPrefetch,
  } = input;
  const { treasuryValuation, bankUnits, nonBankRepaymentLocal, holderLegs, maturityEntries } = plan;
  // Lock the bond-owned due quote before creating or paying bank claims.
  // A short Treasury can leave those claims pending across turns, so the
  // holder snapshot must already be immutable during that interval.
  const frozenQuote =
    input.frozenQuote ??
    (await freezeFundedSovereignBondMaturityQuote(db, {
      bond,
      dueTurn: bond.maturityTurn,
      currencyCode: bondCcy,
      treasuryLocalPerAnchor: treasuryValuation.anchorRate,
      nonBankRepaymentLocal,
      holderLegs,
      now,
    }));
  if (!frozenQuote) return null;
  if (
    input.frozenQuote &&
    (frozenQuote.id !== `sovereign-maturity:${bond._id.toHexString()}:${bond.maturityTurn}` ||
      frozenQuote.dueTurn !== bond.maturityTurn)
  )
    throw new Error("Sovereign maturity quote changed after it was frozen");

  const newClaims = await addBankMaturityClaims(db, {
    budgetId,
    countryId: countryId,
    currencyCode: bondCcy,
    turn,
    bond,
    anchorRate: treasuryValuation.anchorRate,
    treasuryCashLedgerEnabled: true,
    ledgerShadow: true,
  });
  if (newClaims.length > 0 && countryPrefetch) {
    // Only newly pushed claims change the book; cash and existing escrows stay valid.
    if (countryPrefetch.budget) {
      const existing = countryPrefetch.budget.bankSovereignClaims ?? [];
      const existingIds = new Set(existing.map((c) => c.id));
      const appended = newClaims.filter((c) => !existingIds.has(c.id));
      if (appended.length > 0) {
        countryPrefetch.budget = {
          ...countryPrefetch.budget,
          bankSovereignClaims: [...existing, ...appended],
        };
      }
    } else if (countryPrefetch.budget === null) {
      countryPrefetch.budget = undefined;
    }
  }
  const bondIdHex = bond._id.toHexString();
  const resetTarget =
    input.maturityWave?.resetTreasuryTargets?.get(countryId) ??
    (input.maturityWave
      ? undefined
      : (await loadResetTreasuryCashTargets(db, [countryId])).get(countryId));
  if (newClaims.length > 0 || bankUnits > 0 || budgetsWithBankClaims.has(budgetId)) {
    const claimId = `sovereign-maturity:${bondIdHex}:${bond.maturityTurn}`;
    const bankRefundingPrefix = `sovereign-refunding:${claimId}:bank:`;
    const prefetchedUnfinished = input.maturityWave?.unfinishedReceiptsByClaim.get(claimId);
    if (
      !(await recoverBankSovereignRefundingReceipts(
        db,
        claimId,
        input.maturityWave ? (prefetchedUnfinished ?? []) : undefined
      ))
    )
      return null;
    if (prefetchedUnfinished?.some((row) => row._id.startsWith(bankRefundingPrefix))) {
      const remaining = prefetchedUnfinished.filter(
        (row) => !row._id.startsWith(bankRefundingPrefix)
      );
      if (remaining.length > 0)
        input.maturityWave!.unfinishedReceiptsByClaim.set(claimId, remaining);
      else input.maturityWave!.unfinishedReceiptsByClaim.delete(claimId);
    }
    let budgetWithClaims: ClaimBudget | null;
    if (countryPrefetch && countryPrefetch.budget !== undefined) {
      budgetWithClaims = countryPrefetch.budget;
    } else {
      budgetWithClaims = await federalBudgetCollection(db).findOne(
        { _id: budgetId },
        { projection: CLAIM_BUDGET_PROJECTION }
      );
      if (countryPrefetch) {
        countryPrefetch.budget = budgetWithClaims;
        countryPrefetch.cashStale = false;
      }
    }
    const book = budgetWithClaims?.bankSovereignClaims ?? [];
    const dueClaims = book.filter(
      (claim) => claim.kind === "maturity" && claim.bondId === bondIdHex
    );
    if (dueClaims.length > 0) {
      if (countryPrefetch?.cashStale) {
        budgetWithClaims = await federalBudgetCollection(db).findOne(
          { _id: budgetId },
          { projection: CLAIM_BUDGET_PROJECTION }
        );
        countryPrefetch.budget = budgetWithClaims;
        countryPrefetch.cashStale = false;
        countryPrefetch.resetCash = undefined;
      }
      const refinanced = await fundBankMaturityClaims(db, {
        bond,
        dueClaims,
        budget: budgetWithClaims!,
        countryId,
        budgetId,
        bondCcy,
        turn,
        now,
        consolidateRollover: input.consolidateRollover,
        maturityWave: input.maturityWave,
        countryPrefetch,
        resetTarget,
      });
      const paid = await settleBankSovereignClaims(
        db,
        refinanced ?? budgetWithClaims!,
        turn,
        undefined,
        undefined,
        resetTarget
      );
      const paidIds = new Set(paid?.paidClaimIds ?? []);
      if (countryPrefetch && (refinanced || paidIds.size > 0)) {
        if (paidIds.size > 0 && countryPrefetch.budget) {
          countryPrefetch.budget = {
            ...countryPrefetch.budget,
            bankSovereignClaims: (countryPrefetch.budget.bankSovereignClaims ?? []).filter(
              (claim) => !paidIds.has(claim.id)
            ),
          };
        }
        countryPrefetch.cashStale = true;
        countryPrefetch.resetCash = undefined;
        // If unpaid claims stayed in the book, a partial escrow funding may have moved them.
        if (paidIds.size === book.length) {
          for (const id of paidIds) countryPrefetch.prefetchedClaimIds?.delete(id);
        } else {
          countryPrefetch.banksById = undefined;
          countryPrefetch.prefetchedClaimIds = undefined;
        }
      }
      // A claim is only pulled once its payout landed, so the paid ids are
      // the same answer the old per-bond re-read of the whole book gave.
      if (!dueClaims.every((claim) => paidIds.has(claim.id))) return null;
      if (book.every((claim) => paidIds.has(claim.id))) budgetsWithBankClaims.delete(budgetId);
    }
  }
  // Claims returned by this attempt or removed by an earlier completed
  // receipt both represent bank lots already paid from funded Treasury cash.
  void newClaims;

  let fundedSettlement = await settleFundedSovereignBondMaturity(db, {
    bond,
    turn,
    dueTurn: bond.maturityTurn,
    currencyCode: bondCcy,
    treasuryLocalPerAnchor: treasuryValuation.anchorRate,
    nonBankRepaymentLocal,
    holderLegs,
    frozenQuote,
    liveTargets: input.liveTargets,
    maturityWave: input.maturityWave,
    now,
    consolidateRollover: input.consolidateRollover,
  });
  if (
    fundedSettlement?.status === "partial" ||
    (fundedSettlement?.status === "replayed" && fundedSettlement.error)
  )
    fundedSettlement = {
      ...fundedSettlement,
      ...(await resumeSettlement(db, fundedSettlement.key)),
    };
  if (
    !fundedSettlement ||
    (fundedSettlement.status !== "applied" &&
      !(fundedSettlement.status === "replayed" && !fundedSettlement.error))
  )
    return null;

  // Book face and funded cash use different scales after public-float novation.
  const paidLocal = fundedSettlement.cashPaidLocal;
  if (paidLocal === undefined || !Number.isFinite(paidLocal) || paidLocal < 0)
    throw new Error("Completed sovereign maturity is missing its funded cash amount");
  if (countryPrefetch && paidLocal > 0) {
    countryPrefetch.cashStale = true;
    countryPrefetch.resetCash = undefined;
  }

  return [
    ...maturityEntries,
    {
      type: "gov_bond_maturity_payment",
      turn,
      createdAt: now,
      subjectType: "government",
      countryId: countryId,
      amount: -paidLocal,
      currencyCode: bondCcy,
      anchorAmount: -paidLocal / treasuryValuation.anchorRate,
      meta: {
        bondId: bond._id.toHexString(),
        units: paidLocal / BOND_UNIT_FACE_VALUE,
        couponRate: bond.couponRate,
        treasuryCashMovement: false,
        ...treasuryValuation,
      },
    },
  ];
}

/**
 * Bank lots on a matured bond are paid through the claim book, which funds
 * each claim's escrow from Treasury cash and then releases it to the bank.
 * This bond's own maturity pass funds its unpaid bank claims first, so the
 * sweep only has to release them:
 *
 * - The sweep's `funding:<turn>` key may already be spent on a refusal by an
 *   earlier sweep this turn, so the pass funds under its own key.
 * - When Treasury cash is short, the pass sells a refunding issue whose
 *   receipt also carries the escrow funding legs. The proceeds go straight
 *   into the claim escrow; they never sit in Treasury cash where other
 *   outflows could spend them before the claim is funded.
 *
 * Returns the re-read budget when anything moved, so the sweep sees it.
 */
async function fundBankMaturityClaims(
  db: Db,
  input: {
    bond: Bond;
    dueClaims: readonly BankSovereignClaim[];
    budget: ClaimBudget;
    countryId: string;
    budgetId: string;
    bondCcy: CurrencyCode;
    turn: number;
    now: Date;
    consolidateRollover?: boolean;
    maturityWave?: SovereignMaturityWave;
    countryPrefetch?: SovereignCountryMaturityPrefetch;
    resetTarget?: ResetTreasuryCashTarget;
  }
): Promise<ClaimBudget | null> {
  const {
    bond,
    dueClaims,
    budget,
    countryId,
    budgetId,
    bondCcy,
    turn,
    now,
    consolidateRollover,
    countryPrefetch,
  } = input;
  const bondIdHex = bond._id.toHexString();
  const claimId = `sovereign-maturity:${bondIdHex}:${bond.maturityTurn}`;
  const stored = countryPrefetch?.bondsById?.has(bondIdHex)
    ? countryPrefetch.bondsById.get(bondIdHex)
    : await bondsCollection(db).findOne(
        { _id: bond._id },
        { projection: { sovereignMaturityClaim: 1, matured: 1 } }
      );
  const quote = stored?.sovereignMaturityClaim;
  if (!stored || stored.matured || quote?.id !== claimId) return null;
  const alreadyPaid = new Set(quote.paidBankClaimIds ?? []);
  const candidates = dueClaims.filter(
    (claim) =>
      !alreadyPaid.has(claim.id) &&
      claim.treasuryCashLedgerEnabled === true &&
      ObjectId.isValid(claim.bankId)
  );
  if (candidates.length === 0) return null;
  const canReusePrefetchedBanks =
    countryPrefetch?.banksById !== undefined &&
    countryPrefetch.prefetchedClaimIds !== undefined &&
    candidates.every((claim) => countryPrefetch.prefetchedClaimIds!.has(claim.id));
  const banks = canReusePrefetchedBanks
    ? [...new Set(candidates.map((c) => c.bankId))].flatMap((id) => {
        const row = countryPrefetch!.banksById!.get(id);
        return row ? [row] : [];
      })
    : await corporationsCollection<PrefetchedBankEscrowDoc>(db)
        .find(
          {
            _id: { $in: [...new Set(candidates.map((c) => c.bankId))].map((h) => new ObjectId(h)) },
          },
          {
            projection: Object.fromEntries(
              candidates.map((c) => [`bankSovereignEscrows.${c.id}`, 1])
            ),
          }
        )
        .toArray();
  const escrowed = (claim: BankSovereignClaim) =>
    banks.find((row) => String(row._id) === claim.bankId)?.bankSovereignEscrows?.[claim.id]
      ?.amountLocal ?? 0;
  // A missing bank routes its claim to insurance in the sweep; leave it there.
  const unfunded = candidates.filter(
    (claim) =>
      banks.some((row) => String(row._id) === claim.bankId) && escrowed(claim) < claim.amountLocal
  );
  if (unfunded.length === 0) return null;
  // A funding attempt a crash left half-applied is finished first; the sweep
  // resumes it under the same prefix, and opening another would double fund.
  if (input.maturityWave?.partialBankFundingClaimIds) {
    if (unfunded.some((claim) => input.maturityWave!.partialBankFundingClaimIds!.has(claim.id)))
      return null;
  } else {
    const open = await bankMoneyMovesCollection<{ _id: string }>(db).countDocuments({
      $or: unfunded.map((claim) => ({
        _id: { $gte: `${claim.id}:funding:`, $lt: `${claim.id}:funding;` },
      })),
      status: "partial",
    });
    if (open > 0) return null;
  }
  for (const claim of unfunded) await ensureClaimEscrowSlot(db, claim);

  const needLocal = unfunded.reduce((sum, claim) => sum + claim.amountLocal, 0);
  let cash: number;
  if (input.resetTarget) {
    if (countryPrefetch?.resetCash !== undefined && countryPrefetch.resetCash !== null) {
      cash = countryPrefetch.resetCash;
    } else {
      const resetRow = await resetNationalTreasuriesCollection<ResetNationalTreasurySnapshot>(
        db
      ).findOne(input.resetTarget.filter, { projection: { cash: 1 } });
      cash = resetRow?.cash ?? 0;
    }
  } else {
    cash = budget.treasuryCashLocal ?? 0;
  }
  if (cash >= needLocal) {
    for (const claim of unfunded) {
      const transition = maturityPassEscrowFunding(claim, budgetId, turn, input.resetTarget);
      let settled = await settleTransition(db, transition);
      if (settled.status === "partial" || (settled.status === "replayed" && settled.error))
        settled = { ...settled, ...(await resumeSettlement(db, transition.key)) };
      if (settled.status === "partial") {
        input.maturityWave?.partialBankFundingClaimIds?.add(claim.id);
      }
    }
  } else {
    const funding = unfunded.map((claim) =>
      maturityPassEscrowFunding(claim, budgetId, turn, input.resetTarget)
    );
    // The bank lots' face is what the bank side of this claim can ever owe.
    const bankFaceLocal = (quote.sourceHolders ?? []).reduce(
      (sum, holder) =>
        sum +
        (holder.bankId && Number.isSafeInteger(holder.charteredTurn)
          ? Math.max(0, holder.units) * BOND_UNIT_FACE_VALUE
          : 0),
      0
    );
    const refunded = await refundSovereignMaturityShortfall(db, {
      sourceBond: bond,
      claimId,
      scopeOwedLocal: bankFaceLocal,
      scopeRefundedLocal: quote.refundedBankFaceLocal ?? 0,
      shortfallLocal: needLocal - cash,
      countryId,
      budgetId,
      currencyCode: bondCcy,
      couponRate: await marketSovereignRolloverCoupon(
        db,
        countryId as CountryId,
        input.maturityWave,
        turn
      ),
      scope: "bank",
      maturityWave: input.maturityWave,
      consolidateReplacement: consolidateRollover === true,
      followOn: {
        legs: funding.flatMap((transition) => transition.legs),
        projections: funding.flatMap((transition) => transition.projections),
      },
      turn,
      now,
    });
    if (refunded.status === "refused") return null;
  }
  const refreshed = await federalBudgetCollection(db).findOne(
    { _id: budgetId },
    { projection: CLAIM_BUDGET_PROJECTION }
  );
  if (countryPrefetch) {
    countryPrefetch.budget = refreshed;
    countryPrefetch.cashStale = false;
    countryPrefetch.resetCash = undefined;
    countryPrefetch.bondsById?.delete(bondIdHex);
    for (const claim of unfunded) countryPrefetch.prefetchedClaimIds?.delete(claim.id);
  }
  return refreshed;
}
