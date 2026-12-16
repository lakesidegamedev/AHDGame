import type { Db } from "mongodb";
import { applyPriceMultipliers } from "@/lib/corporations/applyPriceMultipliers";
import { recomputeSharePricesAfterBondTurn } from "@/lib/turn/corporation/recomputeSharePrices";
import { generateStockExchangeSnapshots } from "@/lib/turn/stockExchangeSnapshot";
import { runInAuditContext } from "@/lib/observability/context";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { withSubhourAdmission, type SubhourAdmission } from "./admission";

export interface MarketTickResult {
  turn: number;
  corpsRepriced: number;
  corpsSkipped: number;
  pricesUpdated: number;
  pulseCount: number;
  ms: number;
}

/**
 * Quarter-hour market tick (:15, :30, :45; the turn covers :00).
 *
 * Re-prices fundamentals from intra-hour changes (cash, bonds, debt, FX, prime
 * rates, index ownership); earnings stay at the last turn's value. Applies
 * sentiment and order flow, then rebuilds exchange snapshots and records an
 * intraday market cap point.
 *
 * The turn's price chain is untouched: corporationHistory is not written and
 * next turn smooths against the same prior. Returns null when the world is
 * inactive or a live turn holds the lock.
 */
export async function runMarketTick(
  now: Date = new Date(),
  db?: Db
): Promise<MarketTickResult | null> {
  return withSubhourAdmission("market", now, db, priceMarket);
}

export async function runMarketTickUnderLock(
  admission: SubhourAdmission
): Promise<MarketTickResult | null> {
  return (await admission.claimChildSlot("market")) ? priceMarket(admission) : null;
}

async function priceMarket({
  db,
  now,
  currentTurn: turn,
  fence,
  assertOwned,
}: SubhourAdmission): Promise<MarketTickResult> {
  const started = Date.now();
  return runInAuditContext(`market-tick:${turn}:${now.toISOString()}`, async () => {
    const { corpsRepriced, corpsSkipped } = await recomputeSharePricesAfterBondTurn(turn, db, {
      intraHour: true,
    });
    await assertOwned();
    const { updated, pulseCount } = await applyPriceMultipliers(db, { currentTurn: turn });
    await assertOwned();
    await generateStockExchangeSnapshots(turn, db);
    const stamp = await gameStateCollection(db).updateOne(fence, {
      $set: { lastMarketTickAt: now },
    });
    if (stamp.matchedCount !== 1) throw new Error("Market tick lost its processing lock");
    return {
      turn,
      corpsRepriced,
      corpsSkipped,
      pricesUpdated: updated,
      pulseCount,
      ms: Date.now() - started,
    };
  });
}
