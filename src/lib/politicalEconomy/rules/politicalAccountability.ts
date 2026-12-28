/**
 * What voters do when the government stops paying its bills. A stopgap budget or
 * one carried forward keeps services paid, so only a real lapse costs approval.
 */
export interface ShutdownApprovalModifier {
  id: "appropriations_shutdown" | "appropriations_partial_lapse";
  label: string;
  effect: number;
}

const round1 = (value: number) => Math.round(value * 10) / 10;

/** Approval lost to a lapse: 5 rising to 10 for a full shutdown, 1.5 rising to 4 for a partial one. */
export function computeShutdownApprovalModifier(input: {
  supplyStatus: string | undefined;
  turnsInLapse?: number;
}): ShutdownApprovalModifier | null {
  const extraTurns = Math.max(0, Math.trunc(input.turnsInLapse ?? 1) - 1);
  if (input.supplyStatus === "shutdown") {
    return {
      id: "appropriations_shutdown",
      label: "Government shutdown",
      effect: -Math.min(10, round1(5 + extraTurns * 0.75)),
    };
  }
  if (input.supplyStatus === "partial") {
    return {
      id: "appropriations_partial_lapse",
      label: "Partial budget lapse",
      effect: -Math.min(4, round1(1.5 + extraTurns * 0.25)),
    };
  }
  return null;
}
