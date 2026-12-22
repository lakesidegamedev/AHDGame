import { ObjectId, type Db } from "mongodb";
import * as Sentry from "@sentry/nextjs";
import type {
  ShareTradeHistory,
  ShareTradeKind,
  ShareTradeParty,
  ShareTradeStructureChangeMeta,
} from "@/lib/db/types/shareTradeHistory";
import type { CurrencyCode } from "@/lib/constants/currencies";
import { unboundDb } from "@/lib/db/sessionDb";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { shareTradeHistoryCollection } from "@/lib/db/repositories/shareTradeHistory";

const STRUCTURE_CHANGE_KINDS = new Set<ShareTradeKind>(["stock_split", "reverse_split"]);
const MARKET_TRADE_KINDS = new Set<ShareTradeKind>([
  "market_buy",
  "market_sell",
  "limit_fill",
  "peer_fill",
]);

async function awardMarketDebutForTrades(
  db: Db,
  inputs: ReadonlyArray<RecordShareTradeInput>
): Promise<void> {
  const charIds = new Map<string, ObjectId>();
  for (const input of inputs) {
    if (!MARKET_TRADE_KINDS.has(input.kind)) continue;
    if (input.from?.characterId) {
      charIds.set(input.from.characterId.toString(), input.from.characterId);
    }
    if (input.to?.characterId) {
      charIds.set(input.to.characterId.toString(), input.to.characterId);
    }
  }
  if (charIds.size === 0) return;
  try {
    const cleanDb = unboundDb(db);
    const chars = await charactersCollection(cleanDb)
      .find({ _id: { $in: [...charIds.values()] } }, { projection: { _id: 1, userId: 1 } })
      .toArray();
    if (chars.length === 0) return;
    const { awardAchievement } = await import("@/lib/achievements");
    await Promise.all(
      chars
        .filter((c) => Boolean(c.userId))
        .map((c) => awardAchievement(c.userId, "market_debut", c._id))
    );
  } catch {
    // Best-effort achievement hook.
  }
}

export interface RecordShareTradeInput {
  corporationId: ShareTradeHistory["corporationId"];
  kind: ShareTradeKind;
  turn: number;
  shares: number;
  pricePerShareAnchor: number;
  from: ShareTradeParty | null;
  to: ShareTradeParty | null;
  corpCurrencyCode?: CurrencyCode;
  note?: string;
  createdAt?: Date;
  /** Set for `stock_split` and `reverse_split` rows. */
  structureChange?: ShareTradeStructureChangeMeta;
}

function buildShareTradeDocument(input: RecordShareTradeInput): Omit<ShareTradeHistory, "_id"> {
  const isStructureChange = STRUCTURE_CHANGE_KINDS.has(input.kind);
  const totalAnchor = isStructureChange
    ? 0
    : Math.round(input.shares * input.pricePerShareAnchor * 100) / 100;
  if (
    !isStructureChange &&
    (![input.shares, input.pricePerShareAnchor, totalAnchor].every(Number.isFinite) ||
      input.shares < 0 ||
      input.pricePerShareAnchor < 0)
  ) {
    throw new Error("Trade audit requires finite nonnegative shares, price and total");
  }
  return {
    corporationId: input.corporationId,
    kind: input.kind,
    turn: input.turn,
    createdAt: input.createdAt ?? new Date(),
    shares: isStructureChange ? 0 : input.shares,
    pricePerShareAnchor: isStructureChange ? 0 : input.pricePerShareAnchor,
    totalAnchor,
    from: input.from,
    to: input.to,
    ...(input.corpCurrencyCode ? { corpCurrencyCode: input.corpCurrencyCode } : {}),
    ...(input.note ? { note: input.note } : {}),
    ...(input.structureChange ? { structureChange: input.structureChange } : {}),
  };
}

/** Convergent-insert outcome for one trade-history row. */
export type RecordShareTradeOutcome = "applied" | "already-applied" | "failed";

function isDuplicateKeyError(error: unknown): boolean {
  return !!error && typeof error === "object" && (error as { code?: unknown }).code === 11000;
}

/**
 * Insert a trade-history row. Best-effort: logs to Sentry on failure rather
 * than throwing so it can never roll back the share-movement it audits.
 * Accepts a caller-supplied `_id` so keyed flows can re-insert
 * the same row convergently after a crash: a duplicate `_id` reports
 * `already-applied` instead of logging a Sentry error.
 */
export async function recordShareTrade(
  db: Db,
  input: RecordShareTradeInput,
  options?: { _id?: ObjectId }
): Promise<RecordShareTradeOutcome> {
  if (input.shares === 0 && !STRUCTURE_CHANGE_KINDS.has(input.kind)) return "applied";
  try {
    await shareTradeHistoryCollection<ShareTradeHistory>(db).insertOne({
      ...buildShareTradeDocument(input),
      _id: options?._id ?? new ObjectId(),
    });
    void awardMarketDebutForTrades(db, [input]);
    return "applied";
  } catch (err) {
    if (isDuplicateKeyError(err)) return "already-applied";
    Sentry.captureException(err, { tags: { module: "shareTradeHistory" } });
    return "failed";
  }
}

/** Best-effort batch form for turn paths that already collect several fills. */
export async function recordShareTrades(db: Db, inputs: RecordShareTradeInput[]): Promise<void> {
  if (inputs.length === 0) return;
  const documents: Omit<ShareTradeHistory, "_id">[] = [];
  for (const input of inputs) {
    if (input.shares === 0 && !STRUCTURE_CHANGE_KINDS.has(input.kind)) continue;
    try {
      documents.push(buildShareTradeDocument(input));
    } catch (err) {
      Sentry.captureException(err, { tags: { module: "shareTradeHistory" } });
    }
  }
  if (documents.length === 0) return;
  try {
    await shareTradeHistoryCollection<Omit<ShareTradeHistory, "_id">>(db).insertMany(documents, {
      ordered: false,
    });
    void awardMarketDebutForTrades(db, inputs);
  } catch (err) {
    Sentry.captureException(err, { tags: { module: "shareTradeHistory" } });
  }
}
