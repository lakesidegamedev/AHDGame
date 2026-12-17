/**
 * Shell loader for the inflation gap (inflation minus target, in pp) that
 * widens the hike cap. It reads the same stored national inflation and era
 * target the committee's macro context uses, so the API check, the committee
 * panel and the rate card all agree with the autonomous chair.
 */
import type { Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import { getNationalBudgetId } from "@/lib/bonds/sovereign";
import { getInflationTarget, getNeutralPrimeRate } from "@/lib/budget/inflation";
import { getBankId } from "@/lib/centralBank/helpers";
import { resolveEffectiveInflationTarget } from "@/lib/centralBank/rules/policyTarget";
import { resolveEffectiveInflationSignal } from "@/lib/nppAutonomy/rules/chairToolkit";
import { centralBanksCollection } from "@/lib/db/repositories/centralBanks";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";

export interface InflationVsTarget {
  /** Actual stored national CPI (%). */
  inflation: number;
  /** Stored consumer expected inflation (%) when Consumer Expectations is enabled, else null. */
  expectedInflation: number | null;
  target: number;
  /** Country/era neutral prime rate (%) for measuring restrictive rate excess. */
  neutralRate: number;
  /** Effective inflation signal minus target, in pp (incorporates expectedInflation when enabled). */
  gap: number;
}

export async function loadInflationVsTarget(
  db: Db,
  anchorCountryId: CountryId,
  currentYear: number | null | undefined
): Promise<InflationVsTarget | null> {
  const [budget, cb, gc] = await Promise.all([
    federalBudgetCollection(db).findOne(
      { _id: getNationalBudgetId(anchorCountryId) } as { _id: "federal" },
      {
        projection: {
          "economicFactors.inflationRate": 1,
          "economicFactors.expectedInflation": 1,
        },
      }
    ),
    centralBanksCollection(db).findOne(
      { _id: getBankId(anchorCountryId) },
      { projection: { targetInflationOverride: 1 } }
    ),
    gameConfigCollection(db).findOne(
      { _id: "default" },
      { projection: { consumerInflationExpectationsEnabled: 1 } }
    ),
  ]);
  const inflation = budget?.economicFactors?.inflationRate;
  if (typeof inflation !== "number" || !Number.isFinite(inflation)) return null;
  const target = resolveEffectiveInflationTarget(
    getInflationTarget(anchorCountryId, currentYear),
    cb?.targetInflationOverride
  );
  const neutralRate = getNeutralPrimeRate(anchorCountryId, currentYear);
  const expected = budget?.economicFactors?.expectedInflation;
  const expectedInflation =
    gc?.consumerInflationExpectationsEnabled === true &&
    typeof expected === "number" &&
    Number.isFinite(expected)
      ? expected
      : null;
  const effectiveInflation = resolveEffectiveInflationSignal(
    inflation,
    target,
    expectedInflation ?? undefined
  );
  return { inflation, expectedInflation, target, neutralRate, gap: effectiveInflation - target };
}
