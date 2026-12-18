/**
 * Timing and tally rules for formal board votes. Pure data in, plain data out.
 */

export const BOARD_VOTE_MIN_TURNS = 6;
export const BOARD_REMOVAL_VOTE_COOLDOWN_TURNS = 24;
export const BOARD_REMOVAL_VOTE_PASS_PCT = 60;

export type BoardRemovalVoteChoice = "yes" | "no";

export interface RemovalVoteShareholder {
  characterId?: string;
  corporationId?: string;
  shares?: number;
}

export interface BoardRemovalVoteTally {
  yesShares: number;
  noShares: number;
  totalCastShares: number;
  thresholdShares: number;
  passed: boolean;
}

/**
 * A formal board vote stays open for at least BOARD_VOTE_MIN_TURNS turns.
 * Legacy votes with no recorded open turn stay eligible to resolve.
 */
export function boardVoteReady(
  openedTurn: number | null | undefined,
  currentTurn: number,
  minTurns = BOARD_VOTE_MIN_TURNS
): boolean {
  if (openedTurn == null || !Number.isFinite(openedTurn)) return true;
  return currentTurn - openedTurn >= minTurns;
}

export function boardVoteResolvesTurn(
  openedTurn: number | null | undefined,
  minTurns = BOARD_VOTE_MIN_TURNS
): number | null {
  if (openedTurn == null || !Number.isFinite(openedTurn)) return null;
  return openedTurn + minTurns;
}

export function boardVoteTurnsRemaining(
  openedTurn: number | null | undefined,
  currentTurn: number,
  minTurns = BOARD_VOTE_MIN_TURNS
): number {
  if (openedTurn == null || !Number.isFinite(openedTurn)) return 0;
  return Math.max(0, openedTurn + minTurns - currentTurn);
}

/** Turns a board vote needs once every seated director has voted. */
export const UNCONTESTED_BOARD_VOTE_TURNS = 1;

/** Character ids of the directors currently holding a board seat. */
export function seatedDirectorIds(
  board: ReadonlyArray<{ directorCharacterId?: unknown }>
): string[] {
  const ids: string[] = [];
  for (const seat of board) {
    if (seat.directorCharacterId == null) continue;
    const id = String(seat.directorCharacterId);
    if (id !== "") ids.push(id);
  }
  return ids;
}

/**
 * True when at least one director is seated and every seated director has
 * cast a vote. Votes from anyone who is not a seated director are ignored.
 */
export function boardVoteUncontested(opts: {
  seatedDirectorIds: Iterable<string>;
  voterIds: Iterable<string>;
}): boolean {
  const seated = new Set<string>();
  for (const id of opts.seatedDirectorIds) {
    const key = id == null ? "" : String(id);
    if (key !== "") seated.add(key);
  }
  if (seated.size === 0) return false;
  const voters = new Set<string>();
  for (const id of opts.voterIds) {
    const key = id == null ? "" : String(id);
    if (key !== "") voters.add(key);
  }
  for (const directorId of seated) {
    if (!voters.has(directorId)) return false;
  }
  return true;
}

/**
 * Board votes settle on the next turn once every seated director has voted,
 * and otherwise stay open for the full BOARD_VOTE_MIN_TURNS window.
 */
export function boardVoteMinTurns(opts: {
  seatedDirectorIds: Iterable<string>;
  voterIds: Iterable<string>;
}): number {
  return boardVoteUncontested(opts) ? UNCONTESTED_BOARD_VOTE_TURNS : BOARD_VOTE_MIN_TURNS;
}

/** A sole seated director's chair vote is uncontested, so it needs one turn. */
export const SOLE_DIRECTOR_CHAIR_VOTE_TURNS = UNCONTESTED_BOARD_VOTE_TURNS;

export interface ChairVoteBoardSeat {
  seat: number;
  directorCharacterId?: unknown;
}

/** True when the only seated director has voted for their own seat. */
export function soleDirectorChairVoteUncontested(opts: {
  votes: Record<string, number>;
  board: ChairVoteBoardSeat[];
}): boolean {
  const seated = opts.board.filter(
    (s) => s.directorCharacterId != null && String(s.directorCharacterId) !== ""
  );
  if (seated.length !== 1) return false;
  const sole = seated[0];
  const vote = opts.votes?.[String(sole.directorCharacterId)];
  return vote != null && Number(vote) === sole.seat;
}

/**
 * A chair vote needs one turn once every seated director has cast a valid
 * vote for a seated seat; otherwise it stays open for the full window.
 */
export function chairVoteMinTurns(opts: {
  votes: Record<string, number>;
  board: ChairVoteBoardSeat[];
}): number {
  const seatedById = new Map<string, number>();
  for (const seat of opts.board) {
    if (seat.directorCharacterId == null) continue;
    const id = String(seat.directorCharacterId);
    if (id !== "") seatedById.set(id, seat.seat);
  }
  const occupiedSeats = new Set(seatedById.values());
  const voterIds: string[] = [];
  for (const [voterId, seatRaw] of Object.entries(opts.votes ?? {})) {
    if (!seatedById.has(voterId)) continue;
    const seat = Number(seatRaw);
    if (!Number.isInteger(seat) || !occupiedSeats.has(seat)) continue;
    voterIds.push(voterId);
  }
  return boardVoteMinTurns({ seatedDirectorIds: seatedById.keys(), voterIds });
}

export function boardRemovalCooldownRemaining(
  cooldownUntilTurn: number | null | undefined,
  currentTurn: number
): number {
  if (cooldownUntilTurn == null || !Number.isFinite(cooldownUntilTurn)) return 0;
  return Math.max(0, cooldownUntilTurn - currentTurn);
}

/**
 * Share-weighted removal vote. Each voter's FOR or AGAINST weight is their
 * share holding; a removal passes with at least 60% of the shares voted FOR
 * or AGAINST. Shareholders who do not vote are not counted.
 */
export function tallyBoardRemovalVotes(opts: {
  votes: Record<string, string>;
  shareholders: ReadonlyArray<RemovalVoteShareholder>;
}): BoardRemovalVoteTally {
  const sharesByVoter = new Map<string, number>();
  for (const shareholder of opts.shareholders) {
    const shares = Math.max(
      0,
      typeof shareholder.shares === "number" && Number.isFinite(shareholder.shares)
        ? shareholder.shares
        : 0
    );
    let voterKey: string | null = null;
    if (shareholder.characterId) voterKey = String(shareholder.characterId);
    else if (shareholder.corporationId) voterKey = `corp:${String(shareholder.corporationId)}`;
    if (!voterKey) continue;
    sharesByVoter.set(voterKey, (sharesByVoter.get(voterKey) ?? 0) + shares);
  }

  let yesShares = 0;
  let noShares = 0;
  for (const [voterKey, vote] of Object.entries(opts.votes)) {
    if (vote !== "yes" && vote !== "no") continue;
    const weight = sharesByVoter.get(voterKey) ?? 0;
    if (weight <= 0) continue;
    if (vote === "yes") yesShares += weight;
    else noShares += weight;
  }

  const totalCastShares = yesShares + noShares;
  const thresholdShares = Math.ceil(totalCastShares * (BOARD_REMOVAL_VOTE_PASS_PCT / 100));
  return {
    yesShares,
    noShares,
    totalCastShares,
    thresholdShares,
    passed: totalCastShares > 0 && yesShares >= thresholdShares && yesShares > noShares,
  };
}
