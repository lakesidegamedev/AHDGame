import type { CrisisDefinition } from "../../types";

export const consumerShortageDefinition: CrisisDefinition = {
  id: "emergent-consumer-shortage",
  source: "emergent",
  scope: "national",
  label: "Retail supply and cost of living crunch",
  stages: {
    signal: { minTurns: 2, maxTurns: 6 },
    onset: { minTurns: 3, maxTurns: 12 },
    peak: { minTurns: 4, maxTurns: 20 },
    aftermath: { minTurns: 3, maxTurns: 12 },
  },
  thresholds: { onset: 24, peak: 52, easing: 35, resolve: 12, surge: 82 },
  maxRelapses: 1,
  severity: {
    initial: 22,
    drivers: [
      { id: "consumer-shortage", input: "consumerShortageGap", coefficient: 0.45 },
      { id: "inflation-pressure", input: "inflationGap", coefficient: 0.2 },
      { id: "unrest", input: "unrestGap", coefficient: 0.12 },
    ],
    mitigationCap: 7,
    actingThreshold: 1,
    inaction: { graceTurns: 2, perTurn: 0.9, growthPerTurn: 0.3, maxPerTurn: 2.5 },
    stageDecay: { aftermath: 1.5 },
  },
  levers: [
    {
      id: "tariff-excise-relief",
      role: "legislature",
      label: "Suspend consumer tariffs and retail excise levies",
      mitigation: 4.0,
      cost: { politicalCapital: 3 },
      cooldownTurns: 8,
    },
    {
      id: "strategic-freight-priority",
      role: "headOfState",
      label: "Authorize emergency freight corridor priority for retail essentials",
      mitigation: 3.5,
      cost: { treasuryCash: 1_500_000_000, politicalCapital: 3 },
      cooldownTurns: 8,
    },
    {
      id: "retail-restock-expansion",
      role: "corpCeo",
      label: "Commit emergency wholesale replenishment to stocked retail shelves",
      mitigation: 2.5,
      cost: { corpCash: 450_000 },
      cooldownTurns: 6,
    },
  ],
  effectModules: [
    { moduleId: "rotdm.approval", params: { max: 0.5 } },
    { moduleId: "rotdm.electionSwing", params: { maxPoints: 0.45 } },
  ],
  spillover: [
    {
      id: "shortage-unrest-spillover",
      channel: "trade",
      targetDefinitionId: "emergent-unrest-wave",
      minSeverity: 58,
      minStage: "peak",
      transmission: 0.22,
      delayTurns: 2,
    },
  ],
  scarRules: [],
  forcedEvents: [],
};
