import { removeEmptyShareholder } from "./rules/removeEmptyShareholder";
import { weightedPositionCredit } from "./rules/weightedPositionCredit";
import type { ClientSession, Db } from "mongodb";
import { ObjectId } from "mongodb";
import type { Corporation } from "@/lib/db/types/corporation";
import { updatePersonalHolding, type PersonalHoldingChange } from "./personalHoldingOps";
import { corporationsCollection } from "@/lib/db/repositories/corporations";

/**
 * Atomic shareholder operations.
 *
 * Every helper uses MongoDB's positional operator (`$`) or `$push` / `$pull`
 * so that concurrent share operations on different shareholders never
 * clobber each other (no more read-modify-write on the entire array).
 */

function mongoOptions(opts?: { session?: ClientSession }): { session: ClientSession } | undefined {
  return opts?.session ? { session: opts.session } : undefined;
}

export type CreditSharesOpts = {
  holdingChange?: PersonalHoldingChange;
  /**
   * ₳ anchor price per share for this credit (purchase / trade fill).
   * When set, updates weighted-average `avgCostPerShare` so portfolio unrealized P&L works.
   */
  pricePerShare?: number;
  /**
   * Additional corporation-level filter that must still match when the credit
   * is applied, e.g. `publicFloat: { $gte: shares }` for purchases from the
   * public float.
   */
  guardFilter?: Record<string, unknown>;
  session?: ClientSession;
};

function isGuardedCredit(opts?: CreditSharesOpts | Pick<CreditSharesOpts, "guardFilter">): boolean {
  return Object.keys(opts?.guardFilter ?? {}).length > 0;
}

export type DebitSharesOpts = {
  holdingChange?: PersonalHoldingChange;
  /**
   * When true, the debit only matches holders that still have at least
   * `shares` available. Returns `-1` instead of mutating the position when a
   * concurrent sell/fill already consumed the inventory.
   */
  requireSufficient?: boolean;
  /** Reject a trade priced from a snapshot if the corporation changed. */
  guardFilter?: Record<string, unknown>;
  session?: ClientSession;
};

type ShareholderExtraUpdate = {
  $inc?: Record<string, number>;
  $set?: Record<string, unknown>;
  $unset?: Record<string, "" | 1 | true>;
};

// ── Add / credit shares ────────────────────────────────────────────

/**
 * Atomically credit `shares` to a character's shareholder entry.
 * Creates the entry via `$push` if one does not already exist.
 *
 * `extraUpdate` is merged into the `updateOne` operation so callers can
 * piggy-back `$inc` / `$set` changes (e.g. publicFloat)
 * in a single round-trip.
 *
 * When `opts.pricePerShare` is set, blends into `avgCostPerShare` (same rules as
 * `creditSharesToCorp`). Omit for legacy callers that do not track basis here.
 */
export async function creditShares(
  db: Db,
  corporationId: ObjectId,
  characterId: ObjectId,
  shares: number,
  extraUpdate?: { $inc?: Record<string, number>; $set?: Record<string, unknown> },
  opts?: CreditSharesOpts
): Promise<boolean> {
  if (opts?.holdingChange)
    return (
      (await updatePersonalHolding({
        db,
        corporationId,
        ownerId: characterId,
        ownerKey: "characterId",
        shares,
        credit: true,
        pricePerShare: opts.pricePerShare,
        change: opts.holdingChange,
        extra: extraUpdate,
        guardFilter: opts.guardFilter,
        session: opts.session,
      })) !== null
    );
  const price = opts?.pricePerShare;
  const guardFilter = opts?.guardFilter ?? {};
  let newAvg: number | undefined;
  if (price !== undefined) {
    const targetCorp = await corporationsCollection<Corporation>(db).findOne(
      { _id: corporationId },
      { projection: { shareholders: 1 } }
    );
    const existing = targetCorp?.shareholders?.find(
      (sh) => sh.characterId?.toString() === characterId.toString()
    );
    const existingShares = existing?.shares ?? 0;
    const oldAvg = existing?.avgCostPerShare ?? price;
    newAvg =
      existingShares > 0
        ? (existingShares * oldAvg + shares * price) / (existingShares + shares)
        : price;
  }

  const setPayload =
    newAvg !== undefined
      ? {
          ...(extraUpdate?.$set ?? {}),
          "shareholders.$.avgCostPerShare": newAvg,
        }
      : extraUpdate?.$set;

  // Try to increment an existing entry first (atomic positional update).
  const incResult = await corporationsCollection<Corporation>(db).updateOne(
    { _id: corporationId, ...guardFilter, "shareholders.characterId": characterId },
    {
      $inc: { "shareholders.$.shares": shares, ...extraUpdate?.$inc },
      ...(setPayload ? { $set: setPayload } : {}),
    }
  );

  if (incResult.matchedCount > 0) return true;

  const pushed: { characterId: ObjectId; shares: number; avgCostPerShare?: number } = {
    characterId,
    shares,
  };
  if (price !== undefined) {
    pushed.avgCostPerShare = price;
  }

  const pushResult = await corporationsCollection<Corporation>(db).updateOne(
    {
      _id: corporationId,
      ...guardFilter,
      shareholders: {
        $not: { $elemMatch: { characterId } },
      },
    },
    {
      $push: { shareholders: pushed },
      ...(extraUpdate?.$inc ? { $inc: extraUpdate.$inc } : {}),
      ...(extraUpdate?.$set ? { $set: extraUpdate.$set } : {}),
    }
  );

  if (pushResult.matchedCount > 0) return true;

  const retryCorp = await corporationsCollection<Corporation>(db).findOne(
    { _id: corporationId },
    { projection: { shareholders: 1 } }
  );
  const retryExisting = retryCorp?.shareholders?.find(
    (sh) => sh.characterId?.toString() === characterId.toString()
  );
  if (!retryExisting) return false;
  const retryAvg =
    price !== undefined
      ? (retryExisting.shares * (retryExisting.avgCostPerShare ?? price) + shares * price) /
        (retryExisting.shares + shares)
      : undefined;
  const retrySetPayload =
    retryAvg !== undefined
      ? {
          ...(extraUpdate?.$set ?? {}),
          "shareholders.$.avgCostPerShare": retryAvg,
        }
      : extraUpdate?.$set;
  const retryResult = await corporationsCollection<Corporation>(db).updateOne(
    { _id: corporationId, ...guardFilter, "shareholders.characterId": characterId },
    {
      $inc: { "shareholders.$.shares": shares, ...extraUpdate?.$inc },
      ...(retrySetPayload ? { $set: retrySetPayload } : {}),
    }
  );

  if (retryResult.matchedCount > 0) return true;
  if (isGuardedCredit(opts)) return false;
  throw new Error("Failed to credit character shares after retry");
}

// ── Add / credit shares (imperial character) ─────────────────────

/**
 * Atomically credit `shares` to an imperial character's shareholder entry.
 * Same as creditShares but uses imperialCharacterId field.
 */
export async function creditSharesToImperial(
  db: Db,
  corporationId: ObjectId,
  imperialCharacterId: ObjectId,
  shares: number,
  extraUpdate?: { $inc?: Record<string, number>; $set?: Record<string, unknown> },
  opts?: CreditSharesOpts
): Promise<boolean> {
  if (opts?.holdingChange)
    return (
      (await updatePersonalHolding({
        db,
        corporationId,
        ownerId: imperialCharacterId,
        ownerKey: "imperialCharacterId",
        shares,
        credit: true,
        pricePerShare: opts.pricePerShare,
        change: opts.holdingChange,
        extra: extraUpdate,
        guardFilter: opts.guardFilter,
        session: opts.session,
      })) !== null
    );
  const price = opts?.pricePerShare;
  const guardFilter = opts?.guardFilter ?? {};
  let newAvg: number | undefined;
  if (price !== undefined) {
    const targetCorp = await corporationsCollection<Corporation>(db).findOne(
      { _id: corporationId },
      { projection: { shareholders: 1 } }
    );
    const existing = targetCorp?.shareholders?.find(
      (sh) => sh.imperialCharacterId?.toString() === imperialCharacterId.toString()
    );
    const existingShares = existing?.shares ?? 0;
    const oldAvg = existing?.avgCostPerShare ?? price;
    newAvg =
      existingShares > 0
        ? (existingShares * oldAvg + shares * price) / (existingShares + shares)
        : price;
  }

  const setPayload =
    newAvg !== undefined
      ? {
          ...(extraUpdate?.$set ?? {}),
          "shareholders.$.avgCostPerShare": newAvg,
        }
      : extraUpdate?.$set;

  const incResult = await corporationsCollection<Corporation>(db).updateOne(
    {
      _id: corporationId,
      ...guardFilter,
      "shareholders.imperialCharacterId": imperialCharacterId,
    },
    {
      $inc: { "shareholders.$.shares": shares, ...extraUpdate?.$inc },
      ...(setPayload ? { $set: setPayload } : {}),
    }
  );

  if (incResult.matchedCount > 0) return true;

  const pushed: {
    imperialCharacterId: ObjectId;
    shares: number;
    avgCostPerShare?: number;
  } = { imperialCharacterId, shares };
  if (price !== undefined) {
    pushed.avgCostPerShare = price;
  }

  const pushResult = await corporationsCollection<Corporation>(db).updateOne(
    {
      _id: corporationId,
      ...guardFilter,
      shareholders: {
        $not: { $elemMatch: { imperialCharacterId } },
      },
    },
    {
      $push: { shareholders: pushed },
      ...(extraUpdate?.$inc ? { $inc: extraUpdate.$inc } : {}),
      ...(extraUpdate?.$set ? { $set: extraUpdate.$set } : {}),
    }
  );

  if (pushResult.matchedCount > 0) return true;

  const retryCorp = await corporationsCollection<Corporation>(db).findOne(
    { _id: corporationId },
    { projection: { shareholders: 1 } }
  );
  const retryExisting = retryCorp?.shareholders?.find(
    (sh) => sh.imperialCharacterId?.toString() === imperialCharacterId.toString()
  );
  if (!retryExisting) return false;
  const retryAvg =
    price !== undefined
      ? (retryExisting.shares * (retryExisting.avgCostPerShare ?? price) + shares * price) /
        (retryExisting.shares + shares)
      : undefined;
  const retrySetPayload =
    retryAvg !== undefined
      ? {
          ...(extraUpdate?.$set ?? {}),
          "shareholders.$.avgCostPerShare": retryAvg,
        }
      : extraUpdate?.$set;
  const retryResult = await corporationsCollection<Corporation>(db).updateOne(
    {
      _id: corporationId,
      ...guardFilter,
      "shareholders.imperialCharacterId": imperialCharacterId,
    },
    {
      $inc: { "shareholders.$.shares": shares, ...extraUpdate?.$inc },
      ...(retrySetPayload ? { $set: retrySetPayload } : {}),
    }
  );

  if (retryResult.matchedCount > 0) return true;
  if (isGuardedCredit(opts)) return false;
  throw new Error("Failed to credit imperial shares after retry");
}

// ── Debit / remove shares ──────────────────────────────────────────

/**
 * Atomically debit `shares` from a character's shareholder entry.
 * If the resulting balance is ≤ 0 the entry is removed via `$pull`.
 *
 * Returns the new share count (0 means entry was removed).
 */
export async function debitShares(
  db: Db,
  corporationId: ObjectId,
  characterId: ObjectId,
  shares: number,
  extraUpdate?: ShareholderExtraUpdate,
  opts?: DebitSharesOpts
): Promise<number> {
  if (opts?.holdingChange)
    return (
      (await updatePersonalHolding({
        db,
        corporationId,
        ownerId: characterId,
        ownerKey: "characterId",
        shares,
        credit: false,
        change: opts.holdingChange,
        extra: extraUpdate,
        guardFilter: opts.guardFilter,
        session: opts.session,
      })) ?? -1
    );
  // Decrement atomically.
  const filter = opts?.requireSufficient
    ? {
        _id: corporationId,
        shareholders: { $elemMatch: { characterId, shares: { $gte: shares } } },
      }
    : { _id: corporationId, "shareholders.characterId": characterId };
  const result = await corporationsCollection<Corporation>(db).findOneAndUpdate(
    filter,
    {
      $inc: { "shareholders.$.shares": -shares, ...extraUpdate?.$inc },
      ...(extraUpdate?.$set ? { $set: extraUpdate.$set } : {}),
      ...(extraUpdate?.$unset ? { $unset: extraUpdate.$unset } : {}),
    },
    // Only the shareholder list is read back, not the whole corporation.
    { returnDocument: "after", projection: { shareholders: 1 }, ...mongoOptions(opts) }
  );

  if (!result) return opts?.requireSufficient ? -1 : 0;

  const entry = result.shareholders?.find(
    (sh) => sh.characterId?.toString() === characterId.toString()
  );
  const remaining = entry?.shares ?? 0;

  // Clean up zero/negative entries.
  if (remaining <= 0) {
    const pullUpdate = removeEmptyShareholder("characterId", characterId);
    const options = mongoOptions(opts);
    if (options) {
      await corporationsCollection<Corporation>(db).updateOne(
        { _id: corporationId },
        pullUpdate,
        options
      );
    } else {
      await corporationsCollection<Corporation>(db).updateOne({ _id: corporationId }, pullUpdate);
    }
    return 0;
  }

  return remaining;
}

// ── Debit / remove shares (imperial character) ───────────────────

/**
 * Atomically debit `shares` from an imperial character's shareholder entry.
 * Same as debitShares but uses imperialCharacterId field.
 * Returns the new share count (0 means entry was removed).
 */
export async function debitSharesFromImperial(
  db: Db,
  corporationId: ObjectId,
  imperialCharacterId: ObjectId,
  shares: number,
  extraUpdate?: ShareholderExtraUpdate,
  opts?: DebitSharesOpts
): Promise<number> {
  if (opts?.holdingChange)
    return (
      (await updatePersonalHolding({
        db,
        corporationId,
        ownerId: imperialCharacterId,
        ownerKey: "imperialCharacterId",
        shares,
        credit: false,
        change: opts.holdingChange,
        extra: extraUpdate,
        guardFilter: opts.guardFilter,
        session: opts.session,
      })) ?? -1
    );
  const filter = opts?.requireSufficient
    ? {
        _id: corporationId,
        shareholders: { $elemMatch: { imperialCharacterId, shares: { $gte: shares } } },
      }
    : { _id: corporationId, "shareholders.imperialCharacterId": imperialCharacterId };
  const result = await corporationsCollection<Corporation>(db).findOneAndUpdate(
    filter,
    {
      $inc: { "shareholders.$.shares": -shares, ...extraUpdate?.$inc },
      ...(extraUpdate?.$set ? { $set: extraUpdate.$set } : {}),
      ...(extraUpdate?.$unset ? { $unset: extraUpdate.$unset } : {}),
    },
    // Only the shareholder list is read back, not the whole corporation.
    { returnDocument: "after", projection: { shareholders: 1 }, ...mongoOptions(opts) }
  );

  if (!result) return opts?.requireSufficient ? -1 : 0;

  const entry = result.shareholders?.find(
    (sh) => sh.imperialCharacterId?.toString() === imperialCharacterId.toString()
  );
  const remaining = entry?.shares ?? 0;

  if (remaining <= 0) {
    const pullUpdate = removeEmptyShareholder("imperialCharacterId", imperialCharacterId);
    const options = mongoOptions(opts);
    if (options) {
      await corporationsCollection<Corporation>(db).updateOne(
        { _id: corporationId },
        pullUpdate,
        options
      );
    } else {
      await corporationsCollection<Corporation>(db).updateOne({ _id: corporationId }, pullUpdate);
    }
    return 0;
  }

  return remaining;
}

// ── Add / credit shares (corporation buyer) ───────────────────────

/**
 * Atomically credit `shares` to a corporation's shareholder entry in the target corp.
 * Reads existing position first to compute weighted average cost basis.
 * Creates the entry via `$push` if one does not already exist.
 *
 * `extraUpdate` is merged into the `updateOne` operation so callers can
 * piggy-back `$inc` / `$set` changes in a single round-trip.
 */
export async function creditSharesToCorp(
  db: Db,
  targetCorpId: ObjectId,
  buyerCorpId: ObjectId,
  shares: number,
  pricePerShare: number,
  extraUpdate?: { $inc?: Record<string, number>; $set?: Record<string, unknown> },
  opts?: Pick<CreditSharesOpts, "guardFilter" | "session">
): Promise<boolean> {
  const result = await corporationsCollection<Corporation>(db).updateOne(
    { _id: targetCorpId, ...(opts?.guardFilter ?? {}) },
    weightedPositionCredit({
      array: "shareholders",
      identityField: "corporationId",
      identity: buyerCorpId,
      shares,
      price: pricePerShare,
      costField: "avgCostPerShare",
      increments: extraUpdate?.$inc,
      set: extraUpdate?.$set,
    }),
    mongoOptions(opts)
  );
  if (result.matchedCount === 1) return true;
  if (isGuardedCredit(opts)) return false;
  throw new Error("Share recipient corporation is unavailable");
}

// ── Debit / remove shares (corporation holder) ────────────────────

/**
 * Atomically debit `shares` from a corporation's shareholder entry.
 * If the resulting balance is ≤ 0 the entry is removed via `$pull`.
 *
 * Returns the new share count (0 means entry was removed).
 */
export async function debitSharesFromCorp(
  db: Db,
  targetCorpId: ObjectId,
  holderCorpId: ObjectId,
  shares: number,
  extraUpdate?: ShareholderExtraUpdate,
  opts?: DebitSharesOpts
): Promise<number> {
  // Decrement atomically.
  const filter = opts?.requireSufficient
    ? {
        _id: targetCorpId,
        shareholders: { $elemMatch: { corporationId: holderCorpId, shares: { $gte: shares } } },
      }
    : { _id: targetCorpId, "shareholders.corporationId": holderCorpId };
  const result = await corporationsCollection<Corporation>(db).findOneAndUpdate(
    filter,
    {
      $inc: { "shareholders.$.shares": -shares, ...extraUpdate?.$inc },
      ...(extraUpdate?.$set ? { $set: extraUpdate.$set } : {}),
      ...(extraUpdate?.$unset ? { $unset: extraUpdate.$unset } : {}),
    },
    // Only the shareholder list is read back, not the whole corporation.
    { returnDocument: "after", projection: { shareholders: 1 }, ...mongoOptions(opts) }
  );

  if (!result) return opts?.requireSufficient ? -1 : 0;

  const entry = result.shareholders?.find(
    (sh) => sh.corporationId?.toString() === holderCorpId.toString()
  );
  const remaining = entry?.shares ?? 0;

  // Clean up zero/negative entries.
  if (remaining <= 0) {
    const pullUpdate = removeEmptyShareholder("corporationId", holderCorpId);
    const options = mongoOptions(opts);
    if (options) {
      await corporationsCollection<Corporation>(db).updateOne(
        { _id: targetCorpId },
        pullUpdate,
        options
      );
    } else {
      await corporationsCollection<Corporation>(db).updateOne({ _id: targetCorpId }, pullUpdate);
    }
    return 0;
  }

  return remaining;
}

// ── Add / credit shares (index fund buyer) ────────────────────────

/**
 * Atomically credit `shares` to an index fund's shareholder entry in the target corp.
 * Fund-held shares are represented directly on corporation cap tables via `fundId`
 * so passive ownership never needs a pseudo-corporation shell.
 */
export async function creditSharesToFund(
  db: Db,
  targetCorpId: ObjectId,
  fundId: ObjectId,
  shares: number,
  pricePerShare: number,
  extraUpdate?: { $inc?: Record<string, number>; $set?: Record<string, unknown> },
  opts?: Pick<CreditSharesOpts, "guardFilter" | "session"> & {
    /**
     * Compatibility hint; cost basis is calculated atomically from the stored cap table.
     */
    knownShareholders?: Corporation["shareholders"];
  }
): Promise<boolean> {
  const result = await corporationsCollection<Corporation>(db).updateOne(
    { _id: targetCorpId, ...(opts?.guardFilter ?? {}) },
    weightedPositionCredit({
      array: "shareholders",
      identityField: "fundId",
      identity: fundId,
      shares,
      price: pricePerShare,
      costField: "avgCostPerShare",
      increments: extraUpdate?.$inc,
      set: extraUpdate?.$set,
    }),
    mongoOptions(opts)
  );
  if (result.matchedCount === 1) return true;
  if (isGuardedCredit(opts)) return false;
  throw new Error("Share recipient corporation is unavailable");
}

// ── Add / credit shares (NPP buyer) ────────────────────────────────

/**
 * Atomically credit `shares` to an NPP's shareholder entry in the target corp.
 * Mirrors `creditSharesToFund` (weighted-average cost basis, guarded float
 * check) — the `nppId` field already existed on `Shareholder` for CEO-owned
 * positions; this is the first writer that credits it for open-market buys.
 */
export async function creditSharesToNpp(
  db: Db,
  targetCorpId: ObjectId,
  nppId: ObjectId,
  shares: number,
  pricePerShare: number,
  extraUpdate?: { $inc?: Record<string, number>; $set?: Record<string, unknown> },
  opts?: Pick<CreditSharesOpts, "guardFilter" | "session">
): Promise<boolean> {
  const result = await corporationsCollection<Corporation>(db).updateOne(
    { _id: targetCorpId, ...(opts?.guardFilter ?? {}) },
    weightedPositionCredit({
      array: "shareholders",
      identityField: "nppId",
      identity: nppId,
      shares,
      price: pricePerShare,
      costField: "avgCostPerShare",
      increments: extraUpdate?.$inc,
      set: extraUpdate?.$set,
    }),
    mongoOptions(opts)
  );
  if (result.matchedCount === 1) return true;
  if (isGuardedCredit(opts)) return false;
  throw new Error("Share recipient corporation is unavailable");
}

// ── Debit / remove shares (NPP holder) ─────────────────────────────

/**
 * Atomically debit `shares` from an NPP's shareholder entry.
 * Mirrors `debitSharesFromFund`. Used by a future NPP sell/rebalance flow;
 * kept alongside the credit half for symmetry.
 */
export async function debitSharesFromNpp(
  db: Db,
  targetCorpId: ObjectId,
  nppId: ObjectId,
  shares: number,
  extraUpdate?: ShareholderExtraUpdate,
  opts?: DebitSharesOpts
): Promise<number> {
  const filter = opts?.requireSufficient
    ? {
        _id: targetCorpId,
        ...opts?.guardFilter,
        shareholders: { $elemMatch: { nppId, shares: { $gte: shares } } },
      }
    : { _id: targetCorpId, ...opts?.guardFilter, "shareholders.nppId": nppId };
  const result = await corporationsCollection<Corporation>(db).findOneAndUpdate(
    filter,
    {
      $inc: { "shareholders.$.shares": -shares, ...extraUpdate?.$inc },
      ...(extraUpdate?.$set ? { $set: extraUpdate.$set } : {}),
      ...(extraUpdate?.$unset ? { $unset: extraUpdate.$unset } : {}),
    },
    // Only the shareholder list is read back, not the whole corporation.
    { returnDocument: "after", projection: { shareholders: 1 }, ...mongoOptions(opts) }
  );

  if (!result) return opts?.requireSufficient ? -1 : 0;

  const entry = result.shareholders?.find((sh) => sh.nppId?.toString() === nppId.toString());
  const remaining = entry?.shares ?? 0;

  if (remaining <= 0) {
    const pullUpdate = removeEmptyShareholder("nppId", nppId);
    const options = mongoOptions(opts);
    if (options) {
      await corporationsCollection<Corporation>(db).updateOne(
        { _id: targetCorpId },
        pullUpdate,
        options
      );
    } else {
      await corporationsCollection<Corporation>(db).updateOne({ _id: targetCorpId }, pullUpdate);
    }
    return 0;
  }

  return remaining;
}

// ── Debit / remove shares (index fund holder) ─────────────────────

/**
 * Atomically debit `shares` from an index fund's shareholder entry.
 * Used by redemption/rebalance flows that sell fund-held stock back to public float.
 */
export async function debitSharesFromFund(
  db: Db,
  targetCorpId: ObjectId,
  fundId: ObjectId,
  shares: number,
  extraUpdate?: ShareholderExtraUpdate,
  opts?: DebitSharesOpts
): Promise<number> {
  const filter = opts?.requireSufficient
    ? {
        _id: targetCorpId,
        shareholders: { $elemMatch: { fundId, shares: { $gte: shares } } },
      }
    : { _id: targetCorpId, "shareholders.fundId": fundId };
  const result = await corporationsCollection<Corporation>(db).findOneAndUpdate(
    filter,
    {
      $inc: { "shareholders.$.shares": -shares, ...extraUpdate?.$inc },
      ...(extraUpdate?.$set ? { $set: extraUpdate.$set } : {}),
      ...(extraUpdate?.$unset ? { $unset: extraUpdate.$unset } : {}),
    },
    // Only the shareholder list is read back, not the whole corporation.
    { returnDocument: "after", projection: { shareholders: 1 }, ...mongoOptions(opts) }
  );

  if (!result) return opts?.requireSufficient ? -1 : 0;

  const entry = result.shareholders?.find((sh) => sh.fundId?.toString() === fundId.toString());
  const remaining = entry?.shares ?? 0;

  if (remaining <= 0) {
    const pullUpdate = removeEmptyShareholder("fundId", fundId);
    const options = mongoOptions(opts);
    if (options) {
      await corporationsCollection<Corporation>(db).updateOne(
        { _id: targetCorpId },
        pullUpdate,
        options
      );
    } else {
      await corporationsCollection<Corporation>(db).updateOne({ _id: targetCorpId }, pullUpdate);
    }
    return 0;
  }

  return remaining;
}
