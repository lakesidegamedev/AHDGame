import { ObjectId, type Db } from "mongodb";
import type { StateBill } from "@/lib/db/types";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { stateBillsCollection } from "@/lib/db/repositories/stateBills";
import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";
import { partyPoliticalStrengthLedgerCollection } from "@/lib/db/repositories/partyPoliticalStrengthLedger";
import { activeUserIds } from "@/lib/players/playerActivity";
import { effectiveStatePsCap } from "@/lib/politicalStrength/strengthConstants";
import { boundSession } from "@/lib/db/sessionDb";

type Payer = NonNullable<StateBill["proposalPartyStrength"]>;

/** Batch the same active-member cap inputs used by state party regeneration. */
export async function loadStatePartyRefundCaps(
  db: Db,
  payers: readonly Payer[],
  now: Date
): Promise<Map<string, number>> {
  if (!payers.length) return new Map();
  const states = [...new Set(payers.map((payer) => payer.stateId))];
  const members = await charactersCollection(db)
    .find({ homeState: { $in: states } }, { projection: { homeState: 1, party: 1, userId: 1 } })
    .toArray();
  const userIds = members.flatMap((member) => (member.userId ? [member.userId] : []));
  const active = await activeUserIds(db, userIds, now);
  const activeKeys = new Set(
    members
      .filter((member) => member.userId && active.has(member.userId.toString()))
      .map((member) => `${member.homeState}_${member.party}`)
  );
  return new Map(
    payers.map((payer) => [
      payer.statePartyOrgId,
      effectiveStatePsCap(activeKeys.has(`${payer.stateId}_${payer.partyId}`)),
    ])
  );
}

/** The bill marker, original pool credit, and ledger row commit together. */
export async function refundStatePartyStrength(
  db: Db,
  bill: StateBill,
  turn: number,
  now: Date,
  cap?: number
): Promise<void> {
  const payer = bill.proposalPartyStrength;
  if (!payer || payer.refunded) return;
  if (!Number.isFinite(payer.amount) || payer.amount <= 0)
    throw new Error("Invalid state party bill refund amount");
  if (!boundSession(db))
    throw new Error("State party bill refund requires an enactment transaction");
  const resolvedCap =
    cap ?? (await loadStatePartyRefundCaps(db, [payer], now)).get(payer.statePartyOrgId);
  if (resolvedCap == null) throw new Error("State party refund cap unavailable");
  const pool = await statePartyOrgCollection(db).findOne({
    _id: payer.statePartyOrgId,
    countryId: payer.countryId,
    stateId: payer.stateId,
    partyId: payer.partyId,
  });
  if (!pool) throw new Error("Original state party refund pool is missing");
  const claimed = await stateBillsCollection(db).updateOne(
    { _id: bill._id, "proposalPartyStrength.refunded": { $ne: true } },
    { $set: { "proposalPartyStrength.refunded": true } }
  );
  if (claimed.modifiedCount !== 1) return;
  const balance = pool.politicalStrength ?? 0;
  if (!Number.isFinite(balance) || balance < 0 || !Number.isFinite(resolvedCap) || resolvedCap < 0)
    throw new Error("Invalid state party refund balance or cap");
  const credit = Math.min(payer.amount, Math.max(0, resolvedCap - balance));
  const updated = await statePartyOrgCollection(db).updateOne(
    { _id: pool._id, politicalStrength: balance },
    { $inc: { politicalStrength: credit }, $set: { updatedAt: now } }
  );
  if (updated.matchedCount !== 1) throw new Error("State party refund balance changed");
  await partyPoliticalStrengthLedgerCollection(db).insertOne({
    _id: new ObjectId(),
    countryId: payer.countryId,
    stateId: payer.stateId,
    partyId: payer.partyId,
    turn,
    source: "refund",
    action: "propose-state-bill-npp",
    delta: credit,
    value: balance + credit,
    createdAt: now,
  });
}
