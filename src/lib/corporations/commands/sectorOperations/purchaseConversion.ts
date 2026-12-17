import type { Db } from "mongodb";
import type { Corporation, CorporateSector } from "@/lib/db/types/corporation";
import { STRATEGY_COOLDOWN_TURNS } from "@/lib/constants/sectorStrategies";
import { corporateCashEncumbered } from "@/lib/corporations/rules/discretionaryCash";
import { methodBuildDelayTurns } from "@/lib/corporations/rules/methodAdoption";
import { retoolRescaleFields } from "@/lib/corporations/retoolRescale";
import { emitSectorRetoolTx } from "@/lib/corporations/sectorRetoolTxLog";
import { anchorToCorpLiquidCapital } from "@/lib/currency/corporationCapital";
import { distributeConversionSpread } from "@/lib/currency/marketMaker";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { atomicallyDebitCorpLiquidCapital } from "@/lib/financialTxLog/atomicCashGuard";
import { getMarketSystemModeForDb, marketAtLeast } from "@/lib/market/featureFlag";
import { quoteSectorRetool } from "./quoteSectorRetool";

export async function quotePurchaseConversion(
  db: Db,
  buyer: Corporation,
  sold: CorporateSector,
  existing: CorporateSector | null
) {
  const to = existing?.strategyId ?? "standard";
  if (!existing || (sold.strategyId ?? "standard") === to) return null;
  if (existing.transitionFromStrategyId)
    return { error: "Wait for your existing site to finish converting." } as const;
  if (corporateCashEncumbered(buyer))
    return {
      error: "Settle outstanding corporate taxes and payables before converting a site.",
    } as const;
  const pricing = await quoteSectorRetool(db, buyer, sold, to);
  if (!pricing.ok) return { error: pricing.error } as const;
  if ((existing.transitionCooldownUntilTurn ?? 0) > pricing.currentTurn)
    return { error: "Your existing site is still on strategy cooldown." } as const;
  const costLocal = anchorToCorpLiquidCapital(pricing.quote.retoolCost, buyer, pricing.corpFxRate);
  if (!Number.isFinite(costLocal) || costLocal < 0 || costLocal > Number.MAX_SAFE_INTEGER)
    return { error: "Conversion pricing is unavailable." } as const;
  const terms = {
    from: pricing.currentStrategyId,
    to,
    siteId: String(existing._id),
    costLocal,
    currency: pricing.corpCcy ?? "USD",
    turns: pricing.quote.transitionTurns + methodBuildDelayTurns(pricing.targetStrategy),
  };
  return { terms, name: pricing.targetStrategy.name, pricing } as const;
}

type Conversion = Extract<
  NonNullable<Awaited<ReturnType<typeof quotePurchaseConversion>>>,
  { terms: unknown }
>;

/** Runs in the purchase transaction. The lender and seller only share the listing price. */
export async function applyPurchaseConversion(
  db: Db,
  buyer: Corporation,
  sold: CorporateSector,
  existing: CorporateSector,
  conversion: Conversion
) {
  const { terms, pricing } = conversion;
  const { currentTurn, corpCcy, sectorCcy, quote } = pricing;
  const sites = corporateSectorsCollection(db);
  const plantsEnabled = marketAtLeast(await getMarketSystemModeForDb(db), "plants");
  const rescaled = retoolRescaleFields({
    ...sold,
    fromStrategyId: terms.from,
    toStrategyId: terms.to,
    plantsEnabled,
  });
  const stock = rescaled.capitalStock ?? 0;
  // Only the acquired output ramps in. Its book value already transfers with the site.
  const fields = {
    ...rescaled,
    strategyId: terms.to,
    // Both sale paths blend the two sites. Converted capacity inherits the
    // buyer's settings so the blend cannot change output or lift a pause.
    productionPolicyLevel: existing.productionPolicyLevel ?? 0,
    negativeProductionSustainedTurns: existing.negativeProductionSustainedTurns ?? 0,
    mothballed: existing.mothballed === true,
    activeCapacityPercent: existing.activeCapacityPercent ?? 100,
    ...(plantsEnabled && stock > 0 && terms.turns > 0
      ? {
          capitalStock: 0,
          plantCount: 0,
          plantUnitRemainder: 0,
          operatingCapacityUnits: 0,
          buildQueue: [
            ...(rescaled.buildQueue ?? []),
            {
              strategyId: terms.to,
              unitsOrdered: stock,
              costPaidAnchor: 0,
              materialBudgetAnchor: 0,
              startTurn: currentTurn + methodBuildDelayTurns(pricing.targetStrategy),
              onlineTurn: currentTurn + terms.turns,
              deliveryBaseFraction: 0,
              accelerated: true,
            },
          ],
        }
      : {}),
  };
  const now = new Date();
  if (terms.costLocal > 0) {
    const debit = await atomicallyDebitCorpLiquidCapital(db, buyer._id, terms.costLocal);
    if (!debit.ok) return { error: "Insufficient funds for the strategy conversion." } as const;
    await emitSectorRetoolTx(
      db,
      {
        corporationId: buyer._id,
        corporationName: buyer.name,
        corporationSequentialId: buyer.sequentialId,
        amountLocal: terms.costLocal,
        currencyCode: corpCcy ?? "USD",
        turn: currentTurn,
        createdAt: now,
        action: "retool",
        sectorId: sold._id,
        sectorType: sold.sectorType,
        fromStrategyId: terms.from,
        toStrategyId: terms.to,
      },
      { atomic: true }
    );
    if (quote.foreignSpread > 0 && corpCcy && sectorCcy)
      await distributeConversionSpread(
        db,
        Math.round(anchorToCorpLiquidCapital(quote.foreignSpread, buyer, pricing.corpFxRate)),
        corpCcy,
        sectorCcy
      );
  }
  const donor = await sites.updateOne(
    { _id: sold._id, corporationId: sold.corporationId },
    { $set: fields }
  );
  const survivor = await sites.updateOne(
    { _id: existing._id, corporationId: buyer._id },
    {
      $set: {
        transitionCooldownUntilTurn: currentTurn + STRATEGY_COOLDOWN_TURNS,
        ...(pricing.freeConversion ? { cutoverConvertedAtTurn: currentTurn } : {}),
      },
    }
  );
  if (!donor.matchedCount || !survivor.matchedCount)
    return { error: "Site changed. Refresh the quote." } as const;
  return { sector: { ...sold, ...fields } } as const;
}
