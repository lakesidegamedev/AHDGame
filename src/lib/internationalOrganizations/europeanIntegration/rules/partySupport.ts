export interface EuropeanPartyPolicy {
  economic: number;
  social: number;
}

/** Common planning appeals to the planned left; national pride weighs against Moscow's lead. */
export function easternIntegrationSupport(policy: EuropeanPartyPolicy): number {
  if (!Number.isFinite(policy.economic) || !Number.isFinite(policy.social)) return 0;
  const economic = Math.max(-5, Math.min(5, policy.economic));
  const social = Math.max(-5, Math.min(5, policy.social));
  return Math.max(-40, Math.min(40, 5 - 5 * economic - 2 * social));
}

/** Existing party axes are -5..5. Trade openness supports integration;
 * sovereignty preference weighs against delegating national powers. */
export function europeanIntegrationSupport(policy: EuropeanPartyPolicy): number {
  if (!Number.isFinite(policy.economic) || !Number.isFinite(policy.social)) return 0;
  const economic = Math.max(-5, Math.min(5, policy.economic));
  const social = Math.max(-5, Math.min(5, policy.social));
  return Math.max(-40, Math.min(40, 10 + 2 * economic - 4 * social));
}
