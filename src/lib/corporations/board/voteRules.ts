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

/** A sole seated director's chair vote is uncontested, so it needs one turn. */
export const SOLE_DIRECTOR_CHAIR_VOTE_TURNS = 1;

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

export function chairVoteMinTurns(opts: {
  votes: Record<string, number>;
  board: ChairVoteBoardSeat[];
}): number {
  return soleDirectorChairVoteUncontested(opts)
    ? SOLE_DIRECTOR_CHAIR_VOTE_TURNS
    : BOARD_VOTE_MIN_TURNS;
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
