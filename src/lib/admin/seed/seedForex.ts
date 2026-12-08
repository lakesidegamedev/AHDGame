import type { Db } from "mongodb";
import type { GameState } from "@/lib/db/types/gameState";
import {
  seedExchangeRates,
  updateCentralBanks,
  createForexIndexes,
} from "@/lib/currency/migration";
import { EUROZONE_2027_MEMBERS } from "@/lib/currency/rules/euroAdoption";
import { seedMoneySupplyBaselines } from "@/lib/moneySupply/seed";
import { seedFomcBoards } from "@/lib/centralBank/seedFomcBoard";
import { snapshotMoneySupply } from "@/lib/moneySupply/snapshot";
import { gameStateCollection } from "@/lib/db/repositories/gameState";

/**
 * Seed the forex layer for a fresh game world:
 *
 *  - `exchangeRates`: one row per active currency at its starting rate. Upsert
 *    with `$setOnInsert` so an existing seeded rate keeps its history.
 *  - `centralBanks`: one row per forex-active country with day-one prime rate,
 *    empty rate history, and the bookkeeping fields the turn processor expects
 *    (`forexRevenue`, `tradeGrowth`, etc.). Upsert with `$setOnInsert` so an
 *    existing CB's accumulated state survives a reset.
 *  - `gameState.forexEnabled = true`: explicit, not implicit. Without this,
 *    every fund helper falls back to legacy fields and forex turn logic skips.
 *  - Forex indexes on `currencyOrders`, `exchangeRates`, etc.
 *
 * Pre-Phase-6 the only path that flipped `forexEnabled` was the admin migration
 * route (`/api/admin/forex/enable`), which also runs character + corp balance
 * conversions. Those conversions are a no-op on an empty database, but bootstrap
 * never called them — so a brand-new world started with forex off and required
 * an admin step to enable it. This seeder closes that gap.
 */
export async function seedForex(db: Db, log: (msg: string) => void, preset: string): Promise<void> {
  log("Seeding forex layer (exchange rates + central banks + indexes):");

  await seedExchangeRates(db, preset);
  log("  ✓ exchangeRates rows ensured");

  await updateCentralBanks(db, preset);
  log("  ✓ centralBanks rows ensured");

  // Populate the FOMC committee for each bank (chair + governors as technocrat
  // NPPs, staggered terms). Idempotent; the President later nominates seats.
  await seedFomcBoards(db, 0, log);

  await seedMoneySupplyBaselines(db, preset);
  log("  ✓ money-supply baselines ensured");

  await createForexIndexes(db);
  log("  ✓ forex indexes ensured");

  await snapshotMoneySupply(db, 0);
  log("  ✓ turn-0 money-supply snapshot ensured");

  // Flip the feature flag. We only set it; we never clear it on re-run, because
  // turning forex off in a populated world would orphan currencyBalances data.
  const isPre1999Preset = ["1953-default", "1979-default", "1991-default"].includes(preset);
  const result = await gameStateCollection(db).updateOne({ _id: "current" }, [
    {
      $set: {
        forexEnabled: true,
        eurozoneEnabled: { $ifNull: ["$eurozoneEnabled", !isPre1999Preset] },
        euroAdoptedCountries: {
          $ifNull: [
            "$euroAdoptedCountries",
            {
              $cond: [
                { $ifNull: ["$eurozoneEnabled", !isPre1999Preset] },
                preset === "2027-default" ? [...EUROZONE_2027_MEMBERS] : ["DE", "IE"],
                [],
              ],
            },
          ],
        },
        updatedAt: new Date(),
      },
    },
  ]);
  if (result.matchedCount === 0) {
    log("  ⚠ gameState document missing — bootstrap must run initializeGameState before seedForex");
  } else {
    log("  ✓ forex enabled; existing euro decisions preserved");
  }

  log("Forex layer seeded");
}
