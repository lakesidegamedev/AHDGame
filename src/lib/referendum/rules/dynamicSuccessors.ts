/**
 * Dynamic single-region successor rules for US states beyond bespoke TX/CA/NE_BLOC.
 * Guarantees deterministic, collision-free successor ids and mutual exclusivity
 * between NE_BLOC and its six individual member states. Pure.
 */
import { COUNTRY_CONFIGS } from "@/lib/constants/countriesTables";

export const NEW_ENGLAND_BLOC_ID = "NE_BLOC";
export const NEW_ENGLAND_MEMBERS: readonly string[] = ["ME", "NH", "VT", "MA", "RI", "CT"];

const BESPOKE_US_SUCCESSORS: Readonly<Record<string, string>> = {
  TX: "RTX",
  CA: "RCA",
};

/** Deterministic successor country id for a US state (bespoke for TX/CA, else R + code). */
export function dynamicUsSuccessorId(stateCode: string): string {
  const code = stateCode.trim().toUpperCase();
  return BESPOKE_US_SUCCESSORS[code] ?? `R${code}`;
}

export function isNewEnglandMember(stateCode: string): boolean {
  return NEW_ENGLAND_MEMBERS.includes(stateCode.trim().toUpperCase());
}

/** True when a candidate id conflicts with any existing active bloc or member bid. */
export function hasNewEnglandBlocConflict(
  activeRegionIds: readonly string[],
  candidateRegionId: string
): boolean {
  const candidate = candidateRegionId.trim().toUpperCase();
  const active = new Set(activeRegionIds.map((id) => id.trim().toUpperCase()));
  if (candidate === NEW_ENGLAND_BLOC_ID) {
    return NEW_ENGLAND_MEMBERS.some((m) => active.has(m));
  }
  if (isNewEnglandMember(candidate)) {
    return active.has(NEW_ENGLAND_BLOC_ID);
  }
  return false;
}

/** Verify generated dynamic successor ids do not collide with static COUNTRY_CONFIGS keys. */
export function checkDynamicSuccessorCollision(stateCodes: readonly string[]): string[] {
  const staticIds = new Set(Object.keys(COUNTRY_CONFIGS));
  const collisions: string[] = [];
  for (const code of stateCodes) {
    const upper = code.trim().toUpperCase();
    if (BESPOKE_US_SUCCESSORS[upper]) continue;
    const candidate = dynamicUsSuccessorId(upper);
    if (staticIds.has(candidate)) collisions.push(`${upper}->${candidate}`);
  }
  return collisions;
}
