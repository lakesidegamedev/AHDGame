import {
  DEFAULT_INCOME_POPULATION,
  incomeBaseShares,
  incomeTaxRate,
  incomeTierForTaxKey,
} from "@/lib/budget/rules/incomeTaxTiers";
import type { Db } from "mongodb";
import type { LegislationType } from "@/lib/db/types/legislation";
import type { StateBudget } from "@/lib/db/types/budget";
import { COUNTRY_CURRENCY_MAP } from "@/lib/constants/currencies";
import { getNationalBudgetId } from "@/lib/bonds/sovereign";
import { countryFiscalBase, regionFiscalBase } from "@/lib/politicalLegislation/fiscalBase";
import { STATE_TAX_BASE_KEY, TAX_BASE_KEY } from "@/lib/politicalLegislation/estimates";
import { computeLawCost, type FiscalBase } from "@/lib/politicalLegislation/costEngine";
import { COST_INCOME_ANCHORS } from "@/lib/politicalLegislation/costAnchors";
import { isNewGenerationType } from "@/lib/politicalLegislation/project";
import type { LawCountryId } from "@/lib/politicalLegislation/types";
import type { FiscalScope, ProvisionFiscal } from "./types";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { stateBudgetsCollection } from "@/lib/db/repositories/stateBudgets";

/**
 * A provision's fiscal profile, priced at the bill's own scope.
 *
 * `bandIndex` is deliberately null, matching what enactment charges
 * (`billEnactment.ts`). The propose modal prices with the real income band and
 * so disagrees with both; reconciling that is balance-adjacent and out of
 * scope. Do not "fix" it in passing.
 */
export async function resolveProvisionFiscal(
  db: Db,
  scope: FiscalScope,
  lt: LegislationType | null | undefined,
  prov: { proposedRate?: number },
  proposedOptionIndex: number | undefined,
  currentIndex: number | undefined
): Promise<{ fiscal?: ProvisionFiscal }> {
  if (!lt || !isNewGenerationType(lt)) return {};
  if (!(scope.countryId in COST_INCOME_ANCHORS)) return {};
  const countryId = scope.countryId as LawCountryId;
  const currencyCode = COUNTRY_CURRENCY_MAP[countryId];

  if (lt.taxSlider) {
    const proposedRate = prov.proposedRate;
    if (proposedRate === undefined) return {};

    const { taxType, baselineRate } = lt.taxSlider;
    const stateProjection = { taxRates: 1, taxBases: 1, incomeTaxShares: 1 };
    const federalProjection = { ...stateProjection, taxRatePhaseIn: 1 };
    const useStateBudget = lt.taxSlider.scope === "state" && scope.scope === "region";
    const stateBudget = useStateBudget
      ? await stateBudgetsCollection(db).findOne(
          { _id: scope.regionId, countryId: countryId as StateBudget["countryId"] },
          { projection: stateProjection }
        )
      : null;
    const federalBudget = useStateBudget
      ? null
      : await federalBudgetCollection(db).findOne(
          { _id: getNationalBudgetId(countryId) },
          { projection: federalProjection }
        );
    const budget = stateBudget ?? federalBudget;
    const stateBaseKey = STATE_TAX_BASE_KEY[taxType];
    const federalBaseKey = TAX_BASE_KEY[taxType];
    const taxBase = useStateBudget
      ? (stateBaseKey && stateBudget?.taxBases?.[stateBaseKey]) || 0
      : (federalBaseKey && federalBudget?.taxBases?.[federalBaseKey]) || 0;
    const tier = incomeTierForTaxKey(taxType);
    const rates = budget?.taxRates;
    const pendingPhaseIn = !useStateBudget
      ? (federalBudget?.taxRatePhaseIn as Record<string, number | undefined> | undefined)?.[taxType]
      : undefined;
    const currentRate =
      typeof pendingPhaseIn === "number" && Number.isFinite(pendingPhaseIn)
        ? pendingPhaseIn
        : tier && rates
          ? incomeTaxRate({ ...rates, incomeTax: rates.incomeTax ?? baselineRate }, tier)
          : ((rates as Record<string, number> | undefined)?.[taxType] ?? baselineRate);
    const taxableShare = tier
      ? (budget?.incomeTaxShares ?? incomeBaseShares(DEFAULT_INCOME_POPULATION))[tier]
      : 1;

    return {
      fiscal: {
        currencyCode,
        currentRate,
        proposedRate,
        revenueDelta: ((proposedRate - currentRate) * taxBase * taxableShare) / 100,
      },
    };
  }

  if (proposedOptionIndex === undefined) return {};
  const base: FiscalBase =
    scope.scope === "region"
      ? await regionFiscalBase(db, scope.regionId)
      : await countryFiscalBase(db, countryId);

  const priceLevel = (index: number) => {
    const model = lt.policyOptions?.[index]?.costModelV2 ?? {};
    const { cost, revenue, net } = computeLawCost(
      { name: "", description: "", ...model },
      base,
      countryId,
      null
    );
    return { cost, revenue, net };
  };

  const proposed = priceLevel(proposedOptionIndex);
  const current = currentIndex !== undefined ? priceLevel(currentIndex) : undefined;
  return {
    fiscal: {
      currencyCode,
      proposed,
      ...(current && { current }),
      netDelta: proposed.net - (current?.net ?? 0),
    },
  };
}
