/**
 * Per-domain stance derivation for NPPs.
 *
 * The cross-pressure resolver expects `npp.policies.domainPositions[legislationTypeId]`
 * on a -5..+5 scale (positive = supports the legislation type's leftward direction,
 * negative = supports the rightward direction). The NPP generator only writes
 * `economic` and `social` (also -5..+5); this module derives a per-legislation-type
 * stance by aligning the NPP's position with each legislation type's encoded axis.
 *
 * Each `LegislationPolicyOption` has `economic` and `social` scores that encode
 * the option's left/right position on those axes. We average those scores across
 * the type's explicit left-stance options to get a "leftward axis
 * vector"; the dot product with the NPP's (economic, social) gives a stance whose
 * sign matches the NPP's alignment with that direction.
 */

import type { LegislationPolicyOption, LegislationType } from "@/lib/db/types/legislation";

export interface DomainStanceLegislationType extends Pick<LegislationType, "_id"> {
  policyOptions?: readonly Pick<LegislationPolicyOption, "stance" | "economic" | "social">[];
}

interface DomainStanceAxis {
  id: string;
  econ: number;
  social: number;
  magnitude: number;
}

/** Random integer-friendly number in [min, max). Pure interface so callers can inject seeds. */
type RandomFn = () => number;

const DEFAULT_NOISE = 1.0; // ±1 stance jitter so same-party NPPs differ

function clampStance(n: number): number {
  if (!Number.isFinite(n)) return 0;
  if (n > 5) return 5;
  if (n < -5) return -5;
  return n;
}

/**
 * Compute the leftward axis vector from a legislation type's policy options.
 * Returns null if the type has no useful axis (no options, no left options, or
 * all options have zero economic/social scores).
 */
function leftwardAxisFor(type: DomainStanceLegislationType): DomainStanceAxis | null {
  if (!type.policyOptions?.length) return null;
  let count = 0;
  let econSum = 0;
  let socSum = 0;
  for (const o of type.policyOptions) {
    if (o.stance !== "left") continue;
    count++;
    econSum += o.economic ?? 0;
    socSum += o.social ?? 0;
  }
  if (count === 0) return null;
  const econ = econSum / count;
  const social = socSum / count;
  const magnitude = Math.hypot(econ, social);
  if (magnitude === 0) return null;

  return { id: type._id, econ, social, magnitude };
}

/**
 * Derive an NPP's stance toward a single legislation type's leftward direction.
 * Returns undefined when the legislation type carries no usable axis encoding.
 */
export function deriveDomainStance(
  type: DomainStanceLegislationType,
  economic: number, // -5..+5
  social: number, // -5..+5
  rng: RandomFn = Math.random,
  noise: number = DEFAULT_NOISE
): number | undefined {
  const axis = leftwardAxisFor(type);
  if (!axis) return undefined;
  return stanceFromAxis(axis, economic, social, rng, noise);
}

function stanceFromAxis(
  axis: DomainStanceAxis,
  economic: number,
  social: number,
  rng: RandomFn,
  noise: number
): number {
  const dot = (economic * axis.econ + social * axis.social) / axis.magnitude;
  const jitter = (rng() * 2 - 1) * noise;
  return clampStance(dot + jitter);
}

export function compileDomainPositions(legislationTypes: readonly DomainStanceLegislationType[]) {
  const axes: DomainStanceAxis[] = [];
  for (const type of legislationTypes) {
    const axis = leftwardAxisFor(type);
    if (axis) axes.push(axis);
  }

  return (
    economic: number,
    social: number,
    rng: RandomFn = Math.random,
    noise: number = DEFAULT_NOISE
  ): Record<string, number> => {
    const out: Record<string, number> = {};
    for (const axis of axes) {
      const stance = stanceFromAxis(axis, economic, social, rng, noise);
      out[axis.id] = Math.round(stance * 10) / 10;
    }
    return out;
  };
}

/**
 * Build the full `domainPositions` map for an NPP across all provided
 * legislation types. Skips types with no usable axis encoding.
 */
export function deriveDomainPositions(
  legislationTypes: readonly DomainStanceLegislationType[],
  economic: number,
  social: number,
  rng: RandomFn = Math.random,
  noise: number = DEFAULT_NOISE
): Record<string, number> {
  return compileDomainPositions(legislationTypes)(economic, social, rng, noise);
}
