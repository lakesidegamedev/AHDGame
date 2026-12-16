/** A failed turn can release its lock while still leaving work to resume. */
export function hasUnresolvedAutopilotTurn(
  state: {
    currentTurn?: number;
    processingTargetTurn?: number | null;
  } | null
): boolean {
  if (!state || typeof state.currentTurn !== "number") return true;
  return (
    typeof state.processingTargetTurn === "number" && state.processingTargetTurn > state.currentTurn
  );
}
