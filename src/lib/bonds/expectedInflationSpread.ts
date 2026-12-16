import type { Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import { getNationalBudgetId } from "@/lib/bonds/sovereign";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { gameConfigCollection } from "@/lib/db/repositories/gameConfig";

/**
 * Loads a country's expected annual CPI (%) for corporate bond deflation spread
 * pricing. Returns undefined when consumer inflation expectations are disabled,
 * preserving zero deflation credit spread while the feature flag is off.
 */
export async function loadCountryExpectedInflationForBonds(
  db: Db,
  countryId: CountryId
): Promise<number | undefined> {
  const gcCol = gameConfigCollection(db);
  if (typeof gcCol.findOne !== "function") return undefined;
  const gc = await gcCol.findOne(
    { _id: "default" },
    { projection: { consumerInflationExpectationsEnabled: 1 } }
  );
  if (gc?.consumerInflationExpectationsEnabled !== true) return undefined;

  const budgetCol = federalBudgetCollection(db);
  if (typeof budgetCol.findOne !== "function") return undefined;
  const budget = await budgetCol.findOne(
    { _id: getNationalBudgetId(countryId) } as { _id: "federal" },
    {
      projection: {
        "economicFactors.expectedInflation": 1,
        "economicFactors.inflationRate": 1,
      },
    }
  );
  const exp = budget?.economicFactors?.expectedInflation;
  if (typeof exp === "number" && Number.isFinite(exp)) return exp;
  const infl = budget?.economicFactors?.inflationRate;
  return typeof infl === "number" && Number.isFinite(infl) ? infl : undefined;
}

/**
 * Batched lookup of expected annual CPI (%) by country for turn-path bond pricing.
 * Callers should invoke this only when consumerInflationExpectationsEnabled is true.
 */
export async function loadExpectedInflationByCountryForBonds(
  db: Db
): Promise<Map<CountryId, number>> {
  const out = new Map<CountryId, number>();
  const budgetCol = federalBudgetCollection(db);
  if (typeof budgetCol.find !== "function") return out;
  const docs = await budgetCol
    .find(
      {},
      {
        projection: {
          countryId: 1,
          "economicFactors.expectedInflation": 1,
          "economicFactors.inflationRate": 1,
        },
      }
    )
    .toArray();
  for (const doc of docs) {
    const cid = (doc.countryId ?? (String(doc._id) === "federal" ? "US" : String(doc._id))) as
      CountryId | undefined;
    if (!cid) continue;
    const exp = doc.economicFactors?.expectedInflation;
    const infl = doc.economicFactors?.inflationRate;
    const rate =
      typeof exp === "number" && Number.isFinite(exp)
        ? exp
        : typeof infl === "number" && Number.isFinite(infl)
          ? infl
          : undefined;
    if (rate !== undefined) out.set(cid, rate);
  }
  return out;
}
