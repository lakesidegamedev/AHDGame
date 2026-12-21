import type { CrossPressureForces } from "@/lib/db/types/nppVotePrediction";

/** Clamp a cross-pressure force into [-100, +100] and round to 1 decimal place. */
export function roundForce(value: number): number {
  if (!Number.isFinite(value)) return 0;
  const clamped = Math.max(-100, Math.min(100, value));
  const rounded = Math.round(clamped * 10) / 10;
  return Object.is(rounded, -0) ? 0 : rounded;
}

/** Format a rounded force score with an explicit sign when non-zero (e.g. "+35.3", "-18", "0"). */
export function formatForceValue(value: number): string {
  const rounded = roundForce(value);
  if (rounded === 0) return "0";
  const abs = Math.abs(rounded);
  const body = Number.isInteger(abs) ? String(abs) : abs.toFixed(1);
  return rounded > 0 ? `+${body}` : `-${body}`;
}

export function describeForcePull(value: number): {
  direction: "aye" | "nay" | "neutral";
  label: string;
} {
  const rounded = roundForce(value);
  if (rounded > 0) {
    return { direction: "aye", label: `${formatForceValue(rounded)} Aye` };
  }
  if (rounded < 0) {
    return { direction: "nay", label: `${formatForceValue(rounded)} Nay` };
  }
  return { direction: "neutral", label: "No pull" };
}

export function sumRoundedForces(forces: CrossPressureForces): number {
  const sum =
    roundForce(forces.ideology) +
    roundForce(forces.whip) +
    roundForce(forces.district) +
    roundForce(forces.donors) +
    roundForce(forces.lobbying ?? 0);
  return Math.round(sum * 10) / 10;
}

function extractLeadingLevel(text: string): string | null {
  if (!text.startsWith("L")) return null;
  const spaceIdx = text.indexOf(" ");
  if (spaceIdx <= 1) return null;
  const candidate = text.slice(1, spaceIdx);
  for (let i = 0; i < candidate.length; i++) {
    const ch = candidate[i];
    if (ch < "0" || ch > "9") return null;
  }
  return candidate;
}

/**
 * Translate raw cross-pressure donor narrative labels into plain English.
 */
export function describeDonorsPull(
  donorsLabel: string | undefined,
  donorForce: number
): string | null {
  const trimmed = donorsLabel?.trim() ?? "";
  if (!trimmed) return null;

  const level = extractLeadingLevel(trimmed);
  const baseLabel = level ? `Level ${level} donor base` : "Donor base";

  if (trimmed.includes("No donor base")) {
    return "No donor base backing this vote.";
  }
  if (trimmed.includes("not policy-coded")) {
    return `${baseLabel} had no clear stance because this bill is not policy-coded.`;
  }
  if (trimmed.includes("no clear policy alignment")) {
    return `${baseLabel} is neutral on this issue.`;
  }
  if (trimmed.includes("weakly aligns")) {
    return `${baseLabel} is split and carries minimal weight here.`;
  }
  if (trimmed.includes("aligns with bill") || donorForce > 0) {
    return `${baseLabel} backs this bill.`;
  }
  if (trimmed.includes("opposes bill") || donorForce < 0) {
    return `${baseLabel} opposes this bill.`;
  }
  return trimmed.replaceAll(" - ", ". ");
}
