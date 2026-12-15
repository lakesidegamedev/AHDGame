/**
 * The index-seeder targets: one entry per index module, as plain data.
 *
 * CLIENT-SAFE ON PURPOSE. No db imports, so the Universal Seeder can render its
 * rows straight from this list instead of keeping a parallel copy. Importing
 * `seedIndexes.ts` there would drag `mongodb` into the browser bundle and break
 * `next build` — a failure neither typecheck nor vitest can see — which is why
 * the metadata lives here and only the function binding lives server-side.
 *
 * WHY THIS FILE EXISTS. The id ↔ module pairing used to be maintained by hand
 * in three places: the module array, the seed route's target list, and the
 * seeder UI. It drifted. Eight modules — ledger, crisis interactions, crises,
 * action audit log, alt detection, audit anomalies, watchlist and conflicts —
 * ran from bootstrap and full reset but had no granular target anywhere, so on
 * a world that was already running they could not be reached at all. That is
 * tolerable for a pure performance index and is not tolerable for a correctness
 * one: `conflicts` carries the unique index that keeps two conflicts from
 * sharing a public number, and `settlement` carries the unique partial index
 * that stops two live German Questions.
 *
 * Adding a module is now: add an entry here, add its runner to `INDEX_RUNNERS`
 * in `seedIndexes.ts`. The runner map is keyed by `IndexTargetId`, so leaving
 * the second step out is a COMPILE ERROR rather than a silently unreachable
 * module. Route target, dispatch, description and UI row all follow from this
 * list on their own.
 */
export interface IndexTargetMeta {
  /** Seed-route target id, and the Universal Seeder row id. */
  id: string;
  /** Universal Seeder row label. */
  label: string;
  description: string;
}

export const INDEX_TARGETS = [
  {
    id: "indexesCore",
    label: "Indexes — Core",
    description:
      "Core identity/lookup indexes (users email/username/lastActivity, characters, states, parties, corporations)",
  },
  {
    id: "indexesActivity",
    label: "Indexes — Activity Log",
    description:
      "activityLog TTL + query indexes and suspiciousCharacters indexes for admin activity tracking",
  },
  {
    id: "indexesCabinet",
    label: "Indexes — Cabinet",
    description:
      "Unified cabinetMembers, acting-appointment charge ledger, and UK cabinet cooldowns. All turn-based, so none carry a TTL index",
  },
  {
    id: "indexesPerf",
    label: "Indexes — Performance",
    description:
      "Compound indexes on hot read paths: bills, notifications, elections, primarySnapshots, npps, playerMail",
  },
  {
    id: "indexesSlowQuery",
    label: "Indexes — Slow Query",
    description:
      "Indexes for COLLSCAN offenders (corporationHistory, commodityPriceHistory, actionLogs, statePartyElections)",
  },
  {
    id: "indexesSearch",
    label: "Indexes — Search",
    description: "Text/search indexes across the searchable collections",
  },
  {
    id: "indexesInternationalOrganizations",
    label: "Indexes — International Organizations",
    description: "UN/IMF leadership, legislation, membership, vote indexes",
  },
  {
    id: "indexesWriteGuards",
    label: "Indexes — Write Guards",
    description:
      "Partial-unique indexes blocking double-submit on elections, endorsements, labor ratification ballots, leadership ballots, cabinet nominations, and corp votes; nomination read paths",
  },
  {
    id: "indexesPartyNppRework",
    label: "Indexes — Party / NPP rework",
    description:
      "Caucus, recruitment slate, NPP cross-pressure / endorsement, political capital, and treasury indexes",
  },
  {
    id: "indexesSovereignDefault",
    label: "Indexes — Sovereign Default",
    description:
      "Sovereign-crisis state-machine sweep indexes on federalBudget + sovereignCrisisDecisions",
  },
  {
    id: "indexesObservability",
    label: "Indexes — Observability",
    description: "Game health, wire TTL, and bounded history maintenance indexes",
  },
  {
    id: "indexesFinancialTxLog",
    label: "Indexes — Financial Tx Log",
    description: "financialTxLog query indexes + TTL on expiresAt",
  },
  {
    id: "indexesLedger",
    label: "Indexes — Shadow Ledger",
    description: "Shadow double-entry ledger and member-scoped sphere flow history",
  },
  {
    id: "indexesCommodityPrices",
    label: "Indexes — Commodity Prices",
    description: "Unique index on commodityPrices.commodity",
  },
  {
    id: "indexesIndexFunds",
    label: "Indexes — Index Funds",
    description:
      "index funds, listing petitions, positions, transactions, redemption queue and snapshots",
  },
  {
    id: "indexesApiAccess",
    label: "Indexes — API Access",
    description:
      "Unique tokenHash + per-user/scope indexes on userApiKeys, and TTL + query indexes on apiAccessLog",
  },
  {
    id: "indexesCrisisInteractions",
    label: "Indexes — Crisis Interactions",
    description:
      "UNIQUE crisisId (one interaction document per crisis), deadline sweep, contributor guard",
  },
  {
    id: "indexesCrises",
    label: "Indexes — Crises",
    description: "crises status + autoGenerated, for the per-turn auto-disaster query",
  },
  {
    id: "indexesActionAuditLog",
    label: "Indexes — Action Audit Log",
    description:
      "actionAuditLog spine: recency, trace-following, per-actor and per-subject history, TTL cleanup",
  },
  {
    id: "indexesAltDetection",
    label: "Indexes — Alt Detection",
    description: "altLinks, altClusters, and altScoringRuns (90-day TTL on run telemetry)",
  },
  {
    id: "indexesAuditAnomalies",
    label: "Indexes — Audit Anomalies",
    description: "auditAnomalies scan-summary rollup: recency-sorted TTL index",
  },
  {
    id: "indexesWatchlist",
    label: "Indexes — Watchlist",
    description:
      "UNIQUE pin guard (an account cannot be pinned twice), pinned-by lookups, createdAt-desc listing",
  },
  {
    id: "indexesConflict",
    label: "Indexes — Conflicts",
    description: "Conflict public-number uniqueness and country/expiry lookup for truces",
  },
  {
    id: "indexesNavair",
    label: "Indexes — Naval and air",
    description:
      "UNIQUE index on navairChannels (countryId, region), which saveNavairChannels upserts on every turn: without it concurrent upserts insert duplicate rows and a country's sea control flickers between two histories. Plus militaryUnits (domain) and a sparse (station), which the navairOperations phase and battleResolution both read every turn.",
  },
  {
    // AHDGame-only module. It has no target in the a-house-divided lineage this
    // feature was written against, so the port adds one — INDEX_RUNNERS is a
    // Record over IndexTargetId, which makes a missing target a compile error
    // rather than a module that silently stops being seedable.
    id: "indexesBanking",
    label: "Indexes — Banking",
    description:
      "Bank charter, deposit, lending and reserve indexes. Required before the banking console is used on a world that was never reset.",
  },
  {
    id: "indexesSettlement",
    label: "Indexes — Settlement Crisis",
    description:
      "settlementPlays drain + per-turn indexes, the UNIQUE partial index that holds each character to one use of a personal play per turn, and the UNIQUE partial index on settlementCrises that stops two live German Questions. Required before the crisis is opened on a world that was never reset.",
  },
  {
    id: "indexesProductVentures",
    label: "Indexes — Product Ventures",
    description:
      "productVentures: the UNIQUE partial index that holds one venture in development per corporation and domain, the studio's per-corporation read, and the turn processor's stage scan. Required before the product studio is used on a world that was never reset.",
  },
  {
    id: "indexesCampaignFieldOffices",
    label: "Indexes — Campaign Field Offices",
    description:
      "campaignFieldOffices: the election lookup the vote engines read every turn, the campaign-room read, and the UNIQUE partial index that holds a campaign to one office per county. Required before field offices open on a world that was never reset.",
  },
  {
    id: "indexesIdentityHistory",
    label: "Indexes — Identity History",
    description:
      "identityObservations: the 90-day TTL on lastSeen that enforces the retention period, the per-user paged read that also serves the open-run lookup on every write, and the cross-user (track, value) lookup behind duplicate grouping and the shared-account counts. Without the TTL this collection grows without bound and outlives its stated retention.",
  },
  {
    id: "indexesProviderLinkHistory",
    label: "Indexes — Provider Link History",
    description:
      "providerLinkHistory: the per-account read that deletion and the alt run use, and the subject-hash lookup behind shared login-account scoring and the once-per-Apple-ID exemption. Without them each new link scans the whole collection.",
  },
  {
    id: "indexesIntelligence",
    label: "Indexes — Intelligence",
    description:
      "UNIQUE indexes holding one intelligence agency per country, one network per (owner, target) pair and one coverage row per (owner, target, domain), plus the operation-log lookups by target and by owner. The read paths assume those invariants rather than re-checking them, so a world without these is quietly wrong rather than quietly slow.",
  },
  {
    id: "indexesTelemetry",
    label: "Indexes — Long-horizon telemetry",
    description:
      "UNIQUE series coordinates on approvalTelemetry (world, country, region, turn) and macroTelemetry (world, country, region, metric, turn), plus countryTurnTelemetry (world, country, turn) and securityTelemetry (world, turn): the series read path and the cron-retry duplicate guard.",
  },
  {
    id: "indexesMoneyFlow",
    label: "Indexes — Money Flow",
    description:
      "TTL + status indexes on nonAtomicMoneyFlowReceipts, the idempotency receipts behind crash-safe money flows. Without the TTL every keyed transfer leaves a receipt document behind forever.",
  },
  {
    id: "indexesIndustryConcentrationHistory",
    label: "Indexes — Industry Concentration History",
    description:
      "industryConcentrationHistory: the unique (turn, countryId, sectorType) upsert key and the per-country latest-turn read behind the competition authority watchlist.",
  },
  {
    id: "indexesCasino",
    label: "Indexes — Discord casino",
    description:
      "Player and expiry lookups on casinoHighLowSessions, and the open-draw, channel listing and sweeper scans on casinoRounds.",
  },
] as const satisfies readonly IndexTargetMeta[];

export type IndexTargetId = (typeof INDEX_TARGETS)[number]["id"];

/** Every index module's target id, for the seed route's target list. */
export const INDEX_TARGET_IDS: readonly IndexTargetId[] = INDEX_TARGETS.map((t) => t.id);
