import type { GovernmentType } from "@/lib/constants/countries";

/** Passage rule for a national bill's chamber vote. */
export type BillPassRule = "majority" | "twoThirds" | "threeFourths";

/**
 * A bill that nationalizes or privatizes state assets. These face a
 * government-type-dependent passage bar. Policy provisions carry a
 * `legislationTypeId` and no `type`, so they read as `undefined` here.
 */
export function billHasNatPrivProvision(provisions: { type?: string }[] | undefined): boolean {
  return !!provisions?.some((p) => p.type === "nationalize" || p.type === "privatize");
}

/**
 * A bill that declares war. Unlike nat/priv this carries NO government-type
 * exemption — see `getBillPassRule`.
 */
export function billHasDeclareWar(provisions: { type?: string }[] | undefined): boolean {
  return !!provisions?.some((p) => p.type === "declare_war");
}

/**
 * A legislative constitutional reform altering a country's system of government.
 * Requires a two-thirds supermajority regardless of government type.
 */
export function billHasConstitutionalReform(provisions: { type?: string }[] | undefined): boolean {
  return !!provisions?.some((p) => p.type === "constitutional_reform");
}

/**
 * A constitutional amendment that activates or reconfigures the country's
 * upper chamber. Same two-thirds supermajority as a government-type reform,
 * followed by regional ratification.
 */
export function billHasUpperChamberReform(provisions: { type?: string }[] | undefined): boolean {
  return !!provisions?.some((p) => p.type === "upper_chamber_reform");
}

/** True when a constitutional reform bill attempts to adopt an absolute monarchy. */
export function billHasAbsoluteMonarchyReform(
  provisions: { type?: string; targetGovernmentType?: string }[] | undefined
): boolean {
  return !!provisions?.some(
    (p) => p.type === "constitutional_reform" && p.targetGovernmentType === "absoluteMonarchy"
  );
}

/**
 * Resolve the passage rule + a human label for a bill in a country. A nat/priv
 * bill needs a two-thirds supermajority everywhere EXCEPT one-party states (which
 * keep a simple majority). Every other bill keeps a simple majority.
 */
export function getBillPassRule(
  governmentType: GovernmentType | null | undefined,
  hasNatPriv: boolean,
  hasDeclareWar = false,
  isConstitutionalAmendment = false,
  isAbsoluteMonarchyReform = false
): { rule: BillPassRule; label: string } {
  if (isAbsoluteMonarchyReform) {
    return { rule: "threeFourths", label: "three-fourths supermajority" };
  }
  // War is war. The one-party-state exemption below exists because a single-party
  // legislature rubber-stamps economic policy; it is deliberately NOT extended to
  // a declaration of war, which needs two-thirds in every government type.
  if (hasDeclareWar || isConstitutionalAmendment)
    return { rule: "twoThirds", label: "two-thirds supermajority" };
  const twoThirds = hasNatPriv && governmentType !== "onePartyState";
  return twoThirds
    ? { rule: "twoThirds", label: "two-thirds supermajority" }
    : { rule: "majority", label: "simple majority" };
}

/** Convenience wrapper resolving a bill's chamber pass rule from its provisions and country system. */
export function resolveBillPassRule(
  governmentType: GovernmentType | null | undefined,
  bill: {
    provisions?: { type?: string; targetGovernmentType?: string }[];
    usPresidentialAmendment?: unknown;
    upperChamberAmendment?: unknown;
  }
): { rule: BillPassRule; label: string } {
  return getBillPassRule(
    governmentType,
    billHasNatPrivProvision(bill.provisions),
    billHasDeclareWar(bill.provisions),
    Boolean(bill.usPresidentialAmendment) ||
      billHasConstitutionalReform(bill.provisions) ||
      billHasUpperChamberReform(bill.provisions),
    billHasAbsoluteMonarchyReform(bill.provisions)
  );
}

/**
 * Does a chamber tally clear the rule? `majority` is identical to the legacy
 * `didPass` (For must exceed Against; ties fail). `twoThirds` needs For to be at
 * least two-thirds of votes CAST (For + Against; abstentions excluded); no votes
 * cast fails. `threeFourths` needs For to be at least 75% of votes CAST.
 */
export function meetsBillPassRule(
  votesFor: number,
  votesAgainst: number,
  rule: BillPassRule
): boolean {
  if (rule === "threeFourths") {
    const cast = votesFor + votesAgainst;
    return cast > 0 && votesFor * 4 >= 3 * cast;
  }
  if (rule === "twoThirds") {
    const cast = votesFor + votesAgainst;
    return cast > 0 && votesFor * 3 >= 2 * cast;
  }
  return votesFor > votesAgainst;
}
