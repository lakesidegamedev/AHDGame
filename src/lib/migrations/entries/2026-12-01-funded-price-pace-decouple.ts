import type { Db } from "mongodb";
import type { Migration, MigrationResult } from "../types";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";

const LEGACY_FRESH_PRICE_MAX_MOVE = 0.02;
const DECOUPLED_PRICE_MAX_MOVE = 0.04;
const DECOUPLED_SCARCITY_MAX_MOVE = 0.025;

export const migration: Migration = {
  id: "2026-12-01-funded-price-pace-decouple",
  description:
    "Upgrade default 2% funded price pace to 4% published-price pace with decoupled 2.5% scarcity memory pace.",
  idempotent: true,
  execute: async (db: Db, ctx): Promise<MigrationResult> => {
    const config = await gameConfigCollection(db).findOne(
      { _id: "default" },
      { projection: { producerPriceMaxMove: 1, producerScarcityMaxMove: 1 } }
    );
    if (!config) {
      return { documentsScanned: 0, documentsUpdated: 0, notes: ["gameConfig is absent"] };
    }

    if (typeof config.producerScarcityMaxMove === "number") {
      return {
        documentsScanned: 1,
        documentsUpdated: 0,
        notes: ["producerScarcityMaxMove is already configured"],
      };
    }

    if (config.producerPriceMaxMove !== LEGACY_FRESH_PRICE_MAX_MOVE) {
      return {
        documentsScanned: 1,
        documentsUpdated: 0,
        notes: ["producerPriceMaxMove differs from legacy 0.02 default; preserving existing value"],
      };
    }

    if (ctx.dryRun) {
      return {
        documentsScanned: 1,
        documentsUpdated: 0,
        notes: [
          `would update producerPriceMaxMove ${LEGACY_FRESH_PRICE_MAX_MOVE} -> ${DECOUPLED_PRICE_MAX_MOVE} and set producerScarcityMaxMove ${DECOUPLED_SCARCITY_MAX_MOVE}`,
        ],
      };
    }

    const result = await gameConfigCollection(db).updateOne(
      {
        _id: "default",
        producerPriceMaxMove: LEGACY_FRESH_PRICE_MAX_MOVE,
        producerScarcityMaxMove: { $exists: false },
      },
      {
        $set: {
          producerPriceMaxMove: DECOUPLED_PRICE_MAX_MOVE,
          producerScarcityMaxMove: DECOUPLED_SCARCITY_MAX_MOVE,
        },
      }
    );
    return {
      documentsScanned: 1,
      documentsUpdated: result.matchedCount,
      notes: [
        `updated producerPriceMaxMove to ${DECOUPLED_PRICE_MAX_MOVE} and producerScarcityMaxMove to ${DECOUPLED_SCARCITY_MAX_MOVE}`,
      ],
    };
  },
};
