import { getDb } from "@/lib/mongodb";
import type { Db } from "mongodb";
import type { FederalBudget, EnactedLaw } from "@/lib/db/types/budget";
import { NATIONAL_SCOPE, NATIONAL_SCOPE_IDS } from "@/lib/constants/nationalScope";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import {
  DOMINANCE_FLOOR,
  economicModelEra,
  resolveSeedEconomicModel,
  type EconomicModelState,
  type EconomicModelId,
} from "@/lib/constants/economicModels";
import { classify, type ClassifyInput } from "@/lib/economicModels/classify";
import { transition } from "@/lib/economicModels/hysteresis";
import { loadSectorRevenueRows } from "@/lib/metricEngine/sectorRevenueInputs";
import { sectorRevenueTaxProvider } from "@/lib/metricEngine/providers";
import type { Corporation } from "@/lib/db/types";
import { isStateOwned } from "@/lib/nationalization/nationalCorporation";
import { getStatesCollection } from "@/lib/db/collections/states";
import { getFederalBudgetCollection } from "@/lib/db/collections/federalBudget";
import { getCorporationsCollection } from "@/lib/db/collections/corporations";
import { macroMetricsCollection } from "@/lib/db/repositories/macroMetrics";
import { enactedLawsCollection } from "@/lib/db/repositories/enactedLaws";

/** Owned + background sector revenue rolled up by CorporationType for one region. */
interface RegionRevenue {
  byType: Record<string, number>;
  total: number;
}

const clamp = (x: number, lo: number, hi: number) => Math.max(lo, Math.min(hi, x));

/** Per-category budget shares from a `spending.byCategory` map. */
function spendingShares(byCategory: Record<string, number> | undefined): Record<string, number> {
  if (!byCategory) return {};
  const total = Object.values(byCategory).reduce((s, v) => s + (v || 0), 0);
  if (total <= 0) return {};
  const out: Record<string, number> = {};
  for (const [cat, v] of Object.entries(byCategory)) out[cat] = (v || 0) / total;
  return out;
}

/** Classify a region/country and resolve its named model via cold-start or hysteresis. */
function classifyAndTransition(
  prev: EconomicModelState | undefined,
  input: ClassifyInput,
  seedModel: EconomicModelId | undefined,
  now: Date
): EconomicModelState {
  const result = classify(prev?.scores ?? {}, input);

  let current: EconomicModelId;
  let challenger: EconomicModelState["challenger"];
  if (!prev) {
    // Cold start: scores are the computed affinities (no drift lag); the named
    // model is the config seed if present, else the leader (or mixed below floor).
    current = seedModel ?? (result.intensity >= DOMINANCE_FLOOR ? result.leader : "mixed");
  } else {
    const t = transition(
      { current: prev.current, challenger: prev.challenger },
      result.leader,
      result.scores
    );
    current = t.current;
    challenger = t.challenger;
  }

  // Intensity = the DISPLAYED model's own score (equals the leader's in steady
  // state; clearer than the leader's during a contested transition). "mixed" → 0.
  const intensity = clamp(result.scores[current] ?? 0, 0, 100);
  return {
    current,
    intensity,
    scores: result.scores,
    drivers: result.signals[current],
    challenger,
    lastUpdated: now,
  };
}

/**
 * P7 economic-model classification phase. The economic model is NATIONAL ONLY — a
 * country has one model that governs all its regions (regions neither own nor display
 * their own). For each country, rolls up Σ regional sector revenue (by CorporationType),
 * federal spending shares, and active flagship laws, computes the classification (graded
 * sector + spend + law → blended affinity → drifting scores → leader/intensity →
 * hysteresis), and writes the `economicModel` subdoc onto the national-scope `stateMetrics`
 * doc. Effect channels (corp alignment, sector concentration, synergy nudges) all read
 * this national model for every region in the country. Runs after the metric engine +
 * budget + nationalMetrics (all inputs settled, §7).
 */
export async function processEconomicModelTurn(
  _turn: number,
  startingYear?: number,
  cadence = 1
): Promise<{ regionsProcessed: number; countriesProcessed: number }> {
  const db: Db = await getDb();
  // Era-specific seed identities (1991 vs 2019) cold-start a fresh game.
  const era = economicModelEra(startingYear);
  // Revenue and national ownership use the same snapshot within this phase.
  const statesRead = (await getStatesCollection(db))
    .find({}, { projection: { _id: 1, countryId: 1, gdp: 1 } })
    .toArray();
  const corporationsRead = (await getCorporationsCollection(db))
    .find({}, { batchSize: 5000 })
    .project<Pick<Corporation, "_id" | "countryId" | "countryOwnerId" | "ownershipState">>({
      countryId: 1,
      countryOwnerId: 1,
      ownershipState: 1,
    })
    .toArray();
  const sectorInputs = Promise.all([
    loadSectorRevenueRows(db, "classification"),
    corporationsRead,
  ] as const);
  const [
    states,
    allStateMetrics,
    sectorTax,
    enactedLaws,
    federalBudgets,
    [corporateSectors, corporations],
  ] = await Promise.all([
    statesRead,
    // SP5: the model inputs (economic.*) live on macroMetrics now.
    macroMetricsCollection(db)
      .find({}, { projection: { _id: 1, economicModel: 1 } })
      .toArray(),
    // Classification uses host-currency revenue and background activity only.
    // Skip plant volume calculations and their configuration read.
    sectorRevenueTaxProvider(db, 0, {
      states: statesRead,
      sectorInputs,
      gameConfig: null,
      skipSalesTax: true,
    }),
    enactedLawsCollection(db)
      .find({ repealedAt: { $exists: false } })
      .project<Pick<EnactedLaw, "legislationTypeId" | "countryId">>({
        legislationTypeId: 1,
        countryId: 1,
      })
      .toArray(),
    (await getFederalBudgetCollection(db))
      .find({})
      .project<Pick<FederalBudget, "_id" | "countryId" | "spending">>({
        countryId: 1,
        spending: 1,
      })
      .toArray(),
    sectorInputs,
  ]);

  const metricsById = new Map(allStateMetrics.map((m) => [String(m._id), m]));

  // §State-Capitalist lever: per-region + per-country share of ALL the economy's
  // sectors owned by National Corporations (state ownership). When ≥
  // STATE_CAPITALIST_OWNERSHIP_THRESHOLD it drives the State-Capitalist affinity.
  // The denominator counts EVERY sector, corporate-owned and background, so the
  // share reflects how much of the whole economy the state controls.
  const natCorpIds = new Set<string>();
  for (const c of corporations) if (isStateOwned(c)) natCorpIds.add(String(c._id));
  const ownTotalByCountry = new Map<string, number>();
  const ownSoeByCountry = new Map<string, number>();
  const bump = (m: Map<string, number>, k: string, n = 1) => m.set(k, (m.get(k) ?? 0) + n);
  for (const sec of corporateSectors) {
    const country = String(sec.countryId);
    bump(ownTotalByCountry, country);
    if (natCorpIds.has(String(sec.corporationId))) {
      bump(ownSoeByCountry, country);
    }
  }
  // The background economy is part of the economy NOT nationalized: it counts toward the
  // TOTAL (denominator) but never as state-owned.
  const countryByState = new Map(states.map((s) => [String(s._id), String(s.countryId)]));
  for (const [stateId, list] of sectorTax.backgroundByState) {
    const country = countryByState.get(String(stateId));
    if (country) bump(ownTotalByCountry, country, list.length);
  }
  const ownershipShare = (soe: number | undefined, total: number | undefined): number =>
    total && total > 0 ? (soe ?? 0) / total : 0;

  // Active flagship-law tags per country (legislationTypeId — best-effort until a
  // law taxonomy lands; intent tags in the registry won't match yet, so the Law
  // signal is largely inert by design, with Sector + Spending carrying the weight).
  const lawTagsByCountry = new Map<string, Set<string>>();
  for (const law of enactedLaws) {
    if (!law.countryId) continue;
    const set = lawTagsByCountry.get(law.countryId) ?? new Set<string>();
    set.add(law.legislationTypeId);
    lawTagsByCountry.set(law.countryId, set);
  }

  const spendByCountry = new Map<string, Record<string, number>>();
  for (const fb of federalBudgets) {
    const countryId = fb.countryId || (String(fb._id) === "federal" ? "US" : String(fb._id));
    spendByCountry.set(countryId, spendingShares(fb.spending?.byCategory));
  }
  const regionRevenue = (stateId: string): RegionRevenue => {
    const byType: Record<string, number> = {};
    let total = 0;
    const owned = sectorTax.ownedByState.get(stateId) ?? [];
    const background = sectorTax.backgroundByState.get(stateId) ?? [];
    for (const r of owned) {
      if (r.sectorType) byType[r.sectorType] = (byType[r.sectorType] ?? 0) + r.revenue;
      total += r.revenue;
    }
    for (const r of background) {
      if (r.sectorType) byType[r.sectorType] = (byType[r.sectorType] ?? 0) + r.revenue;
      total += r.revenue;
    }
    return { byType, total };
  };

  const now = new Date();
  const ops: Array<{
    updateOne: { filter: { _id: string }; update: { $set: { economicModel: EconomicModelState } } };
  }> = [];

  const realStates = states.filter((s) => !NATIONAL_SCOPE_IDS.has(String(s._id)));
  const statesByCountry = new Map<CountryId, typeof realStates>();
  for (const state of realStates) {
    const countryStates = statesByCountry.get(state.countryId) ?? [];
    countryStates.push(state);
    statesByCountry.set(state.countryId, countryStates);
  }

  // ── National classification (Σ regional sector revenue — SSOT) ──────────────
  // The model is national only; regions inherit it via the effect channels.
  let countriesProcessed = 0;
  for (const [nationalId, countryId] of Object.entries(NATIONAL_SCOPE) as [string, CountryId][]) {
    const countryStates = statesByCountry.get(countryId) ?? [];
    if (countryStates.length === 0) continue;
    const byType: Record<string, number> = {};
    let total = 0;
    for (const st of countryStates) {
      const r = regionRevenue(String(st._id));
      for (const [type, rev] of Object.entries(r.byType)) byType[type] = (byType[type] ?? 0) + rev;
      total += r.total;
    }
    const input: ClassifyInput = {
      revenueByType: byType,
      totalRevenue: total,
      spendingShare: spendByCountry.get(countryId) ?? {},
      activeLawTags: lawTagsByCountry.get(countryId) ?? new Set<string>(),
      stateOwnershipShare: ownershipShare(
        ownSoeByCountry.get(countryId),
        ownTotalByCountry.get(countryId)
      ),
    };
    const seed = resolveSeedEconomicModel(COUNTRY_CONFIGS[countryId]?.seedEconomicModel, era);
    let next = classifyAndTransition(metricsById.get(nationalId)?.economicModel, input, seed, now);
    for (let step = 1; step < cadence; step++) {
      next = classifyAndTransition(next, input, seed, now);
    }
    ops.push({
      updateOne: { filter: { _id: nationalId }, update: { $set: { economicModel: next } } },
    });
    countriesProcessed += 1;
  }

  if (ops.length > 0) {
    // SP5: economicModel rides on the macroMetrics doc.
    await macroMetricsCollection(db).bulkWrite(ops);
  }
  // regionsProcessed retained in the return shape for the phase logger; the model is
  // national-only now, so no regional docs are written.
  return { regionsProcessed: 0, countriesProcessed };
}
