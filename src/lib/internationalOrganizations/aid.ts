import { withTurnValueSettlement } from "@/lib/turn/withTurnValueSettlement";
import { getCurrentTurn } from "@/lib/turn/currentTurn";
import { createHash } from "node:crypto";
import {
  organizationCashContext,
  organizationLocalPerAnchor,
  organizationTreasuryLocalPerAnchor,
  settleOrganizationFundedCashMove,
  withOrganizationCashBatch,
  witnessOrganizationCash,
  type OrganizationCashOptions,
} from "./cashLedger";
import type { Db } from "mongodb";
import { type CountryId } from "@/lib/constants/countries";
import { COUNTRY_CURRENCY_MAP } from "@/lib/constants/currencies";
import type { InternationalOrganizationId } from "@/lib/constants/internationalOrganizations";
import { getGdpAnchorRate, loadWorldPreset } from "@/lib/currency/gdpAnchorRate";
import { getOrganizationFund, disburseFromOrganizationFund, localToUsd } from "./organizationFund";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { statesCollection } from "@/lib/db/repositories/states";
import { macroMetricsCollection } from "@/lib/db/repositories/macroMetrics";
import { cashCreditLegTarget } from "@/lib/resetFinance/treasuryTarget";

/**
 * Aid packages disburse from the organization's pooled fund (capitalized by
 * member dues) to a recipient member's treasury, plus a one-time growth boost.
 * The amount is USD; the recipient credit converts to local via the static
 * `usdExchangeRate` (local = USD / rate).
 */

/** GDP-growth boost the recipient gets, scaled to aid size (log10 USD) and capped. */
const AID_BOOST_PER_LOG10_USD = 0.05;
const AID_BOOST_MAX_GROWTH = 0.5;
/** stateMetrics path the boost is applied to (one-time, then engine-smoothed). */
const AID_BOOST_METRIC_PATH = "economic.gdpGrowth.value";

/**
 * One-time GDP-growth boost (percentage points) an aid package gives its
 * recipient, scaled to aid size on a log10-USD curve and capped. Pure.
 */
export function aidGrowthBoost(amountUsd: number): number {
  if (!(amountUsd > 0)) return 0;
  const raw = AID_BOOST_PER_LOG10_USD * Math.log10(Math.max(1, amountUsd));
  return Math.min(AID_BOOST_MAX_GROWTH, Math.max(0, raw));
}

/**
 * Apply the recipient's one-time growth boost across its states' `stateMetrics`
 * (`$inc` on `economic.gdpGrowth.value`, the crisis-shock pattern — the metric
 * engine smooths it back over subsequent turns). No-op when the boost rounds to 0.
 */
async function applyOrganizationAidBoost(
  db: Db,
  recipient: CountryId,
  amountUsd: number
): Promise<void> {
  const boost = aidGrowthBoost(amountUsd);
  if (boost <= 0) return;
  const states = await statesCollection<{ _id: string; countryId: CountryId }>(db)
    .find({ countryId: recipient })
    .project<{ _id: string }>({ _id: 1 })
    .toArray();
  if (states.length === 0) return;
  // SP5: economic.* lives on macroMetrics.
  await macroMetricsCollection<{ _id: string }>(db).updateMany(
    { _id: { $in: states.map((s) => s._id) } },
    { $inc: { [AID_BOOST_METRIC_PATH]: boost }, $set: { lastUpdated: new Date() } }
  );
}

/**
 * Pay an aid package out of the org fund. `amountFund` is in the fund's (founding)
 * currency: disburse it from the fund (only if covered), credit the recipient's
 * treasury (converted to the recipient's currency), and apply a growth boost
 * scaled to the USD value. Returns false (no money moved) when underfunded.
 */
export async function payOrganizationAid(
  db: Db,
  organizationId: InternationalOrganizationId,
  recipient: CountryId,
  amountFund: number,
  options?: OrganizationCashOptions
): Promise<boolean> {
  if (!Number.isFinite(amountFund) || amountFund <= 0) return false;
  const turn = options?.turn ?? options?.context?.turn ?? (await getCurrentTurn(db));
  const phase = `organization-aid-${createHash("sha256").update(`${organizationId}:${recipient}`).digest("hex")}`;
  return withTurnValueSettlement(
    db,
    phase,
    turn,
    (db) => payOrganizationAidWork(db, organizationId, recipient, Math.round(amountFund), options),
    options?.settlementKey ? { sourceKey: options.settlementKey } : undefined
  );
}
async function payOrganizationAidWork(
  db: Db,
  organizationId: InternationalOrganizationId,
  recipient: CountryId,
  amountFund: number,
  options?: OrganizationCashOptions
): Promise<boolean> {
  if (!(amountFund > 0)) return false;
  const context = await organizationCashContext(db, options);
  return withOrganizationCashBatch(db, context, async (batch) => {
    // An organization can retain historical members outside this preset's
    // fiscal roster. No recipient treasury means no payment, and no FX quote
    // should be requested for that nonexistent destination.
    if (batch?.treasuryCashLedgerEnabled && !batch.budgetCurrencies.has(recipient)) return false;
    const fund = await getOrganizationFund(db, organizationId);
    if (
      fund.balanceLocal < amountFund ||
      !(await federalBudgetCollection(db).findOne(
        { countryId: recipient },
        { projection: { _id: 1 } }
      ))
    )
      return false;
    const fundCountry = fund.currencyCountryId;
    const preset = batch?.preset ?? (await loadWorldPreset(db));
    const recipientLocal =
      (amountFund * getGdpAnchorRate(fundCountry, preset)) / getGdpAnchorRate(recipient, preset);
    if (batch?.treasuryCashLedgerEnabled) {
      const fundRate = organizationLocalPerAnchor(batch, fundCountry);
      const treasuryRate = organizationTreasuryLocalPerAnchor(batch, recipient);
      const fundedRecipientLocal = (amountFund / fundRate) * treasuryRate;
      const destinationTarget = cashCreditLegTarget(
        batch.resetTreasuryTargets,
        recipient,
        { countryId: recipient },
        true
      );
      const result = await settleOrganizationFundedCashMove(db, batch, {
        key: options?.settlementKey
          ? `organization-aid:${options.settlementKey}`
          : `organization-aid:${batch.turn}:${organizationId}:${recipient}`,
        kind: "organization_aid",
        source: {
          collection: "organizationFunds",
          filter: { organizationId, balanceLocal: { $gte: amountFund } },
          path: "balanceLocal",
          amount: amountFund,
          currencyCode: COUNTRY_CURRENCY_MAP[fundCountry] ?? "USD",
          localPerAnchor: fundRate,
        },
        destination: {
          collection: destinationTarget.collection,
          filter: destinationTarget.filter,
          path: destinationTarget.path,
          amount: fundedRecipientLocal,
          currencyCode:
            batch.budgetCurrencies.get(recipient) ?? COUNTRY_CURRENCY_MAP[recipient] ?? "USD",
          localPerAnchor: treasuryRate,
        },
        destinationTreasuryCountry: recipient,
        command: "organization.aid.pay",
      });
      if (result.status !== "applied" && result.status !== "replayed")
        throw new Error("Organization aid settlement did not complete");
      if (result.status === "applied") {
        await applyOrganizationAidBoost(db, recipient, localToUsd(fundCountry, amountFund, preset));
      }
      return true;
    }
    const paid = await disburseFromOrganizationFund(db, organizationId, amountFund, {
      context: batch,
    });
    if (!paid) throw new Error("Organization aid fund changed before debit");
    // Aid credits cash, not income: revenue/spending/surplus are untouched, and
    // `debt.principal` belongs to the bond ledger (see bonds/sovereignPrincipal.ts),
    // so a cash-only $inc correctly leaves it alone (#1975).
    const credit = await federalBudgetCollection(db).updateOne(
      { countryId: recipient },
      {
        $inc: { treasuryBalance: recipientLocal },
        $set: { updatedAt: new Date() },
      }
    );
    if (credit.matchedCount !== 1)
      throw new Error("Organization aid recipient changed before credit");
    if (credit.modifiedCount > 0) {
      await witnessOrganizationCash(db, batch, {
        kind: "government",
        ref: recipient,
        countryId: recipient,
        amount: recipientLocal,
        site: "aid_treasury",
        now: new Date(),
      });
    }
    await applyOrganizationAidBoost(db, recipient, localToUsd(fundCountry, amountFund, preset));
    return true;
  });
}
