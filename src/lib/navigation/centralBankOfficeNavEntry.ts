import type { ObjectId } from "mongodb";
import { centralBankUrl } from "@/lib/urls";

/** Nav-entry shape for a seated Central Bank Chair or FOMC / rate committee governor. */
export interface CentralBankOfficeNavEntry {
  countryCode: string;
  role: "chair" | "governor";
  href: string;
}

/** Minimal `centralBanks` document fields needed to resolve a character's bank seat. */
export interface CentralBankSeatDoc {
  countryId: string;
  chairCharacterId?: ObjectId | string | null;
  chairMode?: string;
  fomcBoard?: Array<{
    isChair?: boolean;
    occupantType?: string;
    characterId?: ObjectId | string | null;
  }>;
}

/**
 * Resolve the viewer's central bank chair or FOMC/committee governor seat into
 * a nav shortcut, or null when they hold no seat.
 */
export function resolveCentralBankOfficeNavEntry(
  bank: CentralBankSeatDoc | null | undefined,
  characterId: ObjectId | string | null | undefined
): CentralBankOfficeNavEntry | null {
  if (!bank || !characterId) return null;
  const charId = characterId.toString();

  const isSittingChair =
    bank.chairMode !== "npp" &&
    bank.chairCharacterId != null &&
    bank.chairCharacterId.toString() === charId;

  const boardSeat = bank.fomcBoard?.find(
    (seat) =>
      seat.occupantType === "player" &&
      seat.characterId != null &&
      seat.characterId.toString() === charId
  );

  if (!isSittingChair && !boardSeat) return null;

  const role: "chair" | "governor" = isSittingChair || boardSeat?.isChair ? "chair" : "governor";
  const baseHref = centralBankUrl(bank.countryId);
  return {
    countryCode: bank.countryId.toLowerCase(),
    role,
    href: role === "governor" ? `${baseHref}?tab=committee` : baseHref,
  };
}

/** Translation key under `nav` for the central bank shortcut label. */
export function centralBankOfficeLabelKey(entry: CentralBankOfficeNavEntry): string {
  if (entry.countryCode === "us") {
    return entry.role === "chair"
      ? "menus.nation.federalReserve"
      : "menus.nation.federalReserveFomc";
  }
  return entry.role === "chair"
    ? "menus.nation.centralBankSeat"
    : "menus.nation.centralBankCommittee";
}
