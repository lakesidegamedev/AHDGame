import { CORPORATION_HISTORY_SETTLED_BOND_COUPON_INDEX } from "@/lib/admin/seed/indexes/turnHotPath";
import { SOVEREIGN_COUPON_CLAIMS_DUE_AMOUNT_INDEX } from "@/lib/banking/sovereignCouponPrefetch";
import { createPlannedIndexes, type IndexPlan } from "../indexPlans";
import type { Migration } from "../types";

export const TURN_HOTPATH_INDEX_PLANS_V2: readonly IndexPlan[] = [
  {
    collection: SOVEREIGN_COUPON_CLAIMS_DUE_AMOUNT_INDEX.collection,
    keys: SOVEREIGN_COUPON_CLAIMS_DUE_AMOUNT_INDEX.keys,
    options: SOVEREIGN_COUPON_CLAIMS_DUE_AMOUNT_INDEX.options,
  },
  {
    collection: CORPORATION_HISTORY_SETTLED_BOND_COUPON_INDEX.collection,
    keys: CORPORATION_HISTORY_SETTLED_BOND_COUPON_INDEX.key,
    options: {
      name: CORPORATION_HISTORY_SETTLED_BOND_COUPON_INDEX.name,
      partialFilterExpression:
        CORPORATION_HISTORY_SETTLED_BOND_COUPON_INDEX.partialFilterExpression,
    },
  },
];

export const migration: Migration = {
  id: "2027-01-02-turn-hotpath-indexes-v2",
  description:
    "Add ESR index for capped open sovereign coupon loads and partial index for settled bond coupon income lookups.",
  idempotent: true,
  execute: (db, { dryRun }) => createPlannedIndexes(db, dryRun, TURN_HOTPATH_INDEX_PLANS_V2),
};
