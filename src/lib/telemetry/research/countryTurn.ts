/**
 * Shell for the research country-turn panel.
 *
 * Collect the country rows together after closing reports and ledger
 * reconciliation. Use the supplied database for every read and the bulk
 * upsert, including when a simulation supplies an isolated database.
 *
 * Sovereign principal is the authoritative `federalBudget.debt.principal`
 * (resynced from the bond ledger); the flows come from the same ledger, so the
 * annual reconciliation in `buildAnnualFiscalPanel` exposes any drift instead
 * of hiding it.
 */
import type { Db } from "mongodb";
import { COUNTRY_CONFIGS, type CountryId } from "@/lib/constants/countries";
import { TURNS_PER_YEAR } from "@/lib/constants/turnTime";
import { getNationalDocId } from "@/lib/constants/nationalScope";
import { getNationalBudgetId } from "@/lib/bonds/sovereign";
import { getInflationTarget } from "@/lib/budget/inflation";
import { isBankGovernmentControlled } from "@/lib/centralBank/governance";
import { SYSTEM_RATE_ACTOR } from "@/lib/centralBank/rateHistory";
import { getCountryTurnTelemetryCollection } from "@/lib/db/collections/researchTelemetry";
import type { CentralBank } from "@/lib/db/types/centralBank";
import type { ExchangeRate } from "@/lib/db/types/exchangeRate";
import type { State } from "@/lib/db/types/state";
import type { StateMetrics } from "@/lib/db/types/stateMetrics";
import type { ConflictDoc } from "@/lib/db/types/conflict";
import { listActiveConflicts } from "@/lib/db/collections/conflicts";
import type { LongHorizonContext } from "@/lib/telemetry/longHorizon/telemetry";
import {
  buildCountryTurnRow,
  sovereignFlowsForTurn,
  weightedMean,
  type CountryTurnRow,
} from "./rules";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { bondsCollection } from "@/lib/db/repositories/bonds";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { statesCollection } from "@/lib/db/repositories/states";
import { exchangeRatesCollection } from "@/lib/db/repositories/exchangeRates";
import { macroMetricsCollection } from "@/lib/db/repositories/macroMetrics";

/** Recent-first change from the bank's rate ledger when it landed on `turn`. */
function changeThisTurn(bank: CentralBank, turn: number) {
  if (bank.lastRateChangeTurn !== turn) return null;
  const last = bank.rateHistory?.[bank.rateHistory.length - 1];
  if (!last) return null;
  return {
    previousRate: last.previousRate,
    newRate: last.newRate,
    bySystem: String(last.changedBy) === String(SYSTEM_RATE_ACTOR),
  };
}

function conflictIdsByCountry(conflicts: readonly ConflictDoc[]): Map<string, string[]> {
  const out = new Map<string, string[]>();
  for (const c of conflicts) {
    const countries = new Set<string>([...c.sideA.countries, ...c.sideB.countries]);
    for (const country of countries) {
      const list = out.get(country) ?? [];
      list.push(String(c._id));
      out.set(country, list);
    }
  }
  return out;
}

export async function buildCountryTurnRows(
  db: Db,
  ctx: LongHorizonContext,
  turn: number,
  observedAt: Date
): Promise<CountryTurnRow[]> {
  const [banks, budgets, rates, states, metrics, sovereignBonds, conflicts] = await Promise.all([
    centralBanksCollection(db)
      .find(
        {},
        {
          projection: {
            _id: 0,
            countryId: 1,
            primeRate: 1,
            primeRateSmoothed: 1,
            governmentControlled: 1,
            fomcBoard: 1,
            chairMode: 1,
            chairCharacterId: 1,
            lastRateChangeTurn: 1,
            // changeThisTurn only observes the final rate decision.
            rateHistory: { $slice: -1 },
          },
        }
      )
      .toArray(),
    federalBudgetCollection(db)
      .find(
        { mergedInto: { $exists: false } },
        {
          projection: {
            countryId: 1,
            "economicFactors.inflationRate": 1,
            "economicFactors.wageGrowth": 1,
            "economicFactors.tradeGrowth": 1,
            gdp: 1,
            fiscalYear: 1,
            revenue: 1,
            spending: 1,
            surplus: 1,
            treasuryBalance: 1,
            "debt.principal": 1,
            "debt.interestRate": 1,
            debtToGdpRatio: 1,
            gdpSmoothed: 1,
            creditRating: 1,
          },
        }
      )
      .toArray(),
    exchangeRatesCollection(db)
      .find(
        {},
        {
          projection: {
            _id: 0,
            countryId: 1,
            currencyCode: 1,
            fxRegime: 1,
            monetaryRegime: 1,
            capitalControls: 1,
            rate: 1,
          },
        }
      )
      .toArray(),
    statesCollection(db)
      .find(
        {},
        { batchSize: 1_000, projection: { countryId: 1, gdp: 1, outputGap: 1, population: 1 } }
      )
      .toArray(),
    macroMetricsCollection(db)
      .find(
        {},
        {
          batchSize: 1_000,
          projection: {
            "economic.unemploymentRate.value": 1,
            "economic.gdpGrowth.value": 1,
          },
        }
      )
      .toArray(),
    bondsCollection(db)
      .find(
        {
          issuerType: "sovereign",
          $or: [
            { matured: { $ne: true } },
            { issuedAtTurn: turn },
            { redeemedAtTurn: turn },
            { defaultedAtTurn: turn },
          ],
        },
        {
          batchSize: 5_000,
          projection: {
            _id: 0,
            countryId: 1,
            matured: 1,
            defaulted: 1,
            totalIssued: 1,
            couponRate: 1,
            issuedAtTurn: 1,
            redeemedAtTurn: 1,
            defaultedAtTurn: 1,
          },
        }
      )
      .toArray(),
    listActiveConflicts(db),
  ]);

  const bankByCountry = new Map(banks.map((b) => [String(b.countryId), b]));
  const rateByCountry = new Map(rates.map((r) => [String(r.countryId), r]));
  const statesByCountry = new Map<string, State[]>();
  for (const s of states) {
    const list = statesByCountry.get(String(s.countryId)) ?? [];
    list.push(s);
    statesByCountry.set(String(s.countryId), list);
  }
  const metricsById = new Map(metrics.map((m) => [String(m._id), m]));
  const warsByCountry = conflictIdsByCountry(conflicts);

  const rows: CountryTurnRow[] = [];
  for (const budget of budgets) {
    const country = String(budget.countryId ?? budget._id);
    const countryId = country as CountryId;
    if (!COUNTRY_CONFIGS[countryId]) continue;
    if (String(budget._id) !== getNationalBudgetId(countryId)) continue;

    const bank = bankByCountry.get(country);
    const fx = rateByCountry.get(country);
    const regions = statesByCountry.get(country) ?? [];
    const regionMetric = (s: State) => metricsById.get(String(s._id));
    const national = (() => {
      const id = getNationalDocId(countryId);
      return id ? metricsById.get(id) : undefined;
    })();
    const regionalGrowth = weightedMean(
      regions.map((s) => ({ value: regionMetric(s)?.economic?.gdpGrowth?.value, weight: s.gdp }))
    );
    const flows = sovereignFlowsForTurn(sovereignBonds, country, turn, TURNS_PER_YEAR);

    rows.push(
      buildCountryTurnRow({
        worldId: ctx.worldId,
        sourceClass: ctx.sourceClass,
        ...(ctx.runId !== undefined ? { runId: ctx.runId } : {}),
        ...(ctx.seed !== undefined ? { seed: ctx.seed } : {}),
        ...(ctx.codeVersion !== undefined ? { codeVersion: ctx.codeVersion } : {}),
        turn,
        year: ctx.year,
        foundingTurn: ctx.foundingTurn,
        observedAt,
        country,
        currencyCode: fx?.currencyCode ?? null,
        macro: {
          inflationRate: budget.economicFactors?.inflationRate,
          targetInflation: getInflationTarget(countryId, ctx.year),
          primeRate: bank?.primeRate,
          effectiveRate: bank?.primeRateSmoothed ?? bank?.primeRate,
          gdpGrowth: national?.economic?.gdpGrowth?.value ?? regionalGrowth,
          outputGap: weightedMean(regions.map((s) => ({ value: s.outputGap, weight: s.gdp }))),
          unemploymentRate: weightedMean(
            regions.map((s) => ({
              value: regionMetric(s)?.economic?.unemploymentRate?.value,
              weight: s.population,
            }))
          ),
          wageGrowth: budget.economicFactors?.wageGrowth,
          tradeGrowth: budget.economicFactors?.tradeGrowth,
          gdp: budget.gdp,
        },
        monetary: {
          hasBank: !!bank,
          ...(bank
            ? {
                governmentControlled: isBankGovernmentControlled(bank, countryId, ctx.startingYear),
                hasCommittee: (bank.fomcBoard?.length ?? 0) > 0,
                chairIsPlayer: bank.chairMode !== "npp" && !!bank.chairCharacterId,
                lastRateChangeTurn: bank.lastRateChangeTurn,
                changeThisTurn: changeThisTurn(bank, turn),
              }
            : {}),
          fxRegime: fx?.fxRegime ?? "float",
          monetaryRegime: fx?.monetaryRegime ?? "pegged",
          capitalControls: fx?.capitalControls ?? false,
          exchangeRate: fx?.rate,
        },
        fiscal: {
          hasBudget: true,
          fiscalYear: budget.fiscalYear,
          revenue: { ...budget.revenue },
          spending: budget.spending,
          surplus: budget.surplus,
          treasuryBalance: budget.treasuryBalance,
          debtPrincipal: budget.debt?.principal,
          debtInterestRate: budget.debt?.interestRate,
          debtToGdpRatio: budget.debtToGdpRatio,
          gdpSmoothed: budget.gdpSmoothed,
          creditRating: budget.creditRating,
          issuedFace: flows.issuedFace,
          retiredFace: flows.retiredFace,
          defaultedFace: flows.defaultedFace,
          scheduledCoupon: flows.scheduledCoupon,
        },
        conflictIds: warsByCountry.get(country) ?? [],
      })
    );
  }
  return rows;
}

/**
 * Record the country-turn rows for `turn`. Idempotent: a replayed turn replaces
 * its own rows (same coordinate) rather than adding a second observation.
 * Returns the number of rows written.
 */
export async function appendCountryTurnTelemetry(
  db: Db,
  ctx: LongHorizonContext,
  turn: number,
  observedAt: Date = new Date()
): Promise<number> {
  const rows = await buildCountryTurnRows(db, ctx, turn, observedAt);
  if (rows.length === 0) return 0;
  await getCountryTurnTelemetryCollection(db).bulkWrite(
    rows.map((row) => ({
      replaceOne: {
        filter: { worldId: row.worldId, country: row.country, turn: row.turn },
        replacement: row,
        upsert: true,
      },
    })),
    { ordered: false }
  );
  return rows.length;
}
