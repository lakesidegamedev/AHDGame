/**
 * Layer 2: MongoDB sandbox panel collector, twin-world counterfactual
 * comparator, and CSV exporter. Uses batched reads only.
 */

import type { Db } from "mongodb";
import { NATIONAL_SCOPE_IDS } from "@/lib/constants/nationalScope";
import { US_REFERENCE_GDP_PER_CAPITA } from "@/lib/metricEngine/spendingProvider";
import type { FederalBudget } from "@/lib/db/types/federalBudget";
import type { StateBudget } from "@/lib/db/types/budget";
import type { MacroMetricsDoc } from "@/lib/db/types/macroMetrics";
import type {
  PoliticalMetricsDoc,
  PoliticalMetricsHistoryDoc,
} from "@/lib/db/types/politicalMetrics";
import type { State } from "@/lib/db/types/state";
import type { StateMetrics, StateMetricValue } from "@/lib/db/types/stateMetrics";
import type { StatePolicy } from "@/lib/db/types/statePolicy";
import {
  testHypothesis,
  type HypothesisResult,
  type PanelRow,
} from "@/lib/econometrics/rules/hypothesisEngine";
import type { BalanceFlag } from "@/lib/econometrics/rules/redFlags";
import { mean } from "@/lib/econometrics/rules/statistics";

const SPENDING_CHANNEL_KEYS: Record<string, readonly string[]> = {
  education: ["education"],
  healthcare: ["healthcare", "health"],
  infrastructure: ["infrastructure", "transport", "transportation", "publicTransit"],
  publicSafety: ["publicSafety"],
  social: ["social", "welfare", "socialSecurity"],
  environment: ["environment"],
  defense: ["defense"],
};

function num(v: unknown): number {
  return typeof v === "number" && Number.isFinite(v) ? v : 0;
}

function channelSum(byCat: Record<string, number> | undefined, keys: readonly string[]): number {
  if (!byCat) return 0;
  let total = 0;
  for (const key of keys) total += num(byCat[key]);
  return total;
}

function flattenMetricGroup(
  prefix: string,
  group: Record<string, StateMetricValue | undefined> | undefined,
  out: Record<string, number>
): void {
  if (!group) return;
  for (const [k, entry] of Object.entries(group)) {
    if (entry && typeof entry.value === "number" && Number.isFinite(entry.value)) {
      out[`${prefix}.${k}`] = entry.value;
    }
  }
}

export interface CollectPanelOptions {
  countries?: readonly string[];
  maxTurns?: number;
  includeHistory?: boolean;
}

/**
 * Extracts a flat econometric panel from an isolated `ahd_sim_*` sandbox DB.
 * Emits current-turn regional rows plus historical national snapshots from
 * `politicalMetricsHistory` when available.
 */
export async function collectSandboxPanel(
  db: Db,
  options: CollectPanelOptions = {}
): Promise<PanelRow[]> {
  const countrySet = options.countries?.length ? new Set(options.countries) : null;
  const includeHistory = options.includeHistory !== false;

  const [
    states,
    federalBudgets,
    stateBudgets,
    politicalDocs,
    politicalHistories,
    macroDocs,
    stateMetricDocs,
    policies,
  ] = await Promise.all([
    db
      .collection<Pick<State, "_id" | "countryId" | "population" | "gdp">>("states")
      .find({}, { projection: { countryId: 1, population: 1, gdp: 1 } })
      .toArray(),
    db
      .collection<FederalBudget>("federalBudget")
      .find(
        {},
        {
          projection: {
            countryId: 1,
            gdp: 1,
            surplus: 1,
            debtToGdpRatio: 1,
            "spending.byCategory": 1,
            "spending.total": 1,
          },
        }
      )
      .toArray(),
    db
      .collection<Pick<StateBudget, "_id" | "stateId" | "countryId" | "spending">>("stateBudgets")
      .find({}, { projection: { stateId: 1, countryId: 1, "spending.byCategory": 1 } })
      .toArray(),
    db
      .collection<PoliticalMetricsDoc>("politicalMetrics")
      .find({}, { projection: { countryId: 1, values: 1 } })
      .toArray(),
    includeHistory
      ? db
          .collection<PoliticalMetricsHistoryDoc>("politicalMetricsHistory")
          .find({}, { projection: { entries: 1 } })
          .toArray()
      : Promise.resolve([] as PoliticalMetricsHistoryDoc[]),
    db.collection<MacroMetricsDoc>("macroMetrics").find({}).toArray(),
    db.collection<StateMetrics>("stateMetrics").find({}).toArray(),
    db
      .collection<
        Pick<
          StatePolicy,
          "stateId" | "countryId" | "legislationTypeId" | "policyOptionIndex" | "enactedTurn"
        >
      >("statePolicies")
      .find(
        {},
        {
          projection: {
            stateId: 1,
            countryId: 1,
            legislationTypeId: 1,
            policyOptionIndex: 1,
            enactedTurn: 1,
          },
        }
      )
      .toArray(),
  ]);

  const realStates = states.filter(
    (s) => !NATIONAL_SCOPE_IDS.has(s._id) && (countrySet === null || countrySet.has(s.countryId))
  );

  const countryPop = new Map<string, number>();
  for (const s of realStates) {
    countryPop.set(s.countryId, (countryPop.get(s.countryId) ?? 0) + num(s.population));
  }

  const fedByCountry = new Map<string, FederalBudget>();
  for (const fb of federalBudgets) {
    const cid = fb.countryId || (String(fb._id) === "federal" ? "US" : String(fb._id));
    fedByCountry.set(cid, fb);
  }

  const stateBudgetById = new Map<string, Record<string, number>>();
  for (const sb of stateBudgets) {
    stateBudgetById.set(sb.stateId || sb._id, sb.spending?.byCategory ?? {});
  }

  const polByRegion = new Map(politicalDocs.map((d) => [d._id, d.values]));
  const macroByRegion = new Map(macroDocs.map((d) => [d._id, d]));
  const smByRegion = new Map(stateMetricDocs.map((d) => [d._id, d]));

  const lawLevelsByScope = new Map<string, Map<string, number>>();
  let maxEnactedTurn = 0;
  for (const p of policies) {
    if (p.enactedTurn > maxEnactedTurn) maxEnactedTurn = p.enactedTurn;
    const scopeMap = lawLevelsByScope.get(p.stateId) ?? new Map<string, number>();
    scopeMap.set(p.legislationTypeId, num(p.policyOptionIndex));
    lawLevelsByScope.set(p.stateId, scopeMap);
  }

  let snapshotTurn = maxEnactedTurn;
  for (const h of politicalHistories) {
    for (const entry of h.entries ?? []) {
      if (entry.turn > snapshotTurn) snapshotTurn = entry.turn;
    }
  }

  const rows: PanelRow[] = [];

  for (const s of realStates) {
    const metrics: Record<string, number> = {};
    const fb = fedByCountry.get(s.countryId);
    const pop = num(s.population);
    const cPop = countryPop.get(s.countryId) ?? 0;
    const gdp = fb ? num(fb.gdp) : 0;
    const gdpPerCapita = cPop > 0 && gdp > 0 ? gdp / cPop : 0;
    const normFactor = gdpPerCapita > 0 ? US_REFERENCE_GDP_PER_CAPITA / gdpPerCapita : 1;

    if (fb) {
      metrics["fiscal.gdp"] = gdp;
      metrics["fiscal.debtToGdp"] = num(fb.debtToGdpRatio);
      metrics["fiscal.deficitPctGdp"] = gdp > 0 ? (-num(fb.surplus) / gdp) * 100 : 0;
    }

    const stCat = stateBudgetById.get(s._id);
    for (const [channel, keys] of Object.entries(SPENDING_CHANNEL_KEYS)) {
      const fedPc = cPop > 0 ? channelSum(fb?.spending?.byCategory, keys) / cPop : 0;
      const stPc = pop > 0 ? channelSum(stCat, keys) / pop : 0;
      const totalLocalPc = fedPc + stPc;
      metrics[`spending.${channel}.perCapitaNorm`] = totalLocalPc * normFactor;
      metrics[`spending.${channel}.pctGdp`] =
        gdpPerCapita > 0 ? (totalLocalPc / gdpPerCapita) * 100 : 0;
    }

    const polValues = polByRegion.get(s._id);
    if (polValues) {
      for (const [metricId, value] of Object.entries(polValues)) {
        if (typeof value === "number" && Number.isFinite(value)) {
          metrics[`political.${metricId}`] = value;
        }
      }
    }

    const macro = macroByRegion.get(s._id);
    if (macro) {
      flattenMetricGroup(
        "macro.economic",
        macro.economic as Record<string, StateMetricValue | undefined>,
        metrics
      );
      flattenMetricGroup(
        "macro.population",
        macro.population as Record<string, StateMetricValue | undefined>,
        metrics
      );
      if (macro.governance) {
        flattenMetricGroup(
          "macro.governance",
          macro.governance as Record<string, StateMetricValue | undefined>,
          metrics
        );
      }
    }

    const sm = smByRegion.get(s._id);
    if (sm) {
      for (const [cat, obj] of Object.entries(sm)) {
        if (cat === "_id" || cat === "countryId" || cat === "lastUpdated") continue;
        if (obj && typeof obj === "object" && !Array.isArray(obj)) {
          flattenMetricGroup(
            `state.${cat}`,
            obj as Record<string, StateMetricValue | undefined>,
            metrics
          );
        }
      }
    }

    const regLaws = lawLevelsByScope.get(s._id);
    if (regLaws) {
      for (const [lawId, lvl] of regLaws) {
        metrics[`law.${lawId}.level`] = lvl;
      }
    }

    rows.push({
      entityId: s._id,
      countryId: s.countryId,
      turn: snapshotTurn,
      metrics,
    });
  }

  if (includeHistory) {
    const maxTurns = options.maxTurns ?? Number.POSITIVE_INFINITY;
    for (const h of politicalHistories) {
      const cid = String(h._id);
      if (countrySet !== null && !countrySet.has(cid)) continue;
      const fb = fedByCountry.get(cid);
      const cPop = countryPop.get(cid) ?? 0;
      const gdp = fb ? num(fb.gdp) : 0;
      const gdpPerCapita = cPop > 0 && gdp > 0 ? gdp / cPop : 0;
      const normFactor = gdpPerCapita > 0 ? US_REFERENCE_GDP_PER_CAPITA / gdpPerCapita : 1;

      for (const entry of h.entries ?? []) {
        if (entry.turn > maxTurns) continue;
        const metrics: Record<string, number> = {};
        for (const [metricId, value] of Object.entries(entry.values ?? {})) {
          if (typeof value === "number" && Number.isFinite(value)) {
            metrics[`political.${metricId}`] = value;
          }
        }
        if (fb) {
          for (const [channel, keys] of Object.entries(SPENDING_CHANNEL_KEYS)) {
            const fedPc = cPop > 0 ? channelSum(fb.spending?.byCategory, keys) / cPop : 0;
            metrics[`spending.${channel}.perCapitaNorm`] = fedPc * normFactor;
            metrics[`spending.${channel}.pctGdp`] =
              gdpPerCapita > 0 ? (fedPc / gdpPerCapita) * 100 : 0;
          }
        }
        rows.push({
          entityId: `national:${cid}`,
          countryId: cid,
          turn: entry.turn,
          metrics,
        });
      }
    }
  }

  return rows;
}

export interface CounterfactualMetricDelta {
  metric: string;
  controlMean: number;
  treatmentMean: number;
  delta: number;
  pctChange: number | null;
  deltaPerPctGdpSpend: number | null;
}

export interface CounterfactualComparisonReport {
  controlEntities: number;
  treatmentEntities: number;
  fiscalSpendDeltaPctGdp: number | null;
  deltas: CounterfactualMetricDelta[];
  didResult?: HypothesisResult;
  flags: BalanceFlag[];
}

/**
 * Joins a control and treatment sandbox DB, returning per-metric mean deltas,
 * ROI relative to fiscal spending change, and an optional DiD test.
 */
export async function compareCounterfactualDbs(
  controlDb: Db,
  treatmentDb: Db,
  options: {
    countries?: readonly string[];
    spendMetric?: string;
    outcomeMetric?: string;
    treatmentTurn?: number;
  } = {}
): Promise<CounterfactualComparisonReport> {
  const [controlRows, treatmentRows] = await Promise.all([
    collectSandboxPanel(controlDb, { countries: options.countries, includeHistory: true }),
    collectSandboxPanel(treatmentDb, { countries: options.countries, includeHistory: true }),
  ]);

  const latestByEntity = (rows: readonly PanelRow[]): Map<string, PanelRow> => {
    const out = new Map<string, PanelRow>();
    for (const r of rows) {
      if (r.entityId.startsWith("national:")) continue;
      const prev = out.get(r.entityId);
      if (!prev || r.turn >= prev.turn) out.set(r.entityId, r);
    }
    return out;
  };

  const cMap = latestByEntity(controlRows);
  const tMap = latestByEntity(treatmentRows);
  const sharedIds = [...cMap.keys()].filter((id) => tMap.has(id));

  const metricKeys = new Set<string>();
  for (const id of sharedIds) {
    for (const k of Object.keys(cMap.get(id)!.metrics)) metricKeys.add(k);
    for (const k of Object.keys(tMap.get(id)!.metrics)) metricKeys.add(k);
  }

  const spendKey = options.spendMetric ?? "spending.healthcare.pctGdp";
  const cSpend = sharedIds
    .map((id) => cMap.get(id)!.metrics[spendKey])
    .filter((v): v is number => Number.isFinite(v));
  const tSpend = sharedIds
    .map((id) => tMap.get(id)!.metrics[spendKey])
    .filter((v): v is number => Number.isFinite(v));
  const fiscalSpendDeltaPctGdp =
    cSpend.length > 0 && tSpend.length > 0 ? mean(tSpend) - mean(cSpend) : null;

  const deltas: CounterfactualMetricDelta[] = [];
  for (const metric of [...metricKeys].sort()) {
    const cVals: number[] = [];
    const tVals: number[] = [];
    for (const id of sharedIds) {
      const cv = cMap.get(id)!.metrics[metric];
      const tv = tMap.get(id)!.metrics[metric];
      if (Number.isFinite(cv) && Number.isFinite(tv)) {
        cVals.push(cv);
        tVals.push(tv);
      }
    }
    if (cVals.length === 0) continue;
    const cm = mean(cVals);
    const tm = mean(tVals);
    const delta = tm - cm;
    const pctChange = Math.abs(cm) > 1e-9 ? (delta / Math.abs(cm)) * 100 : null;
    const deltaPerPctGdpSpend =
      fiscalSpendDeltaPctGdp !== null && Math.abs(fiscalSpendDeltaPctGdp) > 1e-6
        ? delta / fiscalSpendDeltaPctGdp
        : null;
    deltas.push({
      metric,
      controlMean: cm,
      treatmentMean: tm,
      delta,
      pctChange,
      deltaPerPctGdpSpend,
    });
  }

  const flags: BalanceFlag[] = [];
  let didResult: HypothesisResult | undefined;
  if (options.outcomeMetric) {
    const pooled: PanelRow[] = [
      ...controlRows.map((r) => ({ ...r, entityId: `c:${r.entityId}`, treated: false })),
      ...treatmentRows.map((r) => ({ ...r, entityId: `t:${r.entityId}`, treated: true })),
    ];
    try {
      didResult = testHypothesis(pooled, {
        x: spendKey,
        y: options.outcomeMetric,
        method: "did",
        treatmentTurn: options.treatmentTurn,
      });
      flags.push(...didResult.flags);
    } catch {
      // Insufficient overlapping pre/post history for DiD; delta table remains valid.
    }
  }

  return {
    controlEntities: cMap.size,
    treatmentEntities: tMap.size,
    fiscalSpendDeltaPctGdp,
    deltas,
    didResult,
    flags,
  };
}

function escapeCsvCell(value: string | number | boolean | null | undefined): string {
  if (value === null || value === undefined) return "";
  const str = String(value);
  return /[",\n\r]/.test(str) ? `"${str.replace(/"/g, '""')}"` : str;
}

export function panelToCsv(rows: readonly PanelRow[]): string {
  const metricCols = [...new Set(rows.flatMap((r) => Object.keys(r.metrics)))].sort();
  const header = ["entityId", "countryId", "turn", "treated", ...metricCols];
  const lines = [header.join(",")];
  for (const r of rows) {
    lines.push(
      [
        escapeCsvCell(r.entityId),
        escapeCsvCell(r.countryId ?? ""),
        escapeCsvCell(r.turn),
        escapeCsvCell(r.treated ?? ""),
        ...metricCols.map((k) => escapeCsvCell(r.metrics[k] ?? "")),
      ].join(",")
    );
  }
  return lines.join("\n");
}
