/**
 * Data-retention policy for the fast-growing history/log collections.
 *
 * The live Mongo DB accumulates per-turn history forever. This policy keeps a
 * bounded granular window live and archives everything older to Cloudflare R2
 * (recoverable), then either deletes it or thins it (downsample). Windows are
 * expressed in TURNS (turns are hourly).
 *
 * Safety classification (why each collection is where it is) is documented per
 * entry. The two GUARD modes protect rows that other systems depend on:
 *   - corporationHistory: each corp's LATEST row feeds live balance/tax math.
 *   - portfolioHistory:   each character's EARLIEST row is the capital-gains
 *                         cost-basis baseline.
 * Deleting a guard row would corrupt derived state, so it is never removed.
 */

import { RESEARCH_TELEMETRY_RETENTION_TURNS } from "@/lib/telemetry/research/rules";
import { retentionConfig } from "@/lib/config/retention";
import { TX_TTL_TURNS } from "@/lib/db/types/financialTxLog";

export enum RetentionMode {
  /** Archive old rows to R2, then delete them. No reader depends on them. */
  ARCHIVE_DELETE = "ARCHIVE_DELETE",
  /** Like ARCHIVE_DELETE but never delete the per-group guard row. */
  ARCHIVE_DELETE_GUARD = "ARCHIVE_DELETE_GUARD",
  /** Archive old rows, then keep only ~1/K of them (thin the chart series). */
  DOWNSAMPLE = "DOWNSAMPLE",
}

export type GuardKind = "MAX_PER_GROUP" | "MIN_PER_GROUP";

interface RetentionPolicyOptions {
  collection: string;
  /** Field holding the turn number the row belongs to. */
  timeKey: string;
  mode: RetentionMode;
  /** For *_GUARD modes: the row to protect per group. */
  guard?: { groupField: string; kind: GuardKind };
  /** For DOWNSAMPLE: keep every Kth turn from the persisted transition cutoff. */
  keepEveryK?: number;
  /**
   * When the timeKey is frequently null, also treat a row as old if it has no
   * turn AND its timestamp predates the window. Pass `true` for `createdAt`, or
   * a field name (e.g. `"ts"`) for a custom timestamp column.
   */
  createdAtFallback?: boolean | string;
  note?: string;
  batchLimit?: number;
}

type RetentionWindow =
  { windowTurns: number; windowDays?: never } | { windowTurns?: never; windowDays: () => number };

export const DEFAULT_KEEP_EVERY_K = 6;
export const BOUNDED_RETENTION_ROWS_PER_PASS = 20_000;
export const DOWNSAMPLE_ARCHIVE_KEY = "retentionArchiveKey";

const policies = [
  // Money and audit logs
  {
    collection: "financialTxLog",
    timeKey: "turn",
    windowTurns: TX_TTL_TURNS,
    mode: RetentionMode.ARCHIVE_DELETE,
    note: "Forensic money trail. TTL'd at TX_TTL_TURNS; archive-before-expire.",
  },
  {
    collection: "treasuryTransactions",
    timeKey: "turn",
    windowTurns: TX_TTL_TURNS,
    mode: RetentionMode.ARCHIVE_DELETE,
    note: "Party-treasury audit log. Balance lives on the treasury doc, not summed here.",
  },
  {
    collection: "indexFundTransactions",
    timeKey: "turn",
    windowTurns: TX_TTL_TURNS,
    mode: RetentionMode.ARCHIVE_DELETE,
    createdAtFallback: true,
    note: "Fund tx ledger (turn often null → createdAt fallback). Holdings live on position docs.",
  },
  {
    collection: "actionAuditLog",
    timeKey: "turn",
    windowTurns: 336,
    mode: RetentionMode.ARCHIVE_DELETE,
    createdAtFallback: "ts",
    note: "Unified forensics/alt-detection audit spine. TTL backstop on expiresAt; archive-before-delete.",
  },
  // Research telemetry panels
  {
    collection: "countryTurnTelemetry",
    timeKey: "turn",
    windowTurns: RESEARCH_TELEMETRY_RETENTION_TURNS,
    mode: RetentionMode.ARCHIVE_DELETE,
    note: "Research country-turn panel. Export span cap is 480 turns; the export rejects windows older than this live boundary.",
  },
  {
    collection: "securityTelemetry",
    batchLimit: 256,
    timeKey: "turn",
    windowTurns: RESEARCH_TELEMETRY_RETENTION_TURNS,
    mode: RetentionMode.ARCHIVE_DELETE,
    note: "Research whole-market securities rows (about 600 B per security). Same window as the country panel.",
  },
  // Guard a row used by live balance calculations.
  {
    collection: "corporationHistory",
    batchLimit: 60_000,
    timeKey: "turn",
    windowTurns: 168,
    mode: RetentionMode.ARCHIVE_DELETE_GUARD,
    guard: { groupField: "corporationId", kind: "MAX_PER_GROUP" },
    note: "Per-corp latest row feeds live IMF-cap, dividend and tax math.",
  },
  {
    collection: "portfolioHistory",
    batchLimit: 10_000,
    timeKey: "turn",
    windowTurns: 168,
    mode: RetentionMode.ARCHIVE_DELETE_GUARD,
    guard: { groupField: "characterId", kind: "MIN_PER_GROUP" },
    note: "Per-character earliest row is the capital-gains cost-basis baseline.",
  },
  {
    collection: "analyticsRecords",
    timeKey: "value",
    windowTurns: 2160,
    mode: RetentionMode.ARCHIVE_DELETE,
    batchLimit: BOUNDED_RETENTION_ROWS_PER_PASS,
    note: "Old PostHog delivery claims. Activation anchors and wealth records are live state.",
  },
  {
    collection: "turnLogs",
    timeKey: "turn",
    windowTurns: 2160,
    mode: RetentionMode.ARCHIVE_DELETE,
    batchLimit: BOUNDED_RETENTION_ROWS_PER_PASS,
    note: "Keep recent diagnostics and the current iteration's clock recovery anchor.",
  },
  {
    collection: "corporationPortfolioHistory",
    timeKey: "turn",
    windowTurns: 720,
    mode: RetentionMode.ARCHIVE_DELETE,
    batchLimit: BOUNDED_RETENTION_ROWS_PER_PASS,
    note: "Keep the latest 500 chart rows per corporation and all recent reconciliation rows.",
  },
  {
    collection: "wealthListHistory",
    timeKey: "turn",
    windowTurns: 168,
    mode: RetentionMode.ARCHIVE_DELETE,
    batchLimit: BOUNDED_RETENTION_ROWS_PER_PASS,
    note: "Keep the comparison snapshot even when an exchange has sparse history.",
  },
  {
    collection: "indexFundSnapshots",
    timeKey: "turn",
    windowTurns: 72,
    mode: RetentionMode.DOWNSAMPLE,
    keepEveryK: DEFAULT_KEEP_EVERY_K,
    batchLimit: BOUNDED_RETENTION_ROWS_PER_PASS,
    note: "NAV time series. The window covers navChange1/24/48.",
  },
  {
    collection: "orgRegLedger",
    timeKey: "turn",
    windowTurns: 72,
    mode: RetentionMode.DOWNSAMPLE,
    keepEveryK: DEFAULT_KEEP_EVERY_K,
    batchLimit: BOUNDED_RETENTION_ROWS_PER_PASS,
    note: "Only a 24-turn sparkline is read; current Reg lives on statePartyOrg.",
  },
  {
    collection: "partyPoliticalStrengthLedger",
    timeKey: "turn",
    windowTurns: 72,
    mode: RetentionMode.DOWNSAMPLE,
    keepEveryK: DEFAULT_KEEP_EVERY_K,
    batchLimit: BOUNDED_RETENTION_ROWS_PER_PASS,
    note: "Audit-redundant; PS balance lives on politicalParties.politicalStrength.",
  },
  {
    collection: "actionLogs",
    timeKey: "turn",
    windowTurns: 168,
    mode: RetentionMode.ARCHIVE_DELETE,
    note: "Keep raw recent actions. Older actions have a compact lifetime read model and a verified encrypted archive.",
  },
  {
    collection: "primarySnapshots",
    timeKey: "recordedAt",
    windowDays: retentionConfig.primarySnapshotDays,
    mode: RetentionMode.ARCHIVE_DELETE,
    batchLimit: BOUNDED_RETENTION_ROWS_PER_PASS,
    note: "Archive historical primary charts beyond the live wall-clock window.",
  },
] as const satisfies readonly (RetentionPolicyOptions & RetentionWindow)[];

export type RetentionCollection = (typeof policies)[number]["collection"];
export type RetentionPolicy = RetentionPolicyOptions &
  RetentionWindow & { collection: RetentionCollection };
export const RETENTION_POLICIES: readonly RetentionPolicy[] = policies;
