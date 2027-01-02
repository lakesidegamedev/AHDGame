import { ObjectId, type AnyBulkWriteOperation, type Db, type Document } from "mongodb";
import { getNationalBudgetId } from "@/lib/bonds/sovereign";
import { calculateFederalRevenue, normalizeFederalTaxRates } from "@/lib/budget/revenue";
import { aggregateIncomeTaxRate } from "@/lib/budget/rules/incomeTaxTiers";
import { isUniversalTaxKey } from "@/lib/budget/rules/universalTaxes";
import { resolveUniversalTaxesEnabled } from "@/lib/budget/taxSuiteFlag";
import { syncFederalBudgetSpending } from "@/lib/budget/spending";
import type { CountryId } from "@/lib/constants/countries";
import { getNationalDocId } from "@/lib/constants/nationalScope";
import { officialsCountryScope } from "@/lib/db/electedOfficialScope";
import { enactedLawsCollection } from "@/lib/db/repositories/enactedLaws";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { gameStateCollection } from "@/lib/db/repositories/gameState";
import { legislationTypesCollection } from "@/lib/db/repositories/legislationTypes";
import { statePoliciesCollection } from "@/lib/db/repositories/statePolicies";
import type { Bill, EnactedLaw, FederalTaxRates, StatePolicy } from "@/lib/db/types";
import { withAuthoredOptionJurisdiction } from "@/lib/governmentFinance/lawAdministrationCatalog";
import { resolvePolicyOptionJurisdiction } from "@/lib/legislature/jurisdiction";
import { getLaw } from "@/lib/politicalLegislation/catalog";
import { computeLawCost } from "@/lib/politicalLegislation/costEngine";
import { countryFiscalBase } from "@/lib/politicalLegislation/fiscalBase";
import type { LawCountryId } from "@/lib/politicalLegislation/types";
import { loadAnnualSubsidyCostMaps } from "@/lib/subsidies/subsidyBudgetCosts";
import { applyOmnibusSubsidyChangesBatch } from "@/lib/subsidies/subsidyEffects";
import type { SupplyPlan } from "./rules";

/**
 * Apply reconciliation provisions bundled inside an enacted federal omnibus bill:
 * tax rate updates, cancelled (repealed) programs, newly started programs, and
 * economy-wide / sector subsidy updates. All database mutations are batched.
 */
export async function enactOmnibusReconciliationPackage(
  db: Db,
  countryId: CountryId,
  bill: Pick<Bill, "_id" | "title" | "countryId" | "jurisdictionMode">,
  plan: SupplyPlan,
  currentTurn: number
): Promise<void> {
  const hasTaxes = Boolean(plan.taxChanges?.length);
  const hasCancels = Boolean(plan.cancelledPrograms?.length);
  const hasStarts = Boolean(plan.startedPrograms?.length);
  const hasSubsidies = Boolean(plan.subsidyChanges?.length);
  if (!hasTaxes && !hasCancels && !hasStarts && !hasSubsidies) return;

  const now = new Date();
  const budgetId = getNationalBudgetId(countryId);
  const nationalStateId = getNationalDocId(countryId) ?? `${countryId.toLowerCase()}_national`;
  const countryFilter = officialsCountryScope(countryId);

  // 1. Completely cancel (repeal) specified programs to Level 0.
  if (hasCancels) {
    const cancelIds = [...new Set(plan.cancelledPrograms!)];
    await Promise.all([
      enactedLawsCollection<Document>(db).updateMany(
        {
          $and: [
            countryFilter,
            {
              scope: "national",
              legislationTypeId: { $in: cancelIds },
              repealedAt: { $exists: false },
            },
            { $or: [{ stateId: { $exists: false } }, { stateId: null }] },
          ],
        },
        { $set: { repealedAt: now } }
      ),
      statePoliciesCollection(db).bulkWrite(
        cancelIds.map((legislationTypeId) => ({
          updateOne: {
            filter: { stateId: nationalStateId, legislationTypeId },
            update: {
              $set: {
                countryId,
                scope: "national" as const,
                policyOptionIndex: 0,
                policyOptionId: "l0",
                effectDirection: 0,
                enactedTurn: currentTurn,
                enactedAt: now,
                sourceBillId: bill._id,
              },
            },
            upsert: true,
          },
        }))
      ),
    ]);
  }

  // 2. Start newly enacted federal programs at their chosen level (L1-L4).
  if (hasStarts) {
    const startIds = [...new Set(plan.startedPrograms!.map((p) => p.programId))];
    const [game, legTypes, fiscalBase] = await Promise.all([
      gameStateCollection(db).findOne({ _id: "current" }, { projection: { currentYear: 1 } }),
      legislationTypesCollection(db)
        .find(
          { _id: { $in: startIds } },
          {
            projection: {
              _id: 1,
              name: 1,
              budgetCategory: 1,
              policyDomain: 1,
              budgetCost: 1,
              isGrant: 1,
              countryScope: 1,
              policyOptions: 1,
            },
          }
        )
        .toArray(),
      countryFiscalBase(db, countryId as LawCountryId).catch(() => null),
    ]);
    const fiscalYear = game?.currentYear ?? now.getFullYear();
    const legById = new Map(legTypes.map((lt) => [lt._id, lt]));

    const policyOps: AnyBulkWriteOperation<StatePolicy>[] = [];
    const enactedDocs: EnactedLaw[] = [];
    const enactedIds: string[] = [];

    for (const start of plan.startedPrograms!) {
      const law = getLaw(start.programId);
      const lt = legById.get(start.programId);
      if (!law || law.kind === "tax" || !law.levels) continue;
      const lvlDef = law.levels[start.level];
      if (!lvlDef) continue;
      const option = lt?.policyOptions?.[start.level];
      const annualRev =
        fiscalBase && option?.costModelV2?.gdpRevenueFraction
          ? computeLawCost(
              { name: "", description: "", ...option.costModelV2 },
              fiscalBase,
              countryId as LawCountryId,
              null
            ).revenue
          : undefined;
      policyOps.push({
        updateOne: {
          filter: { stateId: nationalStateId, legislationTypeId: start.programId },
          update: {
            $set: {
              countryId,
              scope: "national" as const,
              policyOptionIndex: start.level,
              policyOptionId: option?.id ?? `l${start.level}`,
              effectDirection: option?.effectDirection ?? 0,
              enactedTurn: currentTurn,
              enactedAt: now,
              sourceBillId: bill._id,
            },
          },
          upsert: true,
        },
      });
      if (lt) {
        enactedIds.push(lt._id);
        const policyOptionIndex = option
          ? lt.policyOptions?.findIndex((o) => o.id === option.id)
          : undefined;
        enactedDocs.push({
          _id: new ObjectId(),
          billId: bill._id,
          legislationTypeId: lt._id,
          title: law.title,
          scope: "national",
          countryId,
          budgetCost: lt.budgetCost || 0,
          ...(option?.gdpPerCapitaMultiplier !== undefined && {
            gdpPerCapitaMultiplier: option.gdpPerCapitaMultiplier,
          }),
          ...(option?.annualCostPerCapita !== undefined && {
            annualCostPerCapita: option.annualCostPerCapita,
          }),
          ...(option?.gdpCostFraction !== undefined && {
            gdpCostFraction: option.gdpCostFraction,
          }),
          ...(option?.incomeCostFraction !== undefined && {
            incomeCostFraction: option.incomeCostFraction,
          }),
          ...(option?.rate !== undefined && { rate: option.rate }),
          ...(option?.costModelV2 !== undefined && { costModelV2: option.costModelV2 }),
          ...(annualRev !== undefined && annualRev > 0 && { annualRevenueV2: annualRev }),
          ...(policyOptionIndex !== undefined && policyOptionIndex >= 0
            ? { policyOptionIndex }
            : {}),
          jurisdictionMode: resolvePolicyOptionJurisdiction(
            lt,
            option ? withAuthoredOptionJurisdiction(lt._id, option) : undefined,
            bill.jurisdictionMode
          ),
          budgetCategory: lt.budgetCategory || lt.policyDomain,
          ...(lt.isGrant ? { isGrant: true } : {}),
          enactedAt: now,
          enactedYear: fiscalYear,
        });
      }
    }
    if (enactedIds.length > 0) {
      await enactedLawsCollection<Document>(db).updateMany(
        {
          $and: [
            countryFilter,
            {
              scope: "national",
              legislationTypeId: { $in: enactedIds },
              repealedAt: { $exists: false },
            },
            { $or: [{ stateId: { $exists: false } }, { stateId: null }] },
          ],
        },
        { $set: { repealedAt: now } }
      );
      await enactedLawsCollection(db).insertMany(enactedDocs);
    }
    if (policyOps.length > 0) {
      await statePoliciesCollection(db).bulkWrite(policyOps);
    }
  }

  // 3. Apply economy-wide or sector subsidy adjustments in one batch.
  if (hasSubsidies) {
    await applyOmnibusSubsidyChangesBatch(
      db,
      countryId,
      plan.subsidyChanges!,
      bill._id as ObjectId
    );
  }

  // 4. Sync spending if programs or subsidies changed.
  if (hasCancels || hasStarts) {
    await syncFederalBudgetSpending(db, countryId);
  }
  if (hasSubsidies) {
    const costMaps = await loadAnnualSubsidyCostMaps(db);
    const newSubsidyCost = costMaps.nationalCostByBudgetId.get(budgetId) ?? 0;
    const budget = await federalBudgetCollection(db).findOne(
      { _id: budgetId },
      { projection: { spending: 1, revenue: 1 } }
    );
    if (budget?.spending) {
      const prevSub = budget.spending.byCategory?.sectorSubsidies ?? 0;
      const nextTotal = Math.max(0, (budget.spending.total ?? 0) - prevSub + newSubsidyCost);
      await federalBudgetCollection(db).updateOne(
        { _id: budgetId },
        {
          $set: {
            "spending.byCategory.sectorSubsidies": newSubsidyCost,
            "spending.total": nextTotal,
            surplus: (budget.revenue?.total ?? 0) - nextTotal,
            updatedAt: now,
          },
        }
      );
    }
  }

  // 5. Apply federal tax rate updates and recalculate revenue + surplus immediately.
  if (hasTaxes) {
    const universalActive = await resolveUniversalTaxesEnabled(db);
    const budget = await federalBudgetCollection(db).findOne(
      { _id: budgetId },
      { projection: { taxRates: 1, incomeTaxShares: 1, "spending.total": 1 } }
    );
    if (budget) {
      const normalized = normalizeFederalTaxRates(budget.taxRates);
      if (normalized) {
        const nextRates: FederalTaxRates = { ...normalized };
        let touchedTieredCg = false;
        for (const change of plan.taxChanges!) {
          if (
            !universalActive &&
            isUniversalTaxKey(change.taxType) &&
            change.taxType !== "exciseDuty" &&
            change.taxType !== "stampDuty"
          ) {
            continue;
          }
          const clamped = Math.max(0, Math.min(100, change.rate));
          nextRates[change.taxType] = clamped;
          if (
            change.taxType === "capitalGainsTaxLow" ||
            change.taxType === "capitalGainsTaxMiddle" ||
            change.taxType === "capitalGainsTaxHigh"
          ) {
            touchedTieredCg = true;
          }
        }
        // If a country with a legacy flat capitalGainsTax (IE) updates tiered CG rates via
        // an omnibus bill, transition cleanly to the tiered capital gains schedule.
        if (touchedTieredCg && nextRates.capitalGainsTax !== undefined) {
          delete nextRates.capitalGainsTax;
        }
        nextRates.incomeTax = aggregateIncomeTaxRate(nextRates, budget.incomeTaxShares);
        const newRevenue = await calculateFederalRevenue(db, nextRates, budgetId);
        const newSurplus = newRevenue.total - (budget.spending?.total ?? 0);
        await federalBudgetCollection(db).updateOne(
          { _id: budgetId },
          {
            $set: {
              taxRates: nextRates,
              revenue: newRevenue,
              surplus: newSurplus,
              updatedAt: now,
            },
          }
        );
      }
    }
  }
}
