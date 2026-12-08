/** Advisory shareholder resolutions. No asset transfer, no proxy votes. */

export const RESOLUTION_KINDS = ["dividend", "buyback", "disclosure", "ceo_pay"] as const;
export type ResolutionKind = (typeof RESOLUTION_KINDS)[number];
export const RESOLUTION_OPEN_TURNS = 2;
export const RESOLUTION_QUORUM = 0.25;
/** One proposal per corporation per twelve-turn game quarter. */
export const RESOLUTION_QUARTER_TURNS = 12;

export interface ResolutionSnapshot {
  snapshotShares?: Record<string, number>;
  snapshotTotalShares: number;
  votes: Record<string, "yes" | "no">;
}

export interface ResolutionRecord extends ResolutionSnapshot {
  openedTurn: number;
  closesTurn: number;
  status: "open" | "passed" | "failed";
}

export interface ResolutionTally {
  yes: number;
  no: number;
  eligibleShares: number;
  castShares: number;
  quorumMet: boolean;
  passed: boolean;
}

export function canProposeResolution(
  holdings: { characterId: string; shares: number }[],
  characterId: string,
  resolutions: Pick<ResolutionRecord, "openedTurn" | "closesTurn" | "status">[],
  currentTurn: number
): boolean {
  if (resolutions.some((r) => isResolutionOpen(r, currentTurn))) return false;
  if (resolutions.some((r) => resolutionQuarter(r.openedTurn) === resolutionQuarter(currentTurn))) {
    return false;
  }
  return holdings.some((h) => h.characterId === characterId && h.shares > 0);
}

export function resolutionQuarter(turn: number): number {
  return Math.floor(Math.max(0, turn) / RESOLUTION_QUARTER_TURNS);
}

export function isResolutionOpen(
  resolution: Pick<ResolutionRecord, "closesTurn" | "status">,
  currentTurn: number
): boolean {
  return resolution.status === "open" && currentTurn < resolution.closesTurn;
}

/**
 * Close every resolution whose window has passed. The caller persists the
 * returned array; this keeps the lifecycle out of the read path's judgement.
 */
export function closeExpiredResolutions<T extends ResolutionRecord>(
  resolutions: T[],
  currentTurn: number
): { resolutions: T[]; changed: boolean } {
  let changed = false;
  const next = resolutions.map((resolution) => {
    if (resolution.status !== "open" || currentTurn < resolution.closesTurn) return resolution;
    changed = true;
    return {
      ...resolution,
      status: tallyResolution(resolution).passed ? "passed" : "failed",
    } as T;
  });
  return { resolutions: next, changed };
}

/**
 * Weight each vote by the holder's shares at the moment the resolution opened.
 * A later transfer cannot move a vote, and there is no proxy weight at all, so
 * a vote can never carry more shares than the holder actually had.
 */
export function tallyResolution(resolution: ResolutionSnapshot): ResolutionTally {
  let yes = 0;
  let no = 0;
  for (const [characterId, vote] of Object.entries(resolution.votes)) {
    const weight = resolution.snapshotShares?.[characterId] ?? 0;
    if (vote === "yes") yes += weight;
    else no += weight;
  }
  const eligibleShares = Object.values(resolution.snapshotShares ?? {}).reduce((s, n) => s + n, 0);
  const castShares = yes + no;
  const quorumMet = eligibleShares > 0 && castShares / eligibleShares >= RESOLUTION_QUORUM;
  return {
    yes,
    no,
    eligibleShares,
    castShares,
    quorumMet,
    passed: quorumMet && yes > no,
  };
}

export function resolutionKindLabel(kind: ResolutionKind): string {
  switch (kind) {
    case "dividend":
      return "Dividend policy";
    case "buyback":
      return "Share buyback";
    case "disclosure":
      return "Political donation disclosure";
    case "ceo_pay":
      return "CEO pay";
  }
}
