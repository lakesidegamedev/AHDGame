import type { GovernmentType } from "@/lib/constants/countriesCoreTables";
import type { ConstitutionalReformTarget } from "@/lib/db/types/legislation";

/**
 * Legislative constitutional targets available via national supermajority reform.
 * Allows democratic and reforming states to move between parliamentary
 * republic, constitutional monarchy, and presidential systems.
 */
export const CONSTITUTIONAL_REFORM_TARGETS: readonly ConstitutionalReformTarget[] = [
  "parliamentaryRepublic",
  "parliamentaryMonarchy",
  "presidential",
] as const;

export const CONSTITUTIONAL_REFORM_LABELS: Record<ConstitutionalReformTarget, string> = {
  parliamentaryRepublic: "Parliamentary Republic",
  parliamentaryMonarchy: "Constitutional Monarchy",
  presidential: "Presidential Republic",
};

export const CONSTITUTIONAL_REFORM_DESCRIPTIONS: Record<ConstitutionalReformTarget, string> = {
  parliamentaryRepublic:
    "A head of government holds power by legislative confidence alongside a ceremonial President.",
  parliamentaryMonarchy:
    "A head of government holds power by legislative confidence beneath a constitutional monarch.",
  presidential:
    "A directly elected President leads the executive independently of legislative confidence.",
};

export function isConstitutionalReformTarget(value: unknown): value is ConstitutionalReformTarget {
  return (
    value === "parliamentaryRepublic" ||
    value === "parliamentaryMonarchy" ||
    value === "presidential"
  );
}

/** True when any provision on a bill proposes a constitutional reform. */
export function billHasConstitutionalReform(
  provisions: readonly { type?: string }[] | undefined
): boolean {
  return Boolean(provisions?.some((p) => p.type === "constitutional_reform"));
}

/**
 * Ideological tilt for NPP legislators voting on a constitutional reform bill
 * across forms of government. Returns a signed normalized score in [-1, 1].
 */
export function constitutionalReformAlignment(
  socialScore: number,
  currentSystem: GovernmentType | undefined,
  targetSystem: ConstitutionalReformTarget
): number {
  const clampedSocial = Math.max(-5, Math.min(5, socialScore)) / 5;
  if (currentSystem === "onePartyState") {
    // Reform-minded legislators back democratic transition; hardliners resist.
    return Math.max(-1, Math.min(1, -clampedSocial * 0.4 + 0.2));
  }
  if (targetSystem === "parliamentaryMonarchy") {
    // Social conservatives lean toward constitutional monarchy; progressives prefer republican forms.
    return clampedSocial * 0.6;
  }
  if (currentSystem === "parliamentaryMonarchy") {
    // Disestablishing a monarchy draws progressive support and conservative opposition.
    return -clampedSocial * 0.6;
  }
  if (targetSystem === "presidential") {
    // Presidential concentration appeals modestly right of center vs parliamentary dispersion.
    return clampedSocial * 0.3;
  }
  return -clampedSocial * 0.3;
}
