import type { AnyBulkWriteOperation } from "mongodb";
import type { LegislationType } from "@/lib/db/types/legislation";
import type { StatePolicy } from "@/lib/db/types/statePolicy";
import {
  INCOME_TAX_POLICY_JURISDICTIONS,
  incomeTaxPolicyOptionId,
  incomeTaxEffectOptionIndex,
  readTaxPolicyRate,
} from "@/lib/budget/rules/incomeTaxPolicy";
import type { Migration } from "../types";
import { federalBudgetCollection } from "@/lib/db/repositories/federalBudget";
import { legislationTypesCollection } from "@/lib/db/repositories/legislationTypes";
import { statePoliciesCollection } from "@/lib/db/repositories/statePolicies";

/** Align original seed policies with existing receipts, without changing rates or enacted laws. */
export const migration: Migration = {
  id: "2026-10-15-income-tax-policy-parity",
  description: "Align Brazil and Nigeria seeded income-tax records with their budget rates.",
  idempotent: true,
  execute: async (db, ctx) => {
    const ids = INCOME_TAX_POLICY_JURISDICTIONS.map((entry) => entry.legislationTypeId);
    const seedOnly = {
      scope: "national" as const,
      legislationTypeId: { $in: ids },
      enactedBy: { $exists: false },
      enactedByBillId: { $exists: false },
      enactedAt: { $exists: false },
      enactedTurn: { $exists: false },
    };
    const [policies, budgets, types] = await Promise.all([
      statePoliciesCollection(db).find(seedOnly).toArray(),
      federalBudgetCollection(db)
        .find(
          { countryId: { $in: ["BR", "NG"] } },
          { projection: { countryId: 1, "taxRates.incomeTax": 1, "taxRatePhaseIn.incomeTax": 1 } }
        )
        .toArray(),
      legislationTypesCollection(db)
        .find(
          { _id: { $in: ids } },
          { projection: { "policyOptions.id": 1, "policyOptions.rate": 1 } }
        )
        .toArray(),
    ]);
    const ops: AnyBulkWriteOperation<StatePolicy>[] = [];
    for (const policy of policies) {
      const jurisdiction = INCOME_TAX_POLICY_JURISDICTIONS.find(
        (entry) =>
          entry.stateId === policy.stateId && entry.legislationTypeId === policy.legislationTypeId
      );
      if (!jurisdiction) continue;
      const budget = budgets.find(
        (entry) =>
          entry.countryId === jurisdiction.countryId && entry._id === jurisdiction.countryId
      );
      const type = types.find((entry) => entry._id === jurisdiction.legislationTypeId);
      if (!budget || !type) continue;
      if (
        readTaxPolicyRate(policy.policyOptionId) === undefined &&
        !type.policyOptions?.some((option) => option.id === policy.policyOptionId)
      )
        continue;
      const policyOptionId = incomeTaxPolicyOptionId({
        currentOptionId: policy.policyOptionId,
        options: type.policyOptions ?? [],
        effectiveRate: budget.taxRates?.incomeTax,
        pendingRate: budget.taxRatePhaseIn?.incomeTax,
      });
      if (!policyOptionId || policyOptionId === policy.policyOptionId) continue;
      const policyOptionIndex = incomeTaxEffectOptionIndex({
        ...policy,
        options: type.policyOptions ?? [],
      });
      // An ambiguous/corrupt effect source cannot safely be rewritten as an exact rate.
      if (policyOptionIndex === undefined) continue;
      ops.push({
        updateOne: {
          filter: {
            ...seedOnly,
            _id: policy._id,
            stateId: policy.stateId,
            legislationTypeId: policy.legislationTypeId,
            policyOptionId: policy.policyOptionId,
            policyOptionIndex:
              "policyOptionIndex" in policy ? policy.policyOptionIndex : { $exists: false },
          },
          update: { $set: { policyOptionId, policyOptionIndex } },
        },
      });
    }
    if (ctx.dryRun)
      return {
        documentsScanned: policies.length,
        documentsUpdated: 0,
        notes: [
          `Would align ${ops.length} seed policies; budget rates and ideological effects are preserved.`,
        ],
      };
    const result = ops.length ? await statePoliciesCollection(db).bulkWrite(ops) : undefined;
    return { documentsScanned: policies.length, documentsUpdated: result?.modifiedCount ?? 0 };
  },
};
