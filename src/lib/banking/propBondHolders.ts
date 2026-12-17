import { ObjectId, type Db } from "mongodb";
import type { BondHolder } from "@/lib/db/types/bond";
import { BOND_UNIT_FACE_VALUE } from "@/lib/db/types/bond";
import { bondsCollection } from "@/lib/db/repositories/bonds";

/**
 * Keeps bond `publicFloat` and `holders` rows in step with `bankCharter.propBook`.
 * Stamps `bankPropBook: true` so coupons credit `bankCharter.cashReserves`,
 * guarded by the exact `publicFloat` read to prevent concurrent double-spends.
 */

export type PropBondHolderResult = { ok: true; publicFloat: number } | { ok: false; error: string };

function findBankRowIndex(holders: BondHolder[], bankId: ObjectId): number {
  const id = bankId.toString();
  const marked = holders.findIndex(
    (holder) => holder.corporationId?.toString() === id && holder.bankPropBook === true
  );
  if (marked >= 0) return marked;
  // A bank that bought this bond through the ordinary corporate route (or whose
  // holder row was registered by a repair) has an unmarked row. Reuse it rather
  // than opening a second row for the same corporation, and stamp the marker so
  // the next coupon has one row to pay.
  return holders.findIndex((holder) => holder.corporationId?.toString() === id);
}

function unitPrice(bond: { faceValue?: number; marketPrice?: number }): number {
  const face =
    Number.isFinite(bond.faceValue) && (bond.faceValue ?? 0) > 0
      ? (bond.faceValue as number)
      : BOND_UNIT_FACE_VALUE;
  const price =
    Number.isFinite(bond.marketPrice) && (bond.marketPrice ?? 0) > 0
      ? (bond.marketPrice as number)
      : 1;
  return face * price;
}

/** Reserve `units` from the bond's public float for a bank prop-book buy. */
export async function reservePropBondUnits(
  db: Db,
  bondId: ObjectId,
  bankId: ObjectId,
  units: number,
  now: Date
): Promise<PropBondHolderResult> {
  const normalizedBankId = new ObjectId(bankId);
  const bonds = bondsCollection(db);
  const bond = await bonds.findOne(
    { _id: bondId },
    { projection: { holders: 1, publicFloat: 1, faceValue: 1, marketPrice: 1, matured: 1 } }
  );
  if (!bond) return { ok: false, error: "Bond not found" };
  if (bond.matured) return { ok: false, error: "Bond has already matured" };

  const float = bond.publicFloat ?? 0;
  if (!(units <= float + 1e-9)) {
    return { ok: false, error: `Only ${Math.max(0, float)} bond units are available to buy` };
  }

  const holders: BondHolder[] = (bond.holders ?? []).map((holder) => ({ ...holder }));
  const index = findBankRowIndex(holders, normalizedBankId);
  const price = unitPrice(bond);
  const previousUnits = index >= 0 ? holders[index]!.units : 0;
  const previousAvg = index >= 0 ? holders[index]!.avgCostPerUnit : undefined;
  const storedCorpId = index >= 0 ? holders[index]!.corporationId : undefined;
  const avgCostPerUnit =
    typeof previousAvg === "number" && previousUnits > 0
      ? (previousAvg * previousUnits + price * units) / (previousUnits + units)
      : price;

  if (index >= 0) {
    holders[index] = {
      ...holders[index]!,
      corporationId: normalizedBankId,
      units: previousUnits + units,
      avgCostPerUnit,
      bankPropBook: true,
    };
  } else {
    holders.push({ corporationId: normalizedBankId, units, avgCostPerUnit, bankPropBook: true });
  }

  const guard =
    index >= 0
      ? {
          _id: bondId,
          publicFloat: bond.publicFloat,
          holders: { $elemMatch: { corporationId: storedCorpId, units: previousUnits } },
        }
      : {
          _id: bondId,
          publicFloat: bond.publicFloat,
          holders: {
            $not: {
              $elemMatch: {
                corporationId: { $in: [normalizedBankId, normalizedBankId.toString()] },
              },
            },
          },
        };

  const result = await bonds.updateOne(guard, {
    $set: { holders, updatedAt: now },
    $inc: { publicFloat: -units },
  });
  if (result.matchedCount === 0) {
    return { ok: false, error: "Bond float changed; request a new quote" };
  }
  return { ok: true, publicFloat: float - units };
}

/** Return prop-book units to the public float when the bank sells them. */
export async function releasePropBondUnits(
  db: Db,
  bondId: ObjectId,
  bankId: ObjectId,
  units: number,
  now: Date
): Promise<PropBondHolderResult> {
  const normalizedBankId = new ObjectId(bankId);
  const bonds = bondsCollection(db);
  const bond = await bonds.findOne(
    { _id: bondId },
    { projection: { holders: 1, publicFloat: 1, matured: 1 } }
  );
  if (!bond) return { ok: false, error: "Bond not found" };
  if (bond.matured) return { ok: false, error: "Bond has already matured" };

  const holders: BondHolder[] = (bond.holders ?? []).map((holder) => ({ ...holder }));
  const index = findBankRowIndex(holders, normalizedBankId);
  if (index < 0) {
    return { ok: false, error: "The bank holds no units of this bond" };
  }
  const storedCorpId = holders[index]!.corporationId;
  const wasPropMarked = holders[index]!.bankPropBook === true;
  const held = holders[index]!.units;
  if (units > held + 1e-9) {
    return { ok: false, error: "Cannot sell more bond units than the bank holds" };
  }

  const remaining = held - units;
  const publicFloatInc = units > held ? held : units;
  if (remaining <= 1e-9) holders.splice(index, 1);
  else {
    holders[index] = {
      ...holders[index]!,
      corporationId: normalizedBankId,
      units: remaining,
      bankPropBook: true,
    };
  }

  const result = await bonds.updateOne(
    {
      _id: bondId,
      publicFloat: bond.publicFloat,
      holders: {
        $elemMatch: {
          corporationId: storedCorpId,
          units: held,
          ...(wasPropMarked ? { bankPropBook: true } : {}),
        },
      },
    },
    { $set: { holders, updatedAt: now }, $inc: { publicFloat: publicFloatInc } }
  );
  if (result.matchedCount === 0) {
    return { ok: false, error: "Bond float changed; request a new quote" };
  }
  return { ok: true, publicFloat: (bond.publicFloat ?? 0) + publicFloatInc };
}
