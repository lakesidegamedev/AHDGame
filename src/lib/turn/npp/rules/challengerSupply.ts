/**
 * Challenger supply fills empty races from existing NPPs. Only non-player
 * countries may generate free replacements; player presidential races stay
 * reserved for players. See getChallengerSupplyPolicy.
 */
export function getChallengerSupplyPolicy(
  access: { registered: boolean; enabledForPlayers: boolean } | undefined,
  electionType: string,
  isRpMode = false
): { canReuse: boolean; canGenerate: boolean } {
  if (!access?.registered) return { canReuse: false, canGenerate: false };
  if (access.enabledForPlayers) {
    return {
      canReuse:
        isRpMode || (electionType !== "president" && electionType !== "special_president"),
      canGenerate: false,
    };
  }
  return { canReuse: true, canGenerate: true };
}
