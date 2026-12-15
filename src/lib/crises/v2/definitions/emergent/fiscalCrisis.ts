import type { CrisisDefinition } from "../../types";

export const fiscalCrisisDefinition: CrisisDefinition = {
  id: "emergent-fiscal-crisis",
  source: "emergent",
  scope: "national",
  label: "Structural deficit and fiscal credibility strain",
  stages: {
    signal: { minTurns: 3, maxTurns: 8 },
    onset: { minTurns: 4, maxTurns: 14 },
    peak: { minTurns: 4, maxTurns: 24 },
    aftermath: { minTurns: 4, maxTurns: 16 },
  },
  thresholds: { onset: 26, peak: 54, easing: 36, resolve: 12, surge: 84 },
  maxRelapses: 1,
  severity: {
    initial: 22,
    drivers: [
      { id: "deficit-gap", input: "deficitGap", coefficient: 1.6 },
      { id: "debt-gap", input: "debtGap", coefficient: 0.12 },
      { id: "yield-pressure", input: "bondYieldPressure", coefficient: 0.08 },
    ],
    mitigationCap: 7,
    actingThreshold: 1,
    inaction: { graceTurns: 2, perTurn: 0.8, growthPerTurn: 0.3, maxPerTurn: 2.5 },
    stageDecay: { aftermath: 1.4 },
  },
  levers: [
    {
      id: "medium-term-fiscal-rule",
      role: "legislature",
      label: "Enact binding deficit reduction and subsidy cap package",
      mitigation: 4.5,
      cost: { politicalCapital: 4 },
      cooldownTurns: 10,
    },
    {
      id: "treasury-consolidation-plan",
      role: "headOfState",
      label: "Publish multi-year fiscal consolidation and revenue compliance plan",
      mitigation: 3.0,
      cost: { politicalCapital: 3 },
      cooldownTurns: 8,
    },
    {
      id: "market-credibility-guidance",
      role: "centralBankChair",
      label: "Reaffirm monetary independence against fiscal dominance",
      mitigation: 2.5,
      cost: { politicalCapital: 2 },
      cooldownTurns: 8,
    },
  ],
  effectModules: [
    { moduleId: "rotdm.production", params: { maxCut: 0.03 } },
    { moduleId: "rotdm.approval", params: { max: 0.45 } },
    { moduleId: "rotdm.electionSwing", params: { maxPoints: 0.4 } },
  ],
  spillover: [
    {
      id: "fiscal-debt-spillover",
      channel: "finance",
      targetDefinitionId: "emergent-debt-crisis",
      minSeverity: 60,
      minStage: "peak",
      transmission: 0.3,
      delayTurns: 3,
    },
  ],
  scarRules: [],
  forcedEvents: [],
};
