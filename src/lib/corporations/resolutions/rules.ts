/** Advisory shareholder resolutions. No asset transfer, no proxy votes. */

export const RESOLUTION_KINDS = ["dividend", "buyback", "disclosure", "ceo_pay"] as const;
export type ResolutionKind = (typeof RESOLUTION_KINDS)[number];
export const RESOLUTION_OPEN_TURNS = 2;
export const RESOLUTION_QUORUM = 0.25;

export interface ResolutionSnapshot {
  snapshotShares: Record<string, number>;
  snapshotTotalShares: number;
  votes: Record<string, "yes" | "no">;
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
  hasOpenResolution: boolean
): boolean {
  if (hasOpenResolution) return false;
  return holdings.some((h) => h.characterId === characterId && h.shares > 0);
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
    const weight = resolution.snapshotShares[characterId] ?? 0;
    if (vote === "yes") yes += weight;
    else no += weight;
  }
  const eligibleShares = Object.values(resolution.snapshotShares).reduce((s, n) => s + n, 0);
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
