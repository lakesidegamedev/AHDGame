/** Income-tax seed policies use the live budget target, including tier-specific laws. */
import type { Db } from "mongodb";
import type { FederalBudget, StateBudget } from "@/lib/db/types/budget";
import type { LegislationType } from "@/lib/db/types/legislation";
import { incomeTierForTaxKey, incomeTaxRate } from "./rules/incomeTaxTiers";
import { capitalGainsTierForTaxKey, capitalGainsTaxRate } from "./rules/capitalGainsTax";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { stateBudgetsCollection } from "@/lib/db/repositories/stateBudgets";
import { legislationTypesCollection } from "@/lib/db/repositories/legislationTypes";

export async function alignSeedIncomeTaxTierRecords<
  T extends { scope: string; stateId?: string; legislationTypeId: string; policyOptionId?: string },
>(db: Db, records: T[]): Promise<T[]> {
  const [national, regional, types] = await Promise.all([
    federalBudgetCollection(db)
      .find({}, { projection: { countryId: 1, taxRates: 1, taxRatePhaseIn: 1 } })
      .toArray(),
    stateBudgetsCollection(db)
      .find({}, { projection: { countryId: 1, taxRates: 1 } })
      .toArray(),
    legislationTypesCollection(db)
      .find(
        {
          _id: {
            $in: records
              .filter(
                (record) =>
                  record.legislationTypeId.includes("__income_") ||
                  record.legislationTypeId.includes("__capital_")
              )
              .map((record) => record.legislationTypeId),
          },
        },
        { projection: { countryScope: 1, taxRateChange: 1, taxSlider: 1 } }
      )
      .toArray(),
  ]);
  const byType = new Map(types.map((type) => [type._id, type]));
  return records.map((record) => {
    const type = byType.get(record.legislationTypeId);
    const change = type?.taxSlider ?? type?.taxRateChange;
    const capitalTier = change && capitalGainsTierForTaxKey(change.taxType);
    const tier = change && (incomeTierForTaxKey(change.taxType) ?? capitalTier);
    if (!type || !change || !tier) return record;
    const budget =
      change.scope === "federal"
        ? national.find((budget) => budget.countryId.toLowerCase() === (type.countryScope ?? "us"))
        : regional.find((budget) => budget._id === record.stateId);
    if (!budget?.taxRates) return record;
    const pending =
      change.scope === "federal"
        ? (budget as FederalBudget).taxRatePhaseIn?.[
            change.taxType as keyof FederalBudget["taxRates"]
          ]
        : undefined;
    return {
      ...record,
      policyOptionId:
        "rate:" +
        (pending ?? (capitalTier ? capitalGainsTaxRate : incomeTaxRate)(budget.taxRates, tier)),
    };
  });
}
