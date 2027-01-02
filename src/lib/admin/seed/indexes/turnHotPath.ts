import { TURN_REPORT_INDEXES } from "./turnReports";
import type { CreateIndexesOptions, Db, IndexSpecification } from "mongodb";
import { ensureIndex } from "./helpers";
import { SUPPLY_BILL_PERIOD_INDEXES } from "@/lib/appropriations/indexes";

export const CORPORATION_HISTORY_SETTLED_BOND_COUPON_INDEX = {
  collection: "corporationHistory",
  key: {
    turn: 1,
    corporationId: 1,
    settledBondCouponIncome: 1,
    currencyCode: 1,
    fxRateAtWrite: 1,
  },
  name: "corporationHistory_turn_settledBondCouponIncome",
  partialFilterExpression: { settledBondCouponIncome: { $gt: 0 } },
} as const;

// Equality/range prefixes used by turn queries. Keep these in bootstrap and
// the existing-world installer so a reset cannot reintroduce collection scans.
const TURN_HOT_PATH_INDEXES: ReadonlyArray<{
  collection: string;
  key: IndexSpecification;
  name: string;
  partialFilterExpression?: CreateIndexesOptions["partialFilterExpression"];
}> = [
  ...SUPPLY_BILL_PERIOD_INDEXES,
  CORPORATION_HISTORY_SETTLED_BOND_COUPON_INDEX,
  { collection: "sourcingNetworkLoad", key: { turn: -1 }, name: "sourcingNetworkLoad_turn_desc" },
  {
    collection: "bills",
    key: { status: 1, "provisions.type": 1, enactedAt: 1, updatedAt: 1, _id: 1 },
    name: "bills_signed_provision_enactment",
    partialFilterExpression: { status: "signed" },
  },
  {
    collection: "bankLoans",
    key: { borrowerType: 1, status: 1 },
    name: "bankLoans_borrower_status",
  },
  {
    collection: "extractionContracts",
    key: { status: 1, revokedTurn: 1 },
    name: "extractionContracts_status_revokedTurn",
  },
  {
    collection: "resetMetricSnapshots",
    key: { worldId: 1, countryId: 1 },
    name: "resetMetricSnapshots_world_country",
  },
  {
    collection: "manufacturingProductProjectsV2",
    key: { activeCorporationId: 1 },
    name: "manufacturingProductProjectsV2_activeCorporationId",
    partialFilterExpression: { activeCorporationId: { $exists: true } },
  },
  {
    collection: "mediaProductProjectsV1",
    key: { stage: 1 },
    name: "mediaProductProjectsV1_stage",
  },
  {
    collection: "productAdvertisingPayables",
    key: { family: 1, _id: 1 },
    name: "productAdvertisingPayables_family_id",
  },
  { collection: "corporationHistory", key: { turn: 1 }, name: "corporationHistory_turn" },
  { collection: "portfolioHistory", key: { characterId: 1 }, name: "portfolioHistory_characterId" },
  { collection: "bondHistory", key: { bondId: 1 }, name: "bondHistory_bondId" },
  // Serves the bond turn's per-bond prior-interest lookup as a DISTINCT_SCAN.
  {
    collection: "bondHistory",
    key: { bondId: 1, totalInterestPaid: -1 },
    name: "bondHistory_bondId_totalInterestPaid",
  },
  { collection: "shareOrders", key: { status: 1 }, name: "shareOrders_status" },
  ...TURN_REPORT_INDEXES.map(({ collection, keys: key, options }) => ({
    collection,
    key,
    name: options.name,
    partialFilterExpression: options.partialFilterExpression,
  })),
  // Serves the corporation turn's live-contract load and its expiry sweep.
  {
    collection: "supplyAgreements",
    key: { status: 1, expiresAtTurn: 1 },
    name: "supplyAgreements_status_expiresAtTurn",
  },
  {
    collection: "currencyOrders",
    key: { status: 1, expiryRefundState: 1 },
    name: "currencyOrders_expiry_refund",
  },
  // Market recovery stage 5 reads this turn's handover receipts by leg.
  {
    collection: "offTypeHandovers",
    key: { turn: 1, state: 1 },
    name: "offTypeHandovers_turn_state",
  },
  // The bond pool's working-balance probe sums live sovereign face maturing in
  // the next issuance interval. The leading matured flag keeps it on live paper
  // and the maturity range stays inside the index.
  {
    collection: "bonds",
    key: { matured: 1, maturityTurn: 1 },
    name: "bonds_matured_maturityTurn",
  },
  // The commodity phase reads one year of new debt issuance and the bond turn
  // reads this turn's at-par issues. Without this prefix both walk every bond
  // ever issued.
  { collection: "bonds", key: { issuedAtTurn: 1 }, name: "bonds_issuedAtTurn" },
];

export async function seedTurnHotPathIndexes(db: Db, log: (msg: string) => void) {
  for (const { collection, key, name, partialFilterExpression } of TURN_HOT_PATH_INDEXES) {
    await ensureIndex(
      db,
      collection,
      key,
      { name, ...(partialFilterExpression ? { partialFilterExpression } : {}) },
      log
    );
  }
}
