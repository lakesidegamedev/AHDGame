/**
 * Loads the technology diffusion snapshot (lib/constants/techTree/diffusion):
 * each country's readiness from its regions' R&D intensity, tertiary
 * attainment and export share plus its energy balance, and the countries
 * where each tiered method already runs.
 *
 * Four projected reads in parallel. Command and query paths pass the one
 * country they price and share one operator scan a minute; the NPP turn phases read every country at once and may
 * pass the sector rows they already hold so the operator scan is free.
 */
import type { Db, Filter } from "mongodb";
import type { CorporateSector } from "@/lib/db/types/corporation";
import type { State } from "@/lib/db/types/state";
import type { StateMetrics } from "@/lib/db/types/stateMetrics";
import { SECTOR_STRATEGIES } from "@/lib/constants/sectorStrategies";
import {
  computeTechReadiness,
  countryDiffusionContext,
  strategyOpenYear,
  operatorCountriesByStrategy,
  presetUsesTechDiffusion,
  weightedMean,
  type DiffusionAdopter,
  type TechDiffusionSnapshot,
} from "@/lib/constants/techTree/diffusion";
import { getDecadeById } from "@/lib/constants/techTree/decades";
import type { StrategyDiffusionWorld } from "@/lib/constants/techTree/strategyAvailability";
import { createDbScopedCache } from "@/lib/db/clientScopedCache";
import { registerSectorCacheInvalidator } from "@/lib/corporations/sectorSnapshotCache";
import { unwrapBoundDb } from "@/lib/db/sessionDbUnwrap";
import { statesCollection } from "@/lib/db/repositories/states";
import { corporateSectorsCollection } from "@/lib/db/repositories/corporateSectors";
import { macroMetricsCollection } from "@/lib/db/repositories/macroMetrics";
import { commodityPricesCollection } from "@/lib/db/repositories/commodityPrices";

/** Every method with a tier: the only ones diffusion can delay. */
const TIERED_STRATEGY_IDS: readonly string[] = [
  ...new Set(
    Object.values(SECTOR_STRATEGIES)
      .flat()
      .filter((strategy) => strategy.minDecade)
      .map((strategy) => strategy.id)
  ),
];

interface MethodOperatorRow {
  _id: { strategyId: string; countryId: string };
}

/** Which countries run each method moves slowly, and finding out scans every sector. */
const OPERATORS_TTL_MS = 60_000;
const operatorsCache = createDbScopedCache<{
  expiresAt: number;
  promise: Promise<MethodOperatorRow[]>;
}>();
registerSectorCacheInvalidator((db) => {
  operatorsCache.delete(db);
});

function readMethodOperators(db: Db): Promise<MethodOperatorRow[]> {
  return corporateSectorsCollection(db)
    .aggregate<MethodOperatorRow>([
      { $match: { strategyId: { $in: TIERED_STRATEGY_IDS }, mothballed: { $ne: true } } },
      { $group: { _id: { strategyId: "$strategyId", countryId: "$countryId" } } },
    ])
    .toArray();
}

function loadSharedMethodOperators(db: Db): Promise<MethodOperatorRow[]> {
  if (unwrapBoundDb(db) !== db) return readMethodOperators(db);
  const now = Date.now();
  const cached = operatorsCache.peek(db);
  if (cached && cached.expiresAt > now) return cached.promise;
  const promise = readMethodOperators(db).catch((err) => {
    if (operatorsCache.peek(db)?.promise === promise) operatorsCache.delete(db);
    throw err;
  });
  operatorsCache.set(db, { expiresAt: now + OPERATORS_TTL_MS, promise });
  return promise;
}

type OperatorRow = Pick<CorporateSector, "strategyId" | "countryId" | "mothballed">;

export async function loadTechDiffusionSnapshot(
  db: Db,
  options: { countryIds?: readonly string[]; sectors?: Iterable<OperatorRow> } = {}
): Promise<TechDiffusionSnapshot> {
  const countryFilter = options.countryIds ? { countryId: { $in: [...options.countryIds] } } : {};
  const [states, metrics, energy, operatorRows] = await Promise.all([
    statesCollection(db)
      .find(countryFilter as Filter<State>, { projection: { countryId: 1, population: 1 } })
      .toArray(),
    macroMetricsCollection(db)
      .find(countryFilter as Filter<StateMetrics>, {
        projection: {
          countryId: 1,
          "economic.rdIntensity.value": 1,
          "economic.exportDependency.value": 1,
          "population.tertiaryAttainment.value": 1,
        },
      })
      .toArray(),
    commodityPricesCollection(db).findOne(
      { commodity: "energy" },
      { projection: { stateSupply: 1, stateDemand: 1 } }
    ),
    options.sectors
      ? Promise.resolve(null)
      : options.countryIds
        ? loadSharedMethodOperators(db)
        : readMethodOperators(db),
  ]);

  const metricsById = new Map(metrics.map((doc) => [String(doc._id), doc]));
  const statesByCountry = new Map<string, Pick<State, "_id" | "population">[]>();
  for (const state of states) {
    if (!state.countryId) continue;
    const list = statesByCountry.get(state.countryId) ?? [];
    list.push(state);
    statesByCountry.set(state.countryId, list);
  }

  const readinessByCountry = new Map<string, number>();
  for (const [countryId, countryStates] of statesByCountry) {
    const rows = countryStates.map((state) => ({
      doc: metricsById.get(String(state._id)),
      weight: state.population ?? 0,
    }));
    let supply = 0;
    let demand = 0;
    for (const state of countryStates) {
      supply += energy?.stateSupply?.[state._id] ?? 0;
      demand += energy?.stateDemand?.[state._id] ?? 0;
    }
    readinessByCountry.set(
      countryId,
      computeTechReadiness({
        rdIntensityPct: weightedMean(
          rows.map((row) => ({ value: row.doc?.economic?.rdIntensity?.value, weight: row.weight }))
        ),
        tertiaryAttainmentPct: weightedMean(
          rows.map((row) => ({
            value: row.doc?.population?.tertiaryAttainment?.value,
            weight: row.weight,
          }))
        ),
        exportSharePct: weightedMean(
          rows.map((row) => ({
            value: row.doc?.economic?.exportDependency?.value,
            weight: row.weight,
          }))
        ),
        energySupplyRatio: demand > 0 ? supply / demand : undefined,
      })
    );
  }

  const operators = operatorRows
    ? operatorCountriesByStrategy(
        operatorRows.map((row) => ({
          strategyId: row._id.strategyId,
          countryId: row._id.countryId,
        }))
      )
    : operatorCountriesByStrategy(options.sectors ?? []);

  return { readinessByCountry, operatorCountriesByStrategy: operators };
}

/**
 * The diffusion context for one company's sector, or undefined when the world
 * has not opted in or tech trees are off (one country read).
 */
export async function loadStrategyDiffusionWorld(
  db: Db,
  input: {
    preset: string | undefined;
    techTreesEnabled: boolean;
    countryId: string | undefined;
    adopter: DiffusionAdopter;
  }
): Promise<StrategyDiffusionWorld | undefined> {
  if (!input.techTreesEnabled || !presetUsesTechDiffusion(input.preset) || !input.countryId) {
    return undefined;
  }
  const snapshot = await loadTechDiffusionSnapshot(db, { countryIds: [input.countryId] });
  return { snapshot, countryId: input.countryId, adopter: input.adopter };
}

/** Opening years shared by Research and the Operations picker. */
export async function loadMethodOpeningYears(
  db: Db,
  preset: string | undefined,
  countryIds: readonly string[],
  adopter: DiffusionAdopter
): Promise<Map<string, Record<string, number>>> {
  const countries = [...new Set(countryIds.filter(Boolean))];
  if (!countries.length) return new Map();
  const snapshot = presetUsesTechDiffusion(preset)
    ? await loadTechDiffusionSnapshot(db, { countryIds: countries })
    : undefined;
  const methods = Object.values(SECTOR_STRATEGIES)
    .flat()
    .filter((method) => method.minDecade && (adopter === "npp" || !method.requiresTechUnlock));
  return new Map(
    countries.map((countryId) => [
      countryId,
      Object.fromEntries(
        methods.flatMap((method) => {
          if (!method.minDecade) return [];
          const context = countryDiffusionContext(snapshot, countryId, adopter, method.id);
          const year = context
            ? strategyOpenYear(method, context)
            : getDecadeById(method.minDecade)?.startYear;
          return year == null ? [] : [[method.id, year]];
        })
      ),
    ])
  );
}
