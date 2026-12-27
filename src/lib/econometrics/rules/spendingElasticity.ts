/**
 * Layer 1B: Full Metric-Engine DAG spending elasticity and mortality impact lab.
 * Runs the real METRIC_REGISTRY_SORTED graph in pure memory (no MongoDB) to
 * measure saturation, diminishing returns, rounding plateaus, and downstream
 * demographic mortality effects per +1% GDP spent.
 */

import { healthcareMortalityModifier } from "@/lib/demographics/flows/mortality";
import { evalNode } from "@/lib/metricEngine/coexistence";
import { METRIC_REGISTRY_SORTED } from "@/lib/metricEngine/registry";
import { EDU_SPEND_HALF_SAT } from "@/lib/metricEngine/registry/education";
import { ENV_SPEND_HALF_SAT } from "@/lib/metricEngine/registry/environment";
import { DEF_SPEND_HALF_SAT } from "@/lib/metricEngine/registry/governance";
import { HEALTH_SPEND_HALF_SAT } from "@/lib/metricEngine/registry/healthcare";
import { INFRA_SPEND_HALF_SAT } from "@/lib/metricEngine/registry/infrastructure";
import { PS_SPEND_HALF_SAT } from "@/lib/metricEngine/registry/publicSafety";
import { SOCIAL_SPEND_HALF_SAT } from "@/lib/metricEngine/registry/social";
import { fundingResponse } from "@/lib/metricEngine/spendingChannel";
import type { NodeId, RegistryNode } from "@/lib/metricEngine/types";
import { ADAPTER_TIER1 } from "@/lib/politicalLegislation/marginAdapter";
import type { PanelRow } from "./hypothesisEngine";
import { classifySpendingStepFlags, type BalanceFlag, type OutcomeRelation } from "./redFlags";
import { arcElasticity, saturationRatio } from "./statistics";

/** Mirrors US_REFERENCE_GDP_PER_CAPITA in spendingProvider without importing mongodb. */
const US_REFERENCE_GDP_PER_CAPITA = 24_000;

export const SPENDING_CHANNELS = [
  "healthcare",
  "education",
  "infrastructure",
  "publicSafety",
  "social",
  "environment",
  "defense",
] as const;

export type SpendingChannelName = (typeof SPENDING_CHANNELS)[number];

export interface SpendingChannelConfig {
  channel: SpendingChannelName;
  halfSat: number;
  baselinePerCapita: number;
}

export const SPENDING_CHANNEL_CONFIGS: Record<SpendingChannelName, SpendingChannelConfig> = {
  healthcare: { channel: "healthcare", halfSat: HEALTH_SPEND_HALF_SAT, baselinePerCapita: 5798 },
  education: { channel: "education", halfSat: EDU_SPEND_HALF_SAT, baselinePerCapita: 806 },
  infrastructure: {
    channel: "infrastructure",
    halfSat: INFRA_SPEND_HALF_SAT,
    baselinePerCapita: 1238,
  },
  publicSafety: { channel: "publicSafety", halfSat: PS_SPEND_HALF_SAT, baselinePerCapita: 829 },
  social: { channel: "social", halfSat: SOCIAL_SPEND_HALF_SAT, baselinePerCapita: 2703 },
  environment: { channel: "environment", halfSat: ENV_SPEND_HALF_SAT, baselinePerCapita: 108 },
  defense: { channel: "defense", halfSat: DEF_SPEND_HALF_SAT, baselinePerCapita: 2000 },
};

const DEFAULT_EXTERNALS: Record<NodeId, number> = {
  "healthcare.uninsuredRate": 10,
  "healthcare.publicHealthPreparedness": 50,
  "economic.costOfLiving": 100,
  "economic.medianIncome": 60_000,
  "economic.unemploymentRate": 5,
  "economic.gdpGrowth": 2.5,
  "economic.manufacturingCompetitiveness": 60,
  "economic.rdIntensity": 2.5,
  "population.dependencyRatio": 0.6,
  "population.urbanizationRate": 80,
  "population.migrationRate": 0.3,
  "environment.renewableEnergy": 25,
  "governance.governmentTransparency": 55,
  "mediaInformation.pressFreedom": 69,
  "mediaInformation.stateMediaControl": 30,
  "mediaInformation.newsTrust": 50,
  "governance.socialCreditCoverage": 10,
};

export interface SpendingTierOutcome {
  nodeId: string;
  categoryId: string;
  relation: OutcomeRelation;
  politicalFamily: string | null;
  decimals: number;
  baselineValue: number;
  finalValue: number;
  deltaFromBaseline: number;
  deltaPerPctGdp: number | null;
  arcElasticityVsBaseline: number | null;
  efficiencyRatioVsBaseline: number | null;
  relativeOutcomePct: number | null;
  byHorizon: Record<number, number>;
  plateauRemainingGapPct: number | null;
  finalPerTurnStep: number | null;
}

export interface SpendingTierRow {
  channel: SpendingChannelName;
  multiplier: number;
  perCapitaSpend: number;
  pctGdp: number;
  saturation: number;
  fundingResponseValue: number;
  mortalityModifier?: number;
  mortalityModifierDeltaPct?: number;
  mortalityDeltaPctPerPctGdp?: number | null;
  outcomes: SpendingTierOutcome[];
}

export interface SpendingChannelReport {
  channel: SpendingChannelName;
  halfSat: number;
  baselinePerCapita: number;
  baselinePctGdp: number;
  baselineSaturation: number;
  affectedNodes: string[];
  /** Explicit cross-system deltas at the highest multiplier, e.g. environment -> lifeExpectancy. */
  trackedCrossLinks?: Record<string, number>;
  tiers: SpendingTierRow[];
  flags: BalanceFlag[];
}

export interface SpendingElasticityReport {
  turns: number;
  warmupTurns: number;
  horizons: number[];
  multipliers: number[];
  channels: SpendingChannelReport[];
  flags: BalanceFlag[];
}

export interface SpendingElasticityOptions {
  channels?: readonly SpendingChannelName[];
  multipliers?: readonly number[];
  turns?: number;
  warmupTurns?: number;
  horizons?: readonly number[];
}

interface DagState {
  value: Record<NodeId, number>;
  baseline: Record<NodeId, number>;
}

const RELATION_PRIORITY: Record<OutcomeRelation, number> = {
  direct: 0,
  same_category: 1,
  indirect: 2,
};

function reachableFromSpending(
  nodes: readonly RegistryNode[],
  channel: SpendingChannelName
): Set<string> {
  const reached = new Set<string>();
  for (const n of nodes) {
    if (
      n.inputs.some(
        (inp) => typeof inp === "object" && "spending" in inp && inp.spending === channel
      )
    ) {
      reached.add(n.id);
    }
  }
  let changed = true;
  while (changed) {
    changed = false;
    for (const n of nodes) {
      if (reached.has(n.id)) continue;
      const hit = n.inputs.some((inp) => {
        if (typeof inp === "string") return reached.has(inp);
        if (typeof inp === "object" && "lagged" in inp) return reached.has(inp.lagged);
        return false;
      });
      if (hit) {
        reached.add(n.id);
        changed = true;
      }
    }
  }
  return reached;
}

function classifyNodeRelation(
  channel: SpendingChannelName,
  node: RegistryNode,
  reachable: ReadonlySet<string>
): OutcomeRelation {
  const hasDirect = node.inputs.some(
    (inp) => typeof inp === "object" && "spending" in inp && inp.spending === channel
  );
  if (hasDirect) return "direct";
  if (!reachable.has(node.id)) return "indirect";
  if (node.categoryId === channel) return "same_category";
  if (
    channel === "defense" &&
    (node.id === "governance.militaryReadiness" ||
      node.id === "governance.bundeswehrReadiness" ||
      node.id === "governance.nationalPride")
  ) {
    return "same_category";
  }
  return "indirect";
}

function defaultBaselineSpending(): Record<string, number> {
  const out: Record<string, number> = {};
  for (const ch of SPENDING_CHANNELS) {
    out[ch] = SPENDING_CHANNEL_CONFIGS[ch].baselinePerCapita;
  }
  return out;
}

function initialNodeValues(nodes: readonly RegistryNode[]): Record<NodeId, number> {
  const out: Record<NodeId, number> = {};
  for (const n of nodes) {
    out[n.id] = (n.bounds[0] + n.bounds[1]) / 2;
  }
  return out;
}

function stepDagOnce(
  nodes: readonly RegistryNode[],
  state: DagState,
  spending: Record<string, number>,
  externals: Record<NodeId, number>,
  providers: Record<string, unknown>,
  zeroPolicyDelta = false
): DagState {
  const current: Record<NodeId, number> = { ...externals };
  const prev: Record<NodeId, number> = { ...externals, ...state.value };
  const nextValue: Record<NodeId, number> = {};
  const nextBaseline: Record<NodeId, number> = {};

  for (const node of nodes) {
    const policyValue = zeroPolicyDelta
      ? (state.baseline[node.id] ?? Number.NaN)
      : state.value[node.id];
    const res = evalNode(
      node,
      {
        current,
        prev,
        prevSimBaseline: state.baseline,
        providers,
        spending,
        policyValue,
      },
      "sim-audit"
    );
    nextValue[node.id] = res.value;
    nextBaseline[node.id] = res.simBaseline;
    current[node.id] = res.value;
  }

  return { value: nextValue, baseline: nextBaseline };
}

function runDagTrajectory(params: {
  nodes: readonly RegistryNode[];
  start: DagState;
  spending: Record<string, number>;
  externals: Record<NodeId, number>;
  turns: number;
  horizons: readonly number[];
  zeroPolicyDelta?: boolean;
}): {
  final: DagState;
  byHorizon: Record<number, Record<NodeId, number>>;
  lastStep: Record<NodeId, number>;
} {
  let state: DagState = {
    value: { ...params.start.value },
    baseline: { ...params.start.baseline },
  };
  const wanted = new Set(params.horizons);
  const byHorizon: Record<number, Record<NodeId, number>> = {};
  const lastStep: Record<NodeId, number> = {};
  if (wanted.has(0)) byHorizon[0] = { ...state.value };

  for (let t = 1; t <= params.turns; t++) {
    const prevVal = state.value;
    state = stepDagOnce(
      params.nodes,
      state,
      params.spending,
      params.externals,
      {},
      params.zeroPolicyDelta === true
    );
    if (t === params.turns) {
      for (const n of params.nodes) {
        lastStep[n.id] = state.value[n.id] - prevVal[n.id];
      }
    }
    if (wanted.has(t)) byHorizon[t] = { ...state.value };
  }

  return { final: state, byHorizon, lastStep };
}

/**
 * Evaluates steady-state compute() targets for every node under a fixed spend
 * vector so rounding-plateau checks know how much gap remains.
 */
function steadyStateTargets(
  nodes: readonly RegistryNode[],
  baselineFinal: DagState,
  spending: Record<string, number>,
  externals: Record<NodeId, number>
): Record<NodeId, number> {
  const state = runDagTrajectory({
    nodes,
    start: baselineFinal,
    spending,
    externals,
    turns: 600,
    horizons: [600],
  });
  return state.final.baseline;
}

export function runSpendingElasticityAudit(
  options: SpendingElasticityOptions = {}
): SpendingElasticityReport {
  const channels = options.channels ?? SPENDING_CHANNELS;
  const multipliers = [...(options.multipliers ?? [0.25, 0.5, 1, 1.5, 2, 4])];
  const turns = options.turns ?? 240;
  const warmupTurns = options.warmupTurns ?? 240;
  const horizons = [...new Set([...(options.horizons ?? [24, 60]), turns])].sort((a, b) => a - b);

  const nodes = METRIC_REGISTRY_SORTED;
  const baseSpend = defaultBaselineSpending();
  const baseStart: DagState = {
    value: initialNodeValues(nodes),
    baseline: {},
  };
  const warmed = runDagTrajectory({
    nodes,
    start: baseStart,
    spending: baseSpend,
    externals: DEFAULT_EXTERNALS,
    turns: warmupTurns,
    horizons: [warmupTurns],
    zeroPolicyDelta: true,
  }).final;

  const controlRun = runDagTrajectory({
    nodes,
    start: warmed,
    spending: baseSpend,
    externals: DEFAULT_EXTERNALS,
    turns,
    horizons,
  });

  const baseMortMod = healthcareMortalityModifier({
    lifeExpectancy: controlRun.final.value["healthcare.lifeExpectancy"],
    preventableMortality: controlRun.final.value["healthcare.preventableMortality"],
  });

  const channelReports: SpendingChannelReport[] = [];
  const allFlags: BalanceFlag[] = [];

  for (const channel of channels) {
    const cfg = SPENDING_CHANNEL_CONFIGS[channel];
    const baselinePctGdp = (cfg.baselinePerCapita / US_REFERENCE_GDP_PER_CAPITA) * 100;
    const baselineSat = saturationRatio(cfg.baselinePerCapita, cfg.halfSat);

    const runMap = new Map<number, ReturnType<typeof runDagTrajectory>>();
    for (const mult of multipliers) {
      const spendVec = { ...baseSpend, [channel]: cfg.baselinePerCapita * mult };
      runMap.set(
        mult,
        runDagTrajectory({
          nodes,
          start: warmed,
          spending: spendVec,
          externals: DEFAULT_EXTERNALS,
          turns,
          horizons,
        })
      );
    }

    const maxMult = Math.max(...multipliers);
    const minMult = Math.min(...multipliers);
    const reachable = reachableFromSpending(nodes, channel);
    const relationByNode = new Map<string, OutcomeRelation>(
      nodes.map((n) => [n.id, classifyNodeRelation(channel, n, reachable)])
    );
    const affectedNodes = nodes
      .filter((n) => {
        const rel = relationByNode.get(n.id) ?? "indirect";
        if (rel === "direct" || rel === "same_category") return true;
        const hi = runMap.get(maxMult)?.final.value[n.id] ?? 0;
        const lo = runMap.get(minMult)?.final.value[n.id] ?? 0;
        return Math.abs(hi - lo) >= 0.05;
      })
      .sort(
        (a, b) =>
          RELATION_PRIORITY[relationByNode.get(a.id) ?? "indirect"] -
          RELATION_PRIORITY[relationByNode.get(b.id) ?? "indirect"]
      )
      .map((n) => n.id);

    const trackedCrossLinks: Record<string, number> = {};
    if (channel === "environment") {
      const envMax = runMap.get(maxMult)?.final.value["healthcare.lifeExpectancy"];
      const envBase = controlRun.final.value["healthcare.lifeExpectancy"];
      if (
        typeof envMax === "number" &&
        typeof envBase === "number" &&
        Number.isFinite(envMax) &&
        Number.isFinite(envBase)
      ) {
        trackedCrossLinks["healthcare.lifeExpectancy"] = envMax - envBase;
      }
    }

    const nodeById = new Map(nodes.map((n) => [n.id, n]));
    const refMult = multipliers.includes(1.5)
      ? 1.5
      : (multipliers.find((m) => m > 1) ?? multipliers[multipliers.length - 1]);
    const refRun = runMap.get(refMult);
    const refSpendPctGdp = ((cfg.baselinePerCapita * refMult) / US_REFERENCE_GDP_PER_CAPITA) * 100;
    const refDeltaPctGdp = refSpendPctGdp - baselinePctGdp;

    const baselineEffByNode = new Map<string, number>();
    if (refRun && Math.abs(refDeltaPctGdp) > 1e-9) {
      for (const nodeId of affectedNodes) {
        const baseVal = controlRun.final.value[nodeId];
        const eff = (refRun.final.value[nodeId] - baseVal) / refDeltaPctGdp;
        if (Math.abs(eff) > 1e-9) baselineEffByNode.set(nodeId, eff);
      }
    }

    const tiers: SpendingTierRow[] = [];
    const channelFlags: BalanceFlag[] = [];

    for (const mult of multipliers) {
      const perCapitaSpend = cfg.baselinePerCapita * mult;
      const pctGdp = (perCapitaSpend / US_REFERENCE_GDP_PER_CAPITA) * 100;
      const dPctGdp = pctGdp - baselinePctGdp;
      const saturation = saturationRatio(perCapitaSpend, cfg.halfSat);
      const frValue = fundingResponse(perCapitaSpend, cfg.halfSat, 100);
      const tierRun = runMap.get(mult)!;

      const targets =
        mult >= 1.5
          ? steadyStateTargets(
              nodes,
              warmed,
              { ...baseSpend, [channel]: perCapitaSpend },
              DEFAULT_EXTERNALS
            )
          : null;

      const outcomes: SpendingTierOutcome[] = affectedNodes.map((nodeId) => {
        const node = nodeById.get(nodeId)!;
        const decimals = node.decimals ?? 3;
        const baselineValue = controlRun.final.value[nodeId];
        const finalValue = tierRun.final.value[nodeId];
        const delta = finalValue - baselineValue;
        const deltaPerPctGdp = Math.abs(dPctGdp) > 1e-9 ? delta / dPctGdp : null;
        const baseEff = baselineEffByNode.get(nodeId);
        const efficiencyRatioVsBaseline =
          mult !== 1 && deltaPerPctGdp !== null && baseEff !== undefined && Math.abs(baseEff) > 1e-9
            ? deltaPerPctGdp / baseEff
            : null;
        const relativeOutcomePct =
          Math.abs(baselineValue) > 1e-9 ? (delta / Math.abs(baselineValue)) * 100 : null;

        let plateauRemainingGapPct: number | null = null;
        if (targets) {
          const totalGap = targets[nodeId] - baselineValue;
          const remaining = targets[nodeId] - finalValue;
          if (Math.abs(totalGap) > 1e-6) {
            plateauRemainingGapPct = Math.max(0, (remaining / totalGap) * 100);
          }
        }

        const byHorizon: Record<number, number> = {};
        for (const h of horizons) byHorizon[h] = tierRun.byHorizon[h]?.[nodeId] ?? finalValue;

        const relation = relationByNode.get(nodeId) ?? "indirect";
        const flags = classifySpendingStepFlags({
          channel,
          nodeId,
          relation,
          multiplier: mult,
          saturation,
          deltaOutcome: delta,
          baselineValue,
          efficiencyRatioVsBaseline,
          relativeOutcomePct,
          decimals,
          plateauRemainingGapPct,
          finalPerTurnStep: tierRun.lastStep[nodeId] ?? null,
        });
        channelFlags.push(...flags);

        return {
          nodeId,
          categoryId: node.categoryId,
          relation,
          politicalFamily: ADAPTER_TIER1[nodeId] ?? null,
          decimals,
          baselineValue,
          finalValue,
          deltaFromBaseline: delta,
          deltaPerPctGdp,
          arcElasticityVsBaseline:
            mult === 1
              ? null
              : arcElasticity(cfg.baselinePerCapita, perCapitaSpend, baselineValue, finalValue),
          efficiencyRatioVsBaseline,
          relativeOutcomePct,
          byHorizon,
          plateauRemainingGapPct,
          finalPerTurnStep: tierRun.lastStep[nodeId] ?? null,
        };
      });

      const tierRow: SpendingTierRow = {
        channel,
        multiplier: mult,
        perCapitaSpend,
        pctGdp,
        saturation,
        fundingResponseValue: frValue,
        outcomes,
      };

      if (channel === "healthcare") {
        const mortMod = healthcareMortalityModifier({
          lifeExpectancy: tierRun.final.value["healthcare.lifeExpectancy"],
          preventableMortality: tierRun.final.value["healthcare.preventableMortality"],
        });
        const deltaPct = ((mortMod - baseMortMod) / baseMortMod) * 100;
        tierRow.mortalityModifier = mortMod;
        tierRow.mortalityModifierDeltaPct = deltaPct;
        tierRow.mortalityDeltaPctPerPctGdp = Math.abs(dPctGdp) > 1e-9 ? deltaPct / dPctGdp : null;
      }

      tiers.push(tierRow);
    }

    // Deduplicate saturation flags per channel so reports highlight each tier once.
    const seenSat = new Set<string>();
    const dedupedFlags = channelFlags.filter((f) => {
      if (f.code !== "SPENDING_SATURATED") return true;
      const key = `${channel}:${f.details.multiplier}`;
      if (seenSat.has(key)) return false;
      seenSat.add(key);
      return true;
    });

    channelReports.push({
      channel,
      halfSat: cfg.halfSat,
      baselinePerCapita: cfg.baselinePerCapita,
      baselinePctGdp,
      baselineSaturation: baselineSat,
      affectedNodes,
      trackedCrossLinks: Object.keys(trackedCrossLinks).length > 0 ? trackedCrossLinks : undefined,
      tiers,
      flags: dedupedFlags,
    });
    allFlags.push(...dedupedFlags);
  }

  return {
    turns,
    warmupTurns,
    horizons,
    multipliers,
    channels: channelReports,
    flags: allFlags,
  };
}

export interface SyntheticPanelOptions {
  entities?: number;
  turnsPerEntity?: number;
  treatmentTurn?: number;
}

/**
 * Generates a deterministic multi-region, multi-turn panel directly from the
 * real Metric Engine DAG with heterogeneous baseline poverty, uninsured rate,
 * and spending shocks so Layer 3 hypothesis testing runs without MongoDB.
 */
export function generateSyntheticEconometricPanel(options: SyntheticPanelOptions = {}): PanelRow[] {
  const entities = options.entities ?? 12;
  const turnsPerEntity = options.turnsPerEntity ?? 120;
  const treatmentTurn = options.treatmentTurn ?? Math.floor(turnsPerEntity / 2);
  const sampleEvery = 10;
  const nodes = METRIC_REGISTRY_SORTED;
  const rows: PanelRow[] = [];

  for (let i = 0; i < entities; i++) {
    const entityId = `region-${String(i + 1).padStart(2, "0")}`;
    const treated = i % 2 === 1;
    const heterogeneity = (i - (entities - 1) / 2) / Math.max(1, entities - 1);
    const baseSpend = defaultBaselineSpending();
    const spendFactor = 0.55 + (i / Math.max(1, entities - 1)) * 1.65;
    const externals: Record<NodeId, number> = {
      ...DEFAULT_EXTERNALS,
      "healthcare.uninsuredRate": Math.max(2, Math.min(24, 11 - heterogeneity * 8)),
      "healthcare.publicHealthPreparedness": Math.max(25, Math.min(85, 52 + heterogeneity * 18)),
      "economic.costOfLiving": Math.max(85, Math.min(130, 100 + heterogeneity * 12)),
    };

    const initSpend: Record<string, number> = { ...baseSpend };
    for (const ch of SPENDING_CHANNELS) initSpend[ch] = baseSpend[ch] * spendFactor;

    let state = runDagTrajectory({
      nodes,
      start: { value: initialNodeValues(nodes), baseline: {} },
      spending: initSpend,
      externals,
      turns: 200,
      horizons: [200],
      zeroPolicyDelta: true,
    }).final;

    for (let t = 0; t <= turnsPerEntity; t++) {
      const wave = 1 + 0.12 * Math.sin(t / 14 + i * 0.9);
      const boost = treated && t >= treatmentTurn ? 1.55 : 1.0;
      const turnSpend: Record<string, number> = { ...initSpend };
      for (const ch of SPENDING_CHANNELS) {
        turnSpend[ch] =
          baseSpend[ch] *
          spendFactor *
          wave *
          (ch === "healthcare" || ch === "education" ? boost : 1);
      }

      if (t % sampleEvery === 0) {
        const metrics: Record<string, number> = {};
        for (const ch of SPENDING_CHANNELS) {
          metrics[`spending.${ch}.perCapitaNorm`] = turnSpend[ch];
          metrics[`spending.${ch}.pctGdp`] = (turnSpend[ch] / US_REFERENCE_GDP_PER_CAPITA) * 100;
        }
        for (const [k, v] of Object.entries(state.value)) {
          metrics[k] = v;
        }
        for (const [k, v] of Object.entries(externals)) {
          metrics[k] = v;
        }
        metrics["healthcare.mortalityModifier"] = healthcareMortalityModifier({
          lifeExpectancy: state.value["healthcare.lifeExpectancy"],
          preventableMortality: state.value["healthcare.preventableMortality"],
        });
        rows.push({
          entityId,
          countryId: treated ? "SIM_T" : "SIM_C",
          turn: t,
          treated,
          metrics,
        });
      }

      state = stepDagOnce(nodes, state, turnSpend, externals, {}, true);
    }
  }

  return rows;
}
