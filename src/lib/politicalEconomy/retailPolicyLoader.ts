import type { Db } from "mongodb";
import type { CommodityType } from "@/lib/constants/commodities";
import type { CountryId } from "@/lib/constants/countries";
import type { RetailPolicyInputs } from "@/lib/stores/rules/stock/turn";
import type { StoreGood } from "@/lib/stores/rules/stock/types";
import { stepLogisticsMarket } from "@/lib/stores/rules/stock/logistics";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { stateBudgetsCollection } from "@/lib/db/repositories/stateBudgets";
import { politicalMetricsCollection } from "@/lib/db/repositories/politicalMetrics";
import { getEnactedLevelsByCountry } from "@/lib/politicalLegislation/enactedLevels";
import {
  computeInfrastructureLogisticsMultiplier,
  resolveCompetitionScopePolicy,
} from "./rules/retailPolicyBridge";

export interface LoadedRetailPolicyBundle {
  policyByCountry: Record<string, RetailPolicyInputs>;
  logisticsAvailabilityByCountry: Record<string, Readonly<Partial<Record<CommodityType, number>>>>;
}

/**
 * Loads batched tax, safety, infrastructure, and competition-law inputs for Retail V2.
 * Uses four flat projected queries total regardless of country or store count.
 */
export async function loadRetailPolicyByCountry(
  db: Db,
  countryIds: readonly string[],
  retailFreightByCountry?: Readonly<Record<string, number>>
): Promise<LoadedRetailPolicyBundle> {
  if (countryIds.length === 0) {
    return { policyByCountry: {}, logisticsAvailabilityByCountry: {} };
  }
  const uniqueCountries = [...new Set(countryIds)] as CountryId[];
  const [federalBudgets, stateBudgets, politicalDocs, enactedLevelsByCountry] = await Promise.all([
    federalBudgetCollection(db)
      .find(
        {
          $or: [
            { countryId: { $in: uniqueCountries } },
            ...(uniqueCountries.includes("US") ? [{ _id: "federal" }] : []),
          ],
        },
        {
          projection: {
            _id: 1,
            countryId: 1,
            "taxRates.salesTax": 1,
            "taxRates.exciseDuty": 1,
          },
        }
      )
      .toArray()
      .catch(() => []),
    stateBudgetsCollection(db)
      .find(
        uniqueCountries.includes("US")
          ? {
              $or: [{ countryId: { $in: uniqueCountries } }, { countryId: { $exists: false } }],
            }
          : { countryId: { $in: uniqueCountries } },
        { projection: { _id: 1, countryId: 1, "taxRates.salesTax": 1 } }
      )
      .toArray()
      .catch(() => []),
    politicalMetricsCollection(db)
      .find(
        { countryId: { $in: uniqueCountries } },
        {
          projection: {
            _id: 1,
            countryId: 1,
            values: 1,
          },
        }
      )
      .toArray()
      .catch(() => []),
    getEnactedLevelsByCountry(db, uniqueCountries).catch(
      () => new Map<string, Map<string, number>>()
    ),
  ]);

  const fedSalesByCountry = new Map<string, number>();
  const fedExciseByCountry = new Map<string, number>();
  for (const fb of federalBudgets) {
    const cid = String(fb.countryId || (String(fb._id) === "federal" ? "US" : fb._id));
    if (typeof fb.taxRates?.salesTax === "number" && Number.isFinite(fb.taxRates.salesTax)) {
      fedSalesByCountry.set(cid, Math.max(0, fb.taxRates.salesTax) / 100);
    }
    if (typeof fb.taxRates?.exciseDuty === "number" && Number.isFinite(fb.taxRates.exciseDuty)) {
      fedExciseByCountry.set(cid, Math.max(0, fb.taxRates.exciseDuty) / 100);
    }
  }

  const stateSalesByCountry = new Map<string, Record<string, number>>();
  for (const sb of stateBudgets) {
    const cid = String(sb.countryId ?? "US");
    const rate =
      typeof sb.taxRates?.salesTax === "number" && Number.isFinite(sb.taxRates.salesTax)
        ? Math.max(0, sb.taxRates.salesTax) / 100
        : 0;
    const map = stateSalesByCountry.get(cid) ?? {};
    map[String(sb._id)] = rate;
    stateSalesByCountry.set(cid, map);
  }

  const safetyByCountry = new Map<string, Record<string, number>>();
  const infraAccByCountry = new Map<string, { sum: number; n: number }>();
  const compAccByCountry = new Map<string, { sum: number; n: number }>();
  for (const doc of politicalDocs) {
    const cid = String(doc.countryId);
    const values = doc.values as Record<string, number> | undefined;
    const safety = values?.["order.safety"];
    if (typeof safety === "number" && Number.isFinite(safety)) {
      const map = safetyByCountry.get(cid) ?? {};
      map[String(doc._id)] = safety;
      safetyByCountry.set(cid, map);
    }
    const infra = values?.["infrastructure.condition"];
    if (typeof infra === "number" && Number.isFinite(infra)) {
      const acc = infraAccByCountry.get(cid) ?? { sum: 0, n: 0 };
      acc.sum += infra;
      acc.n += 1;
      infraAccByCountry.set(cid, acc);
    }
    const comp = values?.["economy.competition"];
    if (typeof comp === "number" && Number.isFinite(comp)) {
      const acc = compAccByCountry.get(cid) ?? { sum: 0, n: 0 };
      acc.sum += comp;
      acc.n += 1;
      compAccByCountry.set(cid, acc);
    }
  }

  const policyByCountry: Record<string, RetailPolicyInputs> = {};
  const logisticsAvailabilityByCountry: Record<
    string,
    Readonly<Partial<Record<CommodityType, number>>>
  > = {};

  for (const cid of uniqueCountries) {
    const fedSales = fedSalesByCountry.get(cid) ?? 0;
    const fedExcise = fedExciseByCountry.get(cid) ?? 0;
    const stateSales = stateSalesByCountry.get(cid) ?? {};
    const safetyMap = safetyByCountry.get(cid) ?? {};

    // Combine federal + state sales/VAT per known state id.
    const allStates = new Set([...Object.keys(stateSales), ...Object.keys(safetyMap)]);
    const salesTaxRateByState: Record<string, number> = {};
    for (const sid of allStates) {
      salesTaxRateByState[sid] = Math.min(0.45, fedSales + (stateSales[sid] ?? 0));
    }

    const exciseRateByGood: Partial<Record<StoreGood, number>> =
      fedExcise > 0
        ? {
            consumer_goods: Math.min(0.25, fedExcise * 0.5),
            electronics: Math.min(0.25, fedExcise * 0.25),
          }
        : {};

    const levels = enactedLevelsByCountry.get(cid);
    const compLawKey = `${cid.toLowerCase()}.economy.competition.primary`;
    const antitrustLevel = levels?.get(compLawKey) ?? 2;
    const compAcc = compAccByCountry.get(cid);
    const avgCompScore = compAcc && compAcc.n > 0 ? compAcc.sum / compAcc.n : 50;
    const scopePolicy = resolveCompetitionScopePolicy(antitrustLevel, avgCompScore);

    policyByCountry[cid] = {
      defaultSalesTaxRate: Math.min(0.45, fedSales),
      salesTaxRateByState,
      exciseRateByGood,
      safetyScoreByState: safetyMap,
      scopePolicy,
    };

    const infraAcc = infraAccByCountry.get(cid);
    const avgInfra = infraAcc && infraAcc.n > 0 ? infraAcc.sum / infraAcc.n : 50;
    const infraMult = computeInfrastructureLogisticsMultiplier(avgInfra);
    const freightDemand = retailFreightByCountry?.[cid] ?? 0;
    const logistics = stepLogisticsMarket({
      state: { capacityUnits: Math.max(100, freightDemand * 1.1), price: 1 },
      retailFreightUnits: freightDemand,
      config: {
        nonRetailDemandUnits: Math.max(10, freightDemand * 0.1),
        infrastructureMultiplier: infraMult,
      },
    });
    logisticsAvailabilityByCountry[cid] = {
      freight: Math.max(0.5, Math.min(1, logistics.availability)),
    };
  }

  return { policyByCountry, logisticsAvailabilityByCountry };
}
