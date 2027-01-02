import { lawLever, type LawLevers } from "@/lib/resetLegislation/rules/lawLevers";

export interface PacCountryRules {
  enabled: boolean;
  charterCostAnchor: number;
  charterActionCost: number;
  defaultActionBudget: number;
  actionBudgetRegenPerTurn: number;
  actionBudgetCap: number;
  minContributionAnchor: number;
  maxContributionAnchor: number;
  perRaceSpendCapAnchor: number;
  minSwayOfferAnchor: number;
  maxSwayOfferAnchor: number;
  swayActionCost: number;
  maxSwayOffersPerBill: number;
  swayAnchorsPerForcePoint: number;
  maxSwayForce: number;
  scrutinyPerAdAction: number;
  scrutinyPerSwayOffer: number;
  scrutinyThreshold: number;
  scrutinyRestrictionTurns: number;
  scrutinyDecayPerTurn: number;
  corpTargetPercentCap: number;
  corpTargetMaxAnchor: number;
  alignedNppIncomeAnchor: number;
  relationshipDefault: number;
  relationshipBreakPenalty: number;
  relationshipConditionalFailPenalty: number;
  relationshipCompleteBonus: number;
  relationshipMinForOffer: number;
  headChangeThreshold: number;
  maxDisbursementPct: number;
}

export const DEFAULT_PAC_RULES: PacCountryRules = {
  enabled: true,
  charterCostAnchor: 1000,
  charterActionCost: 1,
  defaultActionBudget: 10,
  actionBudgetRegenPerTurn: 10,
  actionBudgetCap: 50,
  minContributionAnchor: 100,
  maxContributionAnchor: 250000,
  perRaceSpendCapAnchor: 2500,
  minSwayOfferAnchor: 2000,
  maxSwayOfferAnchor: 20000,
  swayActionCost: 1,
  maxSwayOffersPerBill: 3,
  swayAnchorsPerForcePoint: 1000,
  maxSwayForce: 20,
  scrutinyPerAdAction: 2,
  scrutinyPerSwayOffer: 10,
  scrutinyThreshold: 60,
  scrutinyRestrictionTurns: 24,
  scrutinyDecayPerTurn: 2,
  corpTargetPercentCap: 0.01,
  corpTargetMaxAnchor: 5000,
  alignedNppIncomeAnchor: 250,
  relationshipDefault: 50,
  relationshipBreakPenalty: 25,
  relationshipConditionalFailPenalty: 10,
  relationshipCompleteBonus: 5,
  relationshipMinForOffer: 20,
  headChangeThreshold: 0.5,
  maxDisbursementPct: 1,
};

const PAC_COUNTRY_OVERRIDES: Record<string, Partial<PacCountryRules>> = {
  US: {},
};

export function pacRulesForCountry(
  countryId: string,
  levers?: Partial<LawLevers> | null
): PacCountryRules {
  const override = PAC_COUNTRY_OVERRIDES[countryId.toUpperCase()];
  const base = override ? { ...DEFAULT_PAC_RULES, ...override } : DEFAULT_PAC_RULES;
  if (!levers) return base;
  const spendCapMult = lawLever(levers, "pacSpendCapMult");
  const scrutinyMult = lawLever(levers, "pacScrutinyMult");
  const swayCapMult = lawLever(levers, "lobbySwayCapMult");
  if (spendCapMult === 1 && scrutinyMult === 1 && swayCapMult === 1) return base;
  return {
    ...base,
    perRaceSpendCapAnchor: Math.max(1, Math.round(base.perRaceSpendCapAnchor * spendCapMult)),
    maxSwayOfferAnchor: Math.max(
      base.minSwayOfferAnchor,
      Math.round(base.maxSwayOfferAnchor * spendCapMult)
    ),
    corpTargetMaxAnchor: Math.max(1, Math.round(base.corpTargetMaxAnchor * spendCapMult)),
    scrutinyPerAdAction: Math.max(
      0.1,
      Math.round(base.scrutinyPerAdAction * scrutinyMult * 100) / 100
    ),
    scrutinyPerSwayOffer: Math.max(
      0.1,
      Math.round(base.scrutinyPerSwayOffer * scrutinyMult * 100) / 100
    ),
    maxSwayForce: Math.max(1, Math.round(base.maxSwayForce * swayCapMult * 10) / 10),
  };
}

export function anchorToLocalAmount(anchor: number, localPerAnchor: number): number {
  if (!Number.isFinite(anchor) || !Number.isFinite(localPerAnchor) || localPerAnchor <= 0) return 0;
  return Math.max(0, Math.round(anchor * localPerAnchor));
}

export function localToAnchorAmount(local: number, localPerAnchor: number): number {
  if (!Number.isFinite(local) || !Number.isFinite(localPerAnchor) || localPerAnchor <= 0) return 0;
  return Math.max(0, local / localPerAnchor);
}
