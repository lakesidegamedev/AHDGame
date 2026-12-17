export const GOVERNOR_OUTREACH_COST = 2;

export type OutreachDirection = "for" | "against";

export function isIndependentGovernorParty(party: string | null | undefined): boolean {
  return !party || party === "independent";
}

export function governorOutreachChance(personality?: {
  loyalty?: number;
  stubbornness?: number;
}): number {
  const trait = (value: number | undefined) =>
    typeof value === "number" && Number.isFinite(value) ? Math.min(100, Math.max(0, value)) : 50;
  return Math.round(
    60 - trait(personality?.loyalty) * 0.2 - trait(personality?.stubbornness) * 0.25
  );
}
