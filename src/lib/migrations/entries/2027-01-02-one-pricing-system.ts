/**
 * Moves every site from the retired pricing modes onto the one pricing system:
 * a target against the market plus an optional lowest price.
 *
 * Cost-plus becomes a market price that never goes below cost plus the same
 * markup. The automatic stances become the targets they stood for. Run between
 * turns, after the build that reads the new fields is live.
 */
import type { Document } from "mongodb";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import type { Migration } from "../types";

const RETIRED_FIELDS = [
  "pricingMode",
  "autoPricingStance",
  "costPlusCostBasis",
  "parentDirectedPricing.pricingMode",
];

/** What the two automatic stances that were not the plain market price aimed at. */
const STANCE_TARGETS = { undercut: -0.08, margin: 0.15 };

export const migration: Migration = {
  id: "2027-01-02-one-pricing-system",
  description: "Replace cost-plus and automatic pricing stances with a price target and floor.",
  idempotent: true,
  execute: async (db, { dryRun }) => {
    const sectors = corporateSectorsCollection<Document>(db);
    const retired = { $or: RETIRED_FIELDS.map((field) => ({ [field]: { $exists: true } })) };
    const costPlus = { pricingMode: "costPlus" };
    const stances = Object.entries(STANCE_TARGETS).map(([stance, target]) => ({
      target,
      filter: {
        pricingMode: { $ne: "costPlus" },
        autoPricingStance: stance,
        pricingPosture: null,
      },
    }));

    const documentsScanned = await sectors.countDocuments(retired);
    const floors = await sectors.countDocuments(costPlus);
    let targets = 0;
    for (const { filter } of stances) targets += await sectors.countDocuments(filter);
    const notes = [
      `${floors} cost-plus sites get a lowest price`,
      `${targets} sites get the target of their automatic stance`,
    ];
    if (dryRun) return { documentsScanned, notes };

    for (const { target, filter } of stances)
      await sectors.updateMany(filter, { $set: { pricingPosture: target } });
    // One update per site, so a rerun after a crash never reads a markup that was already moved.
    await sectors.updateMany(costPlus, [
      {
        $set: {
          priceFloorMarkup: { $max: [0, { $ifNull: ["$pricingPosture", 0] }] },
          pricingPosture: null,
        },
      },
      { $unset: RETIRED_FIELDS },
    ]);
    const { modifiedCount } = await sectors.updateMany(retired, {
      $unset: Object.fromEntries(RETIRED_FIELDS.map((field) => [field, ""])),
    });
    return { documentsScanned, documentsUpdated: floors + modifiedCount, notes };
  },
};
