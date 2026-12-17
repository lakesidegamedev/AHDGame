import type { AnyBulkWriteOperation, Db, ObjectId } from "mongodb";
import type { Bond, BondHolder } from "@/lib/db/types/bond";
import type { Corporation, Shareholder } from "@/lib/db/types/corporation";
import type { IndexFundPosition } from "@/lib/db/types/indexFund";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { indexFundPositionsCollection } from "@/lib/db/repositories/indexFundPositions";
import { planSelfHeldShareRelease, weightedAverageCost } from "./rules/investmentHoldingsTransfer";

export interface InvestmentHoldingsTransferResult {
  transferredSharePositions: number;
  releasedSelfShares: number;
  transferredBondPositions: number;
  releasedSelfBonds: number;
  transferredFundPositions: number;
  transferredImfReceivables: number;
}

function mergeShareholderEntries(existing: Shareholder, incoming: Shareholder): Shareholder {
  const existingShares = existing.shares ?? 0;
  const incomingShares = incoming.shares ?? 0;
  const totalShares = existingShares + incomingShares;
  const avgCostPerShare = weightedAverageCost(
    existing.avgCostPerShare,
    existingShares,
    incoming.avgCostPerShare,
    incomingShares
  );
  return {
    ...existing,
    shares: totalShares,
    ...(avgCostPerShare !== undefined ? { avgCostPerShare } : {}),
  };
}

function mergeBondHolderEntries(existing: BondHolder, incoming: BondHolder): BondHolder {
  const existingUnits = existing.units ?? 0;
  const incomingUnits = incoming.units ?? 0;
  const totalUnits = existingUnits + incomingUnits;
  const avgCostPerUnit = weightedAverageCost(
    existing.avgCostPerUnit,
    existingUnits,
    incoming.avgCostPerUnit,
    incomingUnits
  );
  return {
    ...existing,
    units: totalUnits,
    ...(avgCostPerUnit !== undefined ? { avgCostPerUnit } : {}),
  };
}

/**
 * Transfers all corporate investment holdings from an absorbed corporation (`fromId`)
 * to its surviving corporation (`toId`) using batched reads and writes:
 * - Shares held in other corporations (self-held shares in `toId` return to `publicFloat`
 *   on public survivors or retire from `totalShares` on private survivors)
 * - Unmatured/held bond positions (bonds issued by `toId` or `fromId` return to `publicFloat`)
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
    .find(
      { "shareholders.corporationId": fromId },
      { projection: { _id: 1, shareholders: 1, isPrivate: 1, totalShares: 1, publicFloat: 1 } }
    )
    .toArray();

  const corpOps: AnyBulkWriteOperation<Corporation>[] = [];
  for (const corp of heldCorps) {
    if (corp._id.equals(fromId)) continue;
    const shareholders = corp.shareholders ?? [];
    const fromEntries = shareholders.filter((s) => s.corporationId?.equals(fromId));
    if (fromEntries.length === 0) continue;

    const incomingTotal = fromEntries.reduce((sum, s) => sum + Math.max(0, s.shares ?? 0), 0);
    if (incomingTotal <= 0) {
      corpOps.push({
        updateOne: {
          filter: { _id: corp._id },
          update: {
            $pull: { shareholders: { corporationId: fromId } } as never,
            $set: { updatedAt: now },
          },
        },
      });
      continue;
    }

    // A corporation cannot hold its own shares.
    if (corp._id.equals(toId)) {
      const release = planSelfHeldShareRelease({
        isPrivate: corp.isPrivate === true,
        totalShares: corp.totalShares ?? 0,
        incomingShares: incomingTotal,
      });
      corpOps.push({
        updateOne: {
          filter: { _id: corp._id },
          update: {
            $pull: { shareholders: { corporationId: fromId } } as never,
            $inc:
              release.mode === "retire"
                ? { totalShares: -release.shares }
                : { publicFloat: release.shares },
            $set: { updatedAt: now },
          },
        },
      });
      result.releasedSelfShares += release.shares;
      continue;
    }

    const withoutFrom = shareholders.filter((s) => !s.corporationId?.equals(fromId));
    const mergedIncoming = fromEntries.reduce((acc, entry) => mergeShareholderEntries(acc, entry));
    const existingToIdx = withoutFrom.findIndex((s) => s.corporationId?.equals(toId));
    const nextShareholders = [...withoutFrom];
    if (existingToIdx >= 0) {
      nextShareholders[existingToIdx] = mergeShareholderEntries(
        nextShareholders[existingToIdx],
        mergedIncoming
      );
    } else {
      const reassigned: Shareholder = {
        ...mergedIncoming,
        corporationId: toId,
      };
      delete reassigned.superShares;
      nextShareholders.push(reassigned);
    }

    corpOps.push({
      updateOne: {
        filter: { _id: corp._id },
        update: {
          $set: {
            shareholders: nextShareholders,
            updatedAt: now,
          },
        },
      },
    });
    result.transferredSharePositions += 1;
  }
  if (corpOps.length > 0) {
    await corporationsCollection(db).bulkWrite(corpOps);
  }

  // 2. Bonds held by `fromId` as a creditor.
  const heldBonds = await bondsCollection(db)
    .find(
      { "holders.corporationId": fromId },
      { projection: { _id: 1, corporationId: 1, holders: 1, publicFloat: 1 } }
    )
    .toArray();

  const bondOps: AnyBulkWriteOperation<Bond>[] = [];
  for (const bond of heldBonds) {
    const holders = bond.holders ?? [];
    const fromEntries = holders.filter((h) => h.corporationId?.equals(fromId));
    if (fromEntries.length === 0) continue;

    const incomingUnits = fromEntries.reduce((sum, h) => sum + Math.max(0, h.units ?? 0), 0);
    if (incomingUnits <= 0) {
      bondOps.push({
        updateOne: {
          filter: { _id: bond._id },
          update: {
            $pull: { holders: { corporationId: fromId } } as never,
            $set: { updatedAt: now },
          },
        },
      });
      continue;
    }

    // If the bond is issued by `toId` or `fromId`, return units to the bond's publicFloat.
    if (bond.corporationId?.equals(toId) || bond.corporationId?.equals(fromId)) {
      bondOps.push({
        updateOne: {
          filter: { _id: bond._id },
          update: {
            $pull: { holders: { corporationId: fromId } } as never,
            $inc: { publicFloat: incomingUnits },
            $set: { updatedAt: now },
          },
        },
      });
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

    bondOps.push({
      updateOne: {
        filter: { _id: bond._id },
        update: {
          $set: {
            holders: nextHolders,
            updatedAt: now,
          },
        },
      },
    });
    result.transferredBondPositions += 1;
  }
  if (bondOps.length > 0) {
    await bondsCollection(db).bulkWrite(bondOps);
  }

  // 3. Index fund positions held by `fromId`.
  const fundPositions = await indexFundPositionsCollection(db)
    .find({ holderKind: "corporation", corporationId: fromId, units: { $gt: 0 } })
    .toArray();

  if (fundPositions.length > 0) {
    const existingToPositions = await indexFundPositionsCollection(db)
      .find({
        holderKind: "corporation",
        corporationId: toId,
        fundId: { $in: fundPositions.map((p) => p.fundId) },
      })
      .toArray();
    const existingByFund = new Map(existingToPositions.map((p) => [p.fundId.toString(), p]));
    const fundOps: AnyBulkWriteOperation<IndexFundPosition>[] = [];

    for (const pos of fundPositions) {
      const existingTo = existingByFund.get(pos.fundId.toString());
      if (existingTo) {
        const totalUnits = existingTo.units + pos.units;
        const mergedLegacyUnits =
          (existingTo.legacyUnits ?? existingTo.units) + (pos.legacyUnits ?? pos.units);
        const avgNavAnchor = weightedAverageCost(
          existingTo.avgNavAnchor,
          existingTo.units,
          pos.avgNavAnchor,
          pos.units
        );
        fundOps.push({
          updateOne: {
            filter: { _id: existingTo._id },
            update: {
              $set: {
                units: totalUnits,
                legacyUnits: mergedLegacyUnits,
                ...(avgNavAnchor !== undefined ? { avgNavAnchor } : {}),
                updatedAt: now,
              },
            },
          },
        });
        fundOps.push({
          deleteOne: {
            filter: { _id: pos._id },
          },
        });
      } else {
        fundOps.push({
          updateOne: {
            filter: { _id: pos._id },
            update: {
              $set: {
                corporationId: toId,
                updatedAt: now,
              },
            },
          },
        });
      }
      result.transferredFundPositions += 1;
    }

    if (fundOps.length > 0) {
      await indexFundPositionsCollection(db).bulkWrite(fundOps);
    }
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
