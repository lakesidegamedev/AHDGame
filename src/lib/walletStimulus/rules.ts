const WINDOW_MS = 72 * 60 * 60 * 1000;

const STAGES = [
  { id: 1, amountAnchor: 25_000_000 },
  { id: 2, amountAnchor: 50_000_000 },
  { id: 3, amountAnchor: 75_000_000 },
] as const;

export type WalletStimulusStageId = (typeof STAGES)[number]["id"];
type StageStatus = "upcoming" | "available" | "claimed" | "expired";

export function walletStimulusStages(
  startsAt: number,
  now: number,
  claimedStages: readonly WalletStimulusStageId[]
) {
  return STAGES.map((stage, index) => {
    const opensAt = startsAt + index * WINDOW_MS;
    const closesAt = opensAt + WINDOW_MS;
    let status: StageStatus = "available";
    if (claimedStages.includes(stage.id)) status = "claimed";
    else if (now < opensAt) status = "upcoming";
    else if (now >= closesAt) status = "expired";
    return { ...stage, opensAt, closesAt, status };
  });
}
