import { ObjectId } from "mongodb";
import type { Corporation } from "@/lib/db/types/corporation";
import { getDb } from "@/lib/mongodb";
import { corporationsCollection } from "@/lib/db/repositories/corporations";

/**
 * Find the shareholder entry for the current user in the given corporation.
 * Checks direct character ownership first, then corporate ownership (where
 * the user is CEO of a corporation that holds shares in this corp).
 * Returns { shares, voterKey } where voterKey is the characterId or "corp:<id>".
 */
export async function findShareholderForUser(
  db: Awaited<ReturnType<typeof getDb>>,
  corporation: Corporation,
  characterId: ObjectId
): Promise<{ shares: number; voterKey: string } | null> {
  const charSh = (corporation.shareholders ?? []).find(
    (sh) => String(sh.characterId) === String(characterId) && (sh.shares ?? 0) > 0
  );
  if (charSh) {
    return { shares: charSh.shares, voterKey: characterId.toString() };
  }
  const managedCorps = await corporationsCollection(db)
    .find(
      { ceoId: characterId, ceoType: { $ne: "npp" }, ceoVacant: { $ne: true } },
      { projection: { _id: 1 } }
    )
    .toArray();
  const holdingCorp = managedCorps.find((mc) =>
    (corporation.shareholders ?? []).some(
      (sh) => String(sh.corporationId) === String(mc._id) && (sh.shares ?? 0) > 0
    )
  );
  if (holdingCorp) {
    const corpSh = (corporation.shareholders ?? []).find(
      (sh) => String(sh.corporationId) === String(holdingCorp._id) && (sh.shares ?? 0) > 0
    );
    if (corpSh) {
      return { shares: corpSh.shares, voterKey: `corp:${holdingCorp._id.toString()}` };
    }
  }
  return null;
}

export function candidateVoteWithdrawalUnsets(
  corporation: Corporation,
  characterId: string,
  seatKeys?: ReadonlySet<string>
): Record<string, ""> {
  const unset: Record<string, ""> = {};
  const supportBySeat = corporation.boardElectionVotes ?? {};
  const opposeBySeat = corporation.boardElectionOpposeVotes ?? {};
  const seats = new Set([...Object.keys(supportBySeat), ...Object.keys(opposeBySeat)]);
  for (const seatKey of seats) {
    if (seatKeys && !seatKeys.has(seatKey)) continue;
    const support = supportBySeat[seatKey] ?? {};
    const oppose = opposeBySeat[seatKey] ?? {};
    let remainingSupport = false;
    let remainingOppose = false;
    for (const [voterKey, candidateId] of Object.entries(support)) {
      if (candidateId === characterId) {
        unset[`boardElectionVotes.${seatKey}.${voterKey}`] = "";
      } else {
        remainingSupport = true;
      }
    }
    for (const [voterKey, candidateId] of Object.entries(oppose)) {
      if (candidateId === characterId) {
        unset[`boardElectionOpposeVotes.${seatKey}.${voterKey}`] = "";
      } else {
        remainingOppose = true;
      }
    }
    if (!remainingSupport && !remainingOppose) {
      unset[`boardElectionVoteOpenedTurn.${seatKey}`] = "";
    }
  }
  return unset;
}

export async function findVoterIdentities(
  db: Awaited<ReturnType<typeof getDb>>,
  corporation: Corporation,
  characterId: ObjectId
): Promise<Array<{ voterKey: string; shares: number; name: string }>> {
  const identities: Array<{ voterKey: string; shares: number; name: string }> = [];
  const charSh = (corporation.shareholders ?? []).find(
    (sh) => String(sh.characterId) === String(characterId) && (sh.shares ?? 0) > 0
  );
  if (charSh) {
    identities.push({
      voterKey: characterId.toString(),
      shares: charSh.shares,
      name: "your own shares",
    });
  }

  const managedCorps = await corporationsCollection(db)
    .find(
      { ceoId: characterId, ceoType: { $ne: "npp" }, ceoVacant: { $ne: true } },
      { projection: { _id: 1, name: 1 } }
    )
    .toArray();
  for (const corp of managedCorps) {
    const corpSh = (corporation.shareholders ?? []).find(
      (sh) => String(sh.corporationId) === String(corp._id) && (sh.shares ?? 0) > 0
    );
    if (corpSh) {
      identities.push({
        voterKey: `corp:${corp._id.toString()}`,
        shares: corpSh.shares,
        name: `${corp.name ?? "your corporation"} shares`,
      });
    }
  }
  return identities;
}
