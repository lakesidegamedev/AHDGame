import { TURN_QUEUE_INDEXES } from "./turnQueues";
import type { Db } from "mongodb";
import { ensureIndex } from "./helpers";

// Indexes for the index-fund system (funds, positions, transactions,
// redemption queue, NAV snapshots). Query shapes live in
// src/lib/indexFunds/fundQueries.ts.
export async function seedIndexFundIndexes(db: Db, log: (msg: string) => void) {
  log("Index fund indexes:");
  for (const index of TURN_QUEUE_INDEXES) {
    if (index.collection === "indexFundRedemptionQueue")
      await ensureIndex(db, index.collection, index.keys, index.options, log);
  }
  await ensureIndex(
    db,
    "indexFundCommands",
    { "subscription.status": 1, "subscription.dueTurn": 1, "subscription.fundId": 1 },
    { name: "indexFundCommands_due_subscriptions", background: true },
    log
  );
  await ensureIndex(
    db,
    "indexFundCommands",
    { "subscription.fundId": 1, "subscription.characterId": 1, "subscription.status": 1 },
    { name: "indexFundCommands_viewer_subscriptions", background: true },
    log
  );
  // Settlement takes a bounded batch of the oldest queued subscriptions per fund.
  await ensureIndex(
    db,
    "indexFundCommands",
    { "subscription.fundId": 1, createdAt: 1, _id: 1 },
    {
      name: "indexFundCommands_queued_fund_createdAt",
      partialFilterExpression: { "subscription.status": "queued" },
    },
    log
  );

  // Fund detail pages and API routes look funds up by slug
  await ensureIndex(
    db,
    "indexFunds",
    { slug: 1 },
    { unique: true, background: true, name: "indexFunds_slug" },
    log
  );

  // Position lookups: { fundId, holderKind, <holder id> } on every
  // subscribe/redeem and the holders route; per-holder portfolio listings.
  await ensureIndex(
    db,
    "indexFundPositions",
    { fundId: 1, holderKind: 1, characterId: 1 },
    { background: true, name: "indexFundPositions_fund_holder_character" },
    log
  );
  await ensureIndex(
    db,
    "indexFundPositions",
    { holderKind: 1, characterId: 1 },
    { background: true, name: "indexFundPositions_holder_character" },
    log
  );
  await ensureIndex(
    db,
    "indexFundPositions",
    { holderKind: 1, imperialCharacterId: 1 },
    { sparse: true, background: true, name: "indexFundPositions_holder_imperial" },
    log
  );
  await ensureIndex(
    db,
    "indexFundPositions",
    { holderKind: 1, nppId: 1 },
    { sparse: true, background: true, name: "indexFundPositions_holder_npp" },
    log
  );

  await ensureIndex(
    db,
    "indexFundPositions",
    { fundId: 1, corporationId: 1 },
    {
      name: "fund_corporation_unique",
      unique: true,
      partialFilterExpression: { holderKind: "corporation" },
    },
    log
  );
  await ensureIndex(
    db,
    "indexFundPositions",
    { corporationId: 1, holderKind: 1 },
    { name: "corporation_fund_portfolio", sparse: true },
    log
  );

  // Transaction history per fund, newest first (grows unboundedly)
  await ensureIndex(
    db,
    "indexFundTransactions",
    { fundId: 1, createdAt: -1 },
    { background: true, name: "indexFundTransactions_fund_createdAt" },
    log
  );
  await ensureIndex(
    db,
    "indexFundTransactions",
    { characterId: 1, createdAt: -1 },
    { sparse: true, background: true, name: "indexFundTransactions_character_createdAt" },
    log
  );

  // Redemption queue drain - cron scans queued/partial entries per fund, FIFO
  await ensureIndex(
    db,
    "indexFundRedemptionQueue",
    { fundId: 1, status: 1, createdAt: 1 },
    { background: true, name: "indexFundRedemptionQueue_fund_status_createdAt" },
    log
  );

  // The cron's payout recovery matches in-flight rows (processing, or carrying a
  // pending settlement projection) across the whole queue every turn. Paid rows
  // pile up, so each branch needs its own small partial index or the scan grows.
  await ensureIndex(
    db,
    "indexFundRedemptionQueue",
    { status: 1 },
    {
      background: true,
      name: "indexFundRedemptionQueue_processing",
      partialFilterExpression: { status: "processing" },
    },
    log
  );
  await ensureIndex(
    db,
    "indexFundRedemptionQueue",
    { pendingSettlementProjection: 1 },
    {
      background: true,
      name: "indexFundRedemptionQueue_pending_projection",
      partialFilterExpression: { pendingSettlementProjection: { $exists: true } },
    },
    log
  );

  // NAV snapshots per fund, latest turn first
  await ensureIndex(
    db,
    "indexFundSnapshots",
    { fundId: 1, turn: -1 },
    { background: true, name: "indexFundSnapshots_fund_turn" },
    log
  );

  // Reset worlds drop the snapshot collection but retain migration markers.
  // Recreate the migration's one-snapshot-per-turn guard on every seed run.
  await ensureIndex(
    db,
    "equityLiquidityFacilitySnapshots",
    { turn: -1 },
    { unique: true, background: true, name: "equity_liquidity_snapshots_turn" },
    log
  );

  // Petition indices were historically created only by a migration. Runtime
  // reset drops the collection, so bootstrap must restore both its open-petition
  // race guard and the listing/deadline inbox paths.
  await ensureIndex(
    db,
    "indexListingPetitions",
    { corporationId: 1 },
    {
      name: "unique_pending_index_listing_petition_per_corp",
      unique: true,
      partialFilterExpression: { status: "pending" },
      background: true,
    },
    log
  );
  await ensureIndex(
    db,
    "indexListingPetitions",
    { status: 1, waiverUntilTurn: 1 },
    { name: "index_listing_petitions_active_waivers", background: true },
    log
  );
  await ensureIndex(
    db,
    "indexListingPetitions",
    { status: 1, deadlineAtTurn: 1 },
    { name: "index_listing_petitions_due", background: true },
    log
  );
  await ensureIndex(
    db,
    "indexListingPetitions",
    { countryId: 1, status: 1, deadlineAtTurn: 1 },
    { name: "index_listing_petitions_country_inbox", background: true },
    log
  );

  log("Index fund indexes ensured");
}
