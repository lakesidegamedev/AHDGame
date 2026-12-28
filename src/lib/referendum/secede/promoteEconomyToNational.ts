import { ObjectId } from "mongodb";
import { getCountryConfig } from "@/lib/constants/countries";
/**
 * Stand up the seceding country's national fiscal footprint from its GDP share
 * of the pre-secession UK — the inverse of `reapportionNationalBudget` (which
 * moves a share into an EXISTING budget). Secession SPLITS accumulated
 * `treasuryBalance` cash by GDP share (a transfer leaves cash with the source;
 * a new sovereign carries its proportional share) and moves the matching share
 * of the sovereign bond stock with it, so each side's stored `debt.principal`
 * still equals its haircut-adjusted active non-defaulted bond face. Cash and debt are separate positions: only the bonds carry
 * obligations across, never a balance-derived mirror.
 *
 * Shared currency: the new budget takes the successor's configured currency,
 * which is its parent's (GBP for Scotland and Wales, CAD for Quebec), so no
 * conversion runs.
 * Idempotent: a no-op once the new country's `federalBudget` already exists.
 *
 * Run AFTER `expandToSubRegions` (the GDP weight reads the post-expand `states`
 * GDP sums: seceding sub-regions vs the rump-UK regions).
 */
import { splitConversionAppropriations } from "./rules/appropriations";
import type { Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import type { FederalBudget } from "@/lib/db/types/budget";
import type { State } from "@/lib/db/types/state";
import type { Bond } from "@/lib/db/types/bond";
import {
  sumOutstandingSovereignPrincipal,
  sovereignDebtTerms,
} from "@/lib/bonds/sovereignPrincipal";
import { getPath, setPath, scaleDeep } from "./docScale";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import { statesCollection } from "@/lib/db/repositories/states";
import { INVESTOR_CONFIDENCE_BASELINE } from "@/lib/nationalization/constants";
import { resolveDefenseLineFrom } from "@/lib/turn/defenseEnvelope";
import {
  UNBACKED_CURRENCY_CONFIDENCE_LOSS,
  baseLeasePayment,
  exitSplitWeights,
  type ExitTerms,
} from "@/lib/referendum/rules/exitNegotiation";

/**
 * Extensive (economy-sized) budget fields that split by GDP share. Intensive
 * values — `taxRates`, `economicFactors`, `debt.interestRate`/`ceiling`,
 * `debtToGdpRatio`, `creditRating`, `fiscalYear` — are copied, not scaled.
 * `debt.principal` is absent on purpose: it follows the split bond stock, not
 * the GDP weight (see below).
 */
const BUDGET_MAGNITUDE_FIELDS = [
  "revenue",
  "taxBases",
  "spending",
  "baselineSpendingByCategory",
  "baselineStateGrants",
  "gdp",
  "gdpSmoothed",
  "surplus",
  "debt.ceiling",
  "militaryPriceBaselineGdp",
  "financialCrisisAusterityBaseSpending",
];

/** Cash positions, which split by the negotiated treasury share instead. */
const BUDGET_CASH_FIELDS = ["treasuryBalance", "treasuryCashLocal"];

export async function promoteEconomyToNational(
  db: Db,
  fromCountryId: CountryId,
  toCountryId: CountryId,
  conversionTurn = 0,
  exitTerms?: ExitTerms
): Promise<void> {
  const budgets = federalBudgetCollection(db);

  // Idempotency: the new country already has a national budget.
  const existing = await budgets.findOne({ _id: toCountryId });
  if (existing) return;

  // GDP weight from the post-expand states: seceding sub-regions vs the rump-UK.
  const states = (await statesCollection(db)
    .find({ countryId: { $in: [fromCountryId, toCountryId] } })
    .toArray()) as Array<{ countryId?: string; gdp?: number }>;
  const newGdp = states
    .filter((s) => s.countryId === toCountryId)
    .reduce((a, s) => a + (s.gdp ?? 0), 0);
  const rumpGdp = states
    .filter((s) => s.countryId === fromCountryId)
    .reduce((a, s) => a + (s.gdp ?? 0), 0);
  const before = newGdp + rumpGdp;
  const baseWeight = before > 0 ? newGdp / before : 0;
  if (!(baseWeight > 0 && baseWeight < 1))
    throw new Error("Independence requires valid live national GDP");
  const {
    economy: weight,
    debt: debtWeight,
    cash: cashWeight,
  } = exitSplitWeights(baseWeight, exitTerms);

  const ukBudget = await budgets.findOne({ _id: fromCountryId });
  if (!ukBudget) throw new Error("Independence requires the source national budget");
  const now = new Date();

  // The new sovereign assumes its GDP-share of the national debt WITH the
  // bonds that back it. Scaling is linear, so each side's outstanding stock is
  // exactly its weight of the pre-split stock: no re-read, no rounding, and
  // the two principals conserve the pre-split total by construction.
  const sourceBonds = await bondsCollection(db)
    .find({ issuerType: "sovereign", countryId: fromCountryId, matured: false })
    .toArray();
  if (sourceBonds.some((bond) => bond.sovereignMaturityClaim))
    throw new Error("A sovereign maturity settlement must finish before independence");
  if (
    sourceBonds.some((bond) =>
      bond.holders?.some((holder) => holder.bankTreasuryTradeId || holder.saleIntentId)
    )
  )
    throw new Error("A bond holder settlement must finish before independence");
  if (
    sourceBonds.some((bond) => {
      const receipt = bond as Bond & {
        pendingMoneyMoveReceipt?: unknown;
        pendingSettlementProjection?: unknown;
      };
      return receipt.pendingMoneyMoveReceipt || receipt.pendingSettlementProjection;
    })
  )
    throw new Error("A bond cash receipt must finish before independence");
  const preOutstanding = sumOutstandingSovereignPrincipal(sourceBonds);
  const scoOutstanding = preOutstanding * debtWeight;
  const ukOutstanding = preOutstanding * (1 - debtWeight);
  const ukGdp = typeof ukBudget["gdp"] === "number" ? (ukBudget["gdp"] as number) : 0;
  const ukGdpSmoothed =
    typeof ukBudget["gdpSmoothed"] === "number" ? (ukBudget["gdpSmoothed"] as number) : undefined;
  const debtTermsFor = (
    principal: number,
    gdp: number,
    gdpSmoothed: number | undefined,
    source = false
  ) =>
    sovereignDebtTerms(principal, {
      gdp,
      gdpSmoothed,
      investorConfidence: ukBudget["investorConfidence"] as number | undefined,
      imfBailoutActive: source
        ? (ukBudget as typeof ukBudget & { imfBailoutActive?: boolean }).imfBailoutActive
        : undefined,
      sovereignRiskAnchor: ukBudget["sovereignRiskAnchor"] as FederalBudget["sovereignRiskAnchor"],
    });
  const scoTerms = debtTermsFor(
    scoOutstanding,
    ukGdp * weight,
    ukGdpSmoothed != null ? ukGdpSmoothed * weight : undefined
  );
  const ukTerms = debtTermsFor(
    ukOutstanding,
    ukGdp * (1 - weight),
    ukGdpSmoothed != null ? ukGdpSmoothed * (1 - weight) : undefined,
    true
  );

  // New country budget = the GDP-share slice of every magnitude field; all
  // structural fields (rates, factors, year) carry over from the clone. Its
  // debt stock is its share of the split bond ledger, with the service terms
  // refreshed off that stock.
  const appropriationSplit = splitConversionAppropriations(ukBudget, weight, conversionTurn);
  const newBudget: FederalBudget & Record<string, unknown> = structuredClone({ ...ukBudget });
  newBudget._id = toCountryId;
  newBudget.countryId = toCountryId;
  newBudget.currencyCode = getCountryConfig(toCountryId).currencyCode;
  newBudget.updatedAt = now;
  // Existing international facilities and country-owned commitments stay with their obligor.
  for (const key of Object.keys(newBudget))
    if (
      key.startsWith("imf") ||
      [
        "defenseAppropriation",
        "intelligenceAppropriation",
        "departmentAccounts",
        "mergedInto",
        "appliedPeaceIndemnityOfferIds",
        "disasterFiscalReceipts",
        "treasuryAccrual",
        "bankSovereignClaims",
        "sovereignCouponClaims",
        "sovereignCouponFrozenThrough",
        "pendingMoneyMoveReceipt",
        "pendingSettlementProjection",
        "settledKeys",
      ].includes(key)
    )
      delete newBudget[key];
  Object.assign(newBudget, appropriationSplit.moved);
  for (const field of BUDGET_MAGNITUDE_FIELDS) {
    const v = getPath(newBudget, field);
    if (v !== undefined) setPath(newBudget, field, scaleDeep(v, weight));
  }
  // Base rent moves on top of the split and can only be paid from cash on hand.
  const parentCash = ukBudget.treasuryCashLocal ?? ukBudget.treasuryBalance ?? 0;
  const lease = baseLeasePayment({
    terms: exitTerms,
    parentDefenseLine: resolveDefenseLineFrom(ukBudget),
    gdpShare: baseWeight,
    parentCash: parentCash * (1 - cashWeight),
  });
  for (const field of BUDGET_CASH_FIELDS) {
    const v = getPath(newBudget, field);
    if (typeof v === "number") setPath(newBudget, field, v * cashWeight + lease);
  }
  if (exitTerms?.currencyTransition === "keep_union_peg") {
    newBudget.investorConfidence = Math.max(
      0,
      (ukBudget.investorConfidence ?? INVESTOR_CONFIDENCE_BASELINE) -
        UNBACKED_CURRENCY_CONFIDENCE_LOSS
    );
  }
  setPath(newBudget, "debt.principal", scoOutstanding);
  setPath(newBudget, "debt.interestRate", scoTerms.interestRate);
  setPath(newBudget, "debtToGdpRatio", scoTerms.debtToGdpRatio);
  setPath(newBudget, "creditRating", scoTerms.creditRating);
  await budgets.insertOne(newBudget);

  // Debit the UK by the moved share (dot-path $set preserves the kept fields).
  const set: Record<string, unknown> = {
    updatedAt: now,
    ...appropriationSplit.kept,
    "debt.principal": ukOutstanding,
    "debt.interestRate": ukTerms.interestRate,
    debtToGdpRatio: ukTerms.debtToGdpRatio,
    creditRating: ukTerms.creditRating,
  };
  for (const field of BUDGET_MAGNITUDE_FIELDS) {
    const v = getPath(ukBudget, field);
    if (v !== undefined) set[field] = scaleDeep(v, 1 - weight);
  }
  for (const field of BUDGET_CASH_FIELDS) {
    const v = getPath(ukBudget, field);
    if (typeof v === "number") set[field] = v * (1 - cashWeight) - lease;
  }
  await budgets.updateOne({ _id: fromCountryId }, { $set: set });

  // Move the debt itself: scale every non-matured sovereign bond down to the
  // rump share and insert the seceding share as new bonds keyed to the new
  // country. Same-currency split, so units scale by the bare weight (the
  // merger path scales by an FX rate instead). Runs after the budget writes so
  // a crash still leaves the early-return guard able to converge: the budgets
  // already carry the split stocks, and the end-of-turn bond-ledger reconcile
  // heals any bond half that did not land.
  if (sourceBonds.length > 0) {
    await bondsCollection(db).bulkWrite(
      sourceBonds.map((bond) => ({
        updateOne: {
          filter: { _id: bond._id, sovereignMaturityClaim: { $exists: false } },
          update: {
            $set: {
              totalIssued: (bond.totalIssued ?? 0) * (1 - debtWeight),
              publicFloat: (bond.publicFloat ?? 0) * (1 - debtWeight),
              ...(bond.centralBankHoldings != null
                ? { centralBankHoldings: bond.centralBankHoldings * (1 - debtWeight) }
                : {}),
              ...(bond.originalTotalIssued != null
                ? { originalTotalIssued: bond.originalTotalIssued * (1 - debtWeight) }
                : {}),
              holders: (bond.holders ?? []).map((h) => ({
                ...h,
                units: h.units * (1 - debtWeight),
              })),
              updatedAt: now,
            },
          },
        },
      }))
    );
    // A country that takes on none of the debt has no bonds to stand up.
    if (debtWeight === 0) return;
    await bondsCollection<Omit<Bond, "_id">>(db).insertMany(
      sourceBonds.map((bond) => {
        const { _id, ...rest } = bond;
        void _id;
        // Only issued debt moves. The UK's open issuance mandate and receipt witnesses stay on its original series.
        delete rest.requestedUnits;
        delete rest.unsoldUnits;
        delete rest.primaryUnderwriting;
        const successor = rest as typeof rest & {
          settledKeys?: string[];
          pendingMoneyMoveReceipt?: unknown;
          pendingSettlementProjection?: unknown;
        };
        delete successor.settledKeys;
        delete successor.pendingMoneyMoveReceipt;
        delete successor.pendingSettlementProjection;
        return {
          ...successor,
          corporationId: new ObjectId(),
          issuerName: getCountryConfig(toCountryId).name,
          countryId: toCountryId,
          totalIssued: (bond.totalIssued ?? 0) * debtWeight,
          publicFloat: (bond.publicFloat ?? 0) * debtWeight,
          ...(bond.centralBankHoldings != null
            ? { centralBankHoldings: bond.centralBankHoldings * debtWeight }
            : {}),
          ...(bond.originalTotalIssued != null
            ? { originalTotalIssued: bond.originalTotalIssued * debtWeight }
            : {}),
          holders: (bond.holders ?? []).map((h) => ({ ...h, units: h.units * debtWeight })),
          updatedAt: now,
          createdAt: bond.createdAt ?? now,
        };
      })
    );
  }
}
