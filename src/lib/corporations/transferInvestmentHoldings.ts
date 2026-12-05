import type { Db, ObjectId } from "mongodb";
import type { BondHolder, CorporationShareholder } from "@/lib/db/types";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { indexFundPositionsCollection } from "@/lib/db/repositories/indexFundPositions";

export interface InvestmentHoldingsTransferResult {
  transferredSharePositions: number;
  releasedSelfShares: number;
  transferredBondPositions: number;
  releasedSelfBonds: number;
  transferredFundPositions: number;
  transferredImfReceivables: number;
}

function mergeShareholderEntries(
  existing: CorporationShareholder,
  incoming: CorporationShareholder
): CorporationShareholder {
  const existingShares = existing.shares ?? 0;
  const incomingShares = incoming.shares ?? 0;
  const totalShares = existingShares + incomingShares;
  const merged: CorporationShareholder = {
    ...existing,
    shares: totalShares,
  };
  if (
    typeof existing.averageBuyPrice === "number" &&
    Number.isFinite(existing.averageBuyPrice) &&
    typeof incoming.averageBuyPrice === "number" &&
    Number.isFinite(incoming.averageBuyPrice) &&
    totalShares > 0
  ) {
    merged.averageBuyPrice =
      (existing.averageBuyPrice * existingShares + incoming.averageBuyPrice * incomingShares) /
      totalShares;
  }
  return merged;
}

function mergeBondHolderEntries(existing: BondHolder, incoming: BondHolder): BondHolder {
  const existingUnits = existing.units ?? 0;
  const incomingUnits = incoming.units ?? 0;
  const totalUnits = existingUnits + incomingUnits;
  const merged: BondHolder = {
    ...existing,
    units: totalUnits,
  };
  if (
    typeof existing.avgCostPerUnit === "number" &&
    Number.isFinite(existing.avgCostPerUnit) &&
    typeof incoming.avgCostPerUnit === "number" &&
    Number.isFinite(incoming.avgCostPerUnit) &&
    totalUnits > 0
  ) {
    merged.avgCostPerUnit =
      (existing.avgCostPerUnit * existingUnits + incoming.avgCostPerUnit * incomingUnits) /
      totalUnits;
  }
  return merged;
}

/**
 * Transfers all corporate investment holdings from an absorbed corporation (`fromId`)
 * to its acquiring parent (`toId`):
 * - Shares held in other corporations (self-held shares in `toId` are returned to publicFloat)
 * - Unmatured/held bond positions (bonds issued by `toId` or `fromId` are returned to publicFloat)
 * - Index fund positions (merged if `toId` already holds the same fund)
 * - IMF facility receivables where `fromId` is the lender
 */
export async function transferCorporationInvestmentHoldings(
  db: Db,
  {
    fromId,
    toId,
    now = new Date(),
  }: {
    fromId: ObjectId;
    toId: ObjectId;
    now?: Date;
  }
): Promise<InvestmentHoldingsTransferResult> {
  const result: InvestmentHoldingsTransferResult = {
    transferredSharePositions: 0,
    releasedSelfShares: 0,
    transferredBondPositions: 0,
    releasedSelfBonds: 0,
    transferredFundPositions: 0,
    transferredImfReceivables: 0,
  };

  // 1. Shares held by `fromId` in other corporations.
  const heldCorps = await corporationsCollection(db)
    .find({ "shareholders.corporationId": fromId })
    .toArray();

  for (const corp of heldCorps) {
    if (corp._id.equals(fromId)) continue;
    const shareholders = corp.shareholders ?? [];
    const fromEntries = shareholders.filter((s) => s.corporationId?.equals(fromId));
    if (fromEntries.length === 0) continue;

    const incomingTotal = fromEntries.reduce((sum, s) => sum + Math.max(0, s.shares ?? 0), 0);
    if (incomingTotal <= 0) {
      await corporationsCollection(db).updateOne(
        { _id: corp._id },
        {
          $pull: { shareholders: { corporationId: fromId } } as never,
          $set: { updatedAt: now },
        }
      );
      continue;
    }

    // A corporation cannot hold its own shares: return self-held shares to publicFloat.
    if (corp._id.equals(toId)) {
      await corporationsCollection(db).updateOne(
        { _id: corp._id },
        {
          $pull: { shareholders: { corporationId: fromId } } as never,
          $inc: { publicFloat: incomingTotal },
          $set: { updatedAt: now },
        }
      );
      result.releasedSelfShares += incomingTotal;
      continue;
    }

    const withoutFrom = shareholders.filter((s) => !s.corporationId?.equals(fromId));
    const mergedIncoming = fromEntries.reduce((acc, entry) =>
      mergeShareholderEntries(acc, entry)
    );
    const existingToIdx = withoutFrom.findIndex((s) => s.corporationId?.equals(toId));
    const nextShareholders = [...withoutFrom];
    if (existingToIdx >= 0) {
      nextShareholders[existingToIdx] = mergeShareholderEntries(
        nextShareholders[existingToIdx],
        mergedIncoming
      );
    } else {
      nextShareholders.push({
        ...mergedIncoming,
        corporationId: toId,
      });
    }

    await corporationsCollection(db).updateOne(
      { _id: corp._id },
      {
        $set: {
          shareholders: nextShareholders,
          updatedAt: now,
        },
      }
    );
    result.transferredSharePositions += 1;
  }

  // 2. Bonds held by `fromId` as a creditor.
  const heldBonds = await bondsCollection(db)
    .find({ "holders.corporationId": fromId })
    .toArray();

  for (const bond of heldBonds) {
    const holders = bond.holders ?? [];
    const fromEntries = holders.filter((h) => h.corporationId?.equals(fromId));
    if (fromEntries.length === 0) continue;

    const incomingUnits = fromEntries.reduce((sum, h) => sum + Math.max(0, h.units ?? 0), 0);
    if (incomingUnits <= 0) {
      await bondsCollection(db).updateOne(
        { _id: bond._id },
        {
          $pull: { holders: { corporationId: fromId } } as never,
          $set: { updatedAt: now },
        }
      );
      continue;
    }

    // If the bond is issued by `toId` or `fromId`, return units to the bond's publicFloat.
    if (bond.corporationId?.equals(toId) || bond.corporationId?.equals(fromId)) {
      await bondsCollection(db).updateOne(
        { _id: bond._id },
        {
          $pull: { holders: { corporationId: fromId } } as never,
          $inc: { publicFloat: incomingUnits },
          $set: { updatedAt: now },
        }
      );
      result.releasedSelfBonds += incomingUnits;
      continue;
    }

    const withoutFrom = holders.filter((h) => !h.corporationId?.equals(fromId));
    const mergedIncoming = fromEntries.reduce((acc, entry) => mergeBondHolderEntries(acc, entry));
    const existingToIdx = withoutFrom.findIndex((h) => h.corporationId?.equals(toId));
    const nextHolders = [...withoutFrom];
    if (existingToIdx >= 0) {
      nextHolders[existingToIdx] = mergeBondHolderEntries(
        nextHolders[existingToIdx],
        mergedIncoming
      );
    } else {
      nextHolders.push({
        ...mergedIncoming,
        corporationId: toId,
      });
    }

    await bondsCollection(db).updateOne(
      { _id: bond._id },
      {
        $set: {
          holders: nextHolders,
          updatedAt: now,
        },
      }
    );
    result.transferredBondPositions += 1;
  }

  // 3. Index fund positions held by `fromId`.
  const fundPositions = await indexFundPositionsCollection(db)
    .find({ holderKind: "corporation", corporationId: fromId, units: { $gt: 0 } })
    .toArray();

  for (const pos of fundPositions) {
    const existingTo = await indexFundPositionsCollection(db).findOne({
      holderKind: "corporation",
      corporationId: toId,
      fundId: pos.fundId,
    });
    if (existingTo) {
      const totalUnits = existingTo.units + pos.units;
      const mergedLegacyUnits =
        (existingTo.legacyUnits ?? existingTo.units) + (pos.legacyUnits ?? pos.units);
      const avgNavAnchor =
        typeof existingTo.avgNavAnchor === "number" &&
        Number.isFinite(existingTo.avgNavAnchor) &&
        typeof pos.avgNavAnchor === "number" &&
        Number.isFinite(pos.avgNavAnchor) &&
        totalUnits > 0
          ? (existingTo.avgNavAnchor * existingTo.units + pos.avgNavAnchor * pos.units) / totalUnits
          : existingTo.avgNavAnchor;
      await indexFundPositionsCollection(db).updateOne(
        { _id: existingTo._id },
        {
          $set: {
            units: totalUnits,
            legacyUnits: mergedLegacyUnits,
            ...(avgNavAnchor !== undefined ? { avgNavAnchor } : {}),
            updatedAt: now,
          },
        }
      );
      await indexFundPositionsCollection(db).deleteOne({ _id: pos._id });
    } else {
      await indexFundPositionsCollection(db).updateOne(
        { _id: pos._id },
        {
          $set: {
            corporationId: toId,
            updatedAt: now,
          },
        }
      );
    }
    result.transferredFundPositions += 1;
  }

  // 4. IMF facility receivables where `fromId` is the lender.
  const imfRes = await corporationsCollection(db).updateMany(
    {
      imfBailoutActive: true,
      imfBailoutImfCorporationId: fromId,
    },
    {
      $set: {
        imfBailoutImfCorporationId: toId,
        updatedAt: now,
      },
    }
  );
  result.transferredImfReceivables = imfRes.modifiedCount ?? 0;

  return result;
}
