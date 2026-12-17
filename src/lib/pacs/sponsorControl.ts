import type { ObjectId } from "mongodb";
import type { PoliticalGroupKind } from "@/lib/db/types/politicalGroup";

export function isSponsoredGroup(kind: PoliticalGroupKind): boolean {
  return kind === "party" || kind === "union";
}

export function partySponsorHead(party: {
  chairId?: ObjectId | null;
  viceChairId?: ObjectId | null;
}): ObjectId | null {
  return party.chairId ?? party.viceChairId ?? null;
}

export function unionSponsorHead(union: {
  ownerId?: ObjectId | null;
  ownerType?: "character" | "npp";
}): ObjectId | null {
  return union.ownerId && union.ownerType !== "npp" ? union.ownerId : null;
}
