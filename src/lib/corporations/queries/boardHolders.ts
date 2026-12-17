import type { Db } from "mongodb";
import type { Corporation } from "@/lib/db/types/corporation";
import { charactersCollection } from "@/lib/db/repositories/characters";
import { corporationsCollection } from "@/lib/db/repositories/corporations";
import { imperialCharactersCollection } from "@/lib/db/repositories/imperialCharacters";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { shareholderVotingPower } from "@/lib/corporations/superShares";

/** Who a board seat's voting power belongs to. */
export type BoardHolderKind = "character" | "corporation" | "imperial" | "npp";

/**
 * One named row of the shareholder register, with the display name the board
 * tab shows instead of a generic "Shareholder" label.
 *
 * Corporate holders carry `ceoName`: the CEO who casts the holding
 * corporation's votes. That is the only person who can vote those shares.
 */
export interface BoardHolder {
  kind: BoardHolderKind;
  id: string;
  name: string;
  shares: number;
  superShares: number;
  votingPower: number;
  ceoName?: string | null;
}

/** Name every holder class in the register: characters, corps, imperial, NPP. */
export async function loadBoardHolders(db: Db, corporation: Corporation): Promise<BoardHolder[]> {
  const shareholders = corporation.shareholders ?? [];

  const characterIds = shareholders.flatMap((sh) => (sh.characterId ? [sh.characterId] : []));
  const corporationIds = shareholders.flatMap((sh) => (sh.corporationId ? [sh.corporationId] : []));
  const imperialIds = shareholders.flatMap((sh) =>
    sh.imperialCharacterId ? [sh.imperialCharacterId] : []
  );
  const nppIds = shareholders.flatMap((sh) => (sh.nppId ? [sh.nppId] : []));

  const [characters, holdingCorps, imperials, npps] = await Promise.all([
    characterIds.length > 0
      ? charactersCollection(db)
          .find({ _id: { $in: characterIds } }, { projection: { name: 1 } })
          .toArray()
      : [],
    corporationIds.length > 0
      ? corporationsCollection(db)
          .find({ _id: { $in: corporationIds } }, { projection: { name: 1, ceoId: 1 } })
          .toArray()
      : [],
    imperialIds.length > 0
      ? imperialCharactersCollection(db)
          .find({ _id: { $in: imperialIds } }, { projection: { name: 1 } })
          .toArray()
      : [],
    nppIds.length > 0
      ? nppsCollection(db)
          .find({ _id: { $in: nppIds } }, { projection: { name: 1 } })
          .toArray()
      : [],
  ]);

  const holdingCorpsById = new Map(holdingCorps.map((corp) => [corp._id.toString(), corp]));
  const characterNames = new Map(characters.map((c) => [c._id.toString(), c.name]));
  const imperialNames = new Map(imperials.map((c) => [c._id.toString(), c.name]));
  const nppNames = new Map(npps.map((c) => [c._id.toString(), c.name]));

  const ceoIds = holdingCorps.flatMap((corp) => (corp.ceoId ? [corp.ceoId] : []));
  const ceos =
    ceoIds.length > 0
      ? await charactersCollection(db)
          .find({ _id: { $in: ceoIds } }, { projection: { name: 1 } })
          .toArray()
      : [];
  const ceoNames = new Map(ceos.map((c) => [c._id.toString(), c.name]));

  const rows: BoardHolder[] = [];
  for (const sh of shareholders) {
    if ((sh.shares ?? 0) <= 0) continue;
    const base = {
      shares: sh.shares ?? 0,
      superShares: sh.superShares ?? 0,
      votingPower: shareholderVotingPower(corporation, {
        shares: sh.shares ?? 0,
        superShares: sh.superShares ?? 0,
      }),
    };

    if (sh.characterId) {
      const id = sh.characterId.toString();
      rows.push({
        ...base,
        kind: "character",
        id,
        name: characterNames.get(id) ?? `Character ${id.slice(-6)}`,
      });
      continue;
    }
    if (sh.corporationId) {
      const id = sh.corporationId.toString();
      const holding = holdingCorpsById.get(id);
      rows.push({
        ...base,
        kind: "corporation",
        id,
        name: holding?.name ?? `Corporation ${id.slice(-6)}`,
        ceoName: holding?.ceoId ? (ceoNames.get(holding.ceoId.toString()) ?? null) : null,
      });
      continue;
    }
    if (sh.imperialCharacterId) {
      const id = sh.imperialCharacterId.toString();
      rows.push({
        ...base,
        kind: "imperial",
        id,
        name: imperialNames.get(id) ?? `Imperial ${id.slice(-6)}`,
      });
      continue;
    }
    if (sh.nppId) {
      const id = sh.nppId.toString();
      rows.push({
        ...base,
        kind: "npp",
        id,
        name: nppNames.get(id) ?? `NPP ${id.slice(-6)}`,
      });
    }
    // Index-fund holdings cannot vote in a board election, so they stay out.
  }

  return rows.sort((a, b) => b.votingPower - a.votingPower);
}

/** Seats with no director: they can be filled at the end of this turn. */
export function openBoardSeats(board: Corporation["boardOfDirectors"]): number[] {
  return (board ?? [])
    .filter((seat) => !seat.directorName)
    .map((seat) => seat.seat)
    .sort((a, b) => a - b);
}

/**
 * Turn when the current board loses its next director to term expiry.
 * Null when no seat has a director.
 */
export function nextBoardElectionTurn(board: Corporation["boardOfDirectors"]): number | null {
  const ends = (board ?? [])
    .filter((seat) => seat.directorName)
    .map((seat) => seat.termEndTurn)
    .filter((turn): turn is number => typeof turn === "number");
  return ends.length > 0 ? Math.min(...ends) : null;
}
