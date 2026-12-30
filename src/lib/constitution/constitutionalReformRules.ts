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
  "semiConstitutionalMonarchy",
  "absoluteMonarchy",
  "presidential",
  "semiPresidential",
] as const;

export const CONSTITUTIONAL_REFORM_LABELS: Record<ConstitutionalReformTarget, string> = {
  parliamentaryRepublic: "Parliamentary Republic",
  parliamentaryMonarchy: "Constitutional Monarchy",
  semiConstitutionalMonarchy: "Semi-Constitutional Monarchy",
  absoluteMonarchy: "Absolute Monarchy",
  presidential: "Presidential Republic",
  semiPresidential: "Semi-Presidential Republic",
};

export const CONSTITUTIONAL_REFORM_DESCRIPTIONS: Record<ConstitutionalReformTarget, string> = {
  parliamentaryRepublic:
    "A head of government holds power by legislative confidence alongside a ceremonial President.",
  parliamentaryMonarchy:
    "A head of government holds power by legislative confidence beneath a constitutional monarch.",
  semiConstitutionalMonarchy:
    "A monarch shares executive authority and veto powers alongside an elected parliament and cabinet.",
  absoluteMonarchy:
    "A monarch exercises full sovereign executive authority without legislative confidence votes.",
  presidential:
    "A directly elected President leads the executive independently of legislative confidence.",
  semiPresidential:
    "A directly elected President shares executive authority with a Prime Minister accountable to parliament.",
};

/** Game years a country waits after a defeated constitutional reform bill. */
export const CONSTITUTIONAL_REFORM_COOLDOWN_YEARS = 2;

/** What players should expect after a constitutional reform bill is defeated. */
export const CONSTITUTIONAL_REFORM_COOLDOWN_NOTE = `If a reform bill is defeated, no new constitutional reform can be proposed in that country for ${CONSTITUTIONAL_REFORM_COOLDOWN_YEARS} game years.`;

/** What players should expect before they put the monarchy to a vote. */
export const MONARCHY_CHANGE_NOTE =
  "Ending or restoring a monarchy also changes the head of state. Approval moves at once, more against you in traditional countries, and the losing side keeps pressing to undo it for years.";

export function isMonarchySystem(system: GovernmentType | undefined): boolean {
  return (
    system === "parliamentaryMonarchy" ||
    system === "semiConstitutionalMonarchy" ||
    system === "absoluteMonarchy"
  );
}

export function isRepublicanSystem(system: GovernmentType | undefined): boolean {
  return (
    system === "parliamentaryRepublic" || system === "presidential" || system === "semiPresidential"
  );
}

export function isConstitutionalReformTarget(value: unknown): value is ConstitutionalReformTarget {
  return (
    value === "parliamentaryRepublic" ||
    value === "parliamentaryMonarchy" ||
    value === "semiConstitutionalMonarchy" ||
    value === "absoluteMonarchy" ||
    value === "presidential" ||
    value === "semiPresidential"
  );
}

/** Required supermajority fraction for a constitutional reform target. */
export function constitutionalReformThreshold(target: ConstitutionalReformTarget): number {
  return target === "absoluteMonarchy" ? 0.75 : 2 / 3;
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
  if (targetSystem === "absoluteMonarchy") {
    return clampedSocial * 0.85 - 0.25;
  }
  if (targetSystem === "parliamentaryMonarchy" || targetSystem === "semiConstitutionalMonarchy") {
    // Social conservatives lean toward monarchical continuity; progressives prefer republican forms.
    return clampedSocial * 0.6;
  }
  if (isMonarchySystem(currentSystem) && isRepublicanSystem(targetSystem)) {
    // Disestablishing a monarchy draws progressive support and conservative opposition.
    return -clampedSocial * 0.6;
  }
  if (targetSystem === "presidential") {
    return clampedSocial * 0.3;
  }
  if (targetSystem === "semiPresidential") {
    return clampedSocial * 0.15;
  }
  return -clampedSocial * 0.3;
}
