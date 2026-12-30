import type { Db } from "mongodb";
import { inferCountryIdFromStateId } from "@/lib/congress/resolveBillCountryId";
import { billsCollection } from "@/lib/db/repositories/bills";
import { stateBillsCollection } from "@/lib/db/repositories/stateBills";
import { onBillEnacted } from "@/lib/billEnactment";
import { applyLegislationEffect } from "@/lib/legislationEffects";
import type { Bill } from "@/lib/db/types/legislation";
import { enactNationalAnnualBudget } from "@/lib/budget/annualBudgetRecords";
import { stampCorporateOperatingLimitStart } from "@/lib/corporations/foreignOperations/operatingLimits";
import { logger } from "@/lib/observability/logger";

type EffectBill = Parameters<typeof applyLegislationEffect>[1];
type EnactmentBill = Parameters<typeof onBillEnacted>[1];

/**
 * Run the two shared enactment effect layers and reuse their legislation-type
 * catalog read. Both layers must succeed before the surrounding enactment transaction commits.
 */
export async function applyEnactedBillEffects(
  db: Db,
  bill: EffectBill & EnactmentBill & Pick<Bill, "budgetFiscalYear">,
  currentTurn: number,
  labels: { effect: string; enactment: string }
): Promise<void> {
  try {
    if (bill.category === "appropriations" && bill.supplyPlan) {
      const { enactSupplyBill } = await import("@/lib/appropriations/service");
      const national = inferCountryIdFromStateId(bill.stateId ?? "federal");
      const countryId = bill.countryId ?? national;
      if (!countryId || (national && countryId !== national))
        throw new Error("Invalid appropriations jurisdiction");
      const scope = national ? { countryId } : { countryId, stateId: bill.stateId };
      const result = await enactSupplyBill(
        db,
        scope,
        currentTurn,
        bill._id.toString(),
        bill.supplyPlan
      );
      const supplyOutcome = result === "ineligible" ? "ineligible" : "enacted";
      if (national) {
        await billsCollection(db).updateOne({ _id: bill._id }, { $set: { supplyOutcome } });
        if (result === "enacted" && bill.supplyPlan.kind === "omnibus") {
          const { enactOmnibusReconciliationPackage } =
            await import("@/lib/appropriations/enactOmnibusPackage");
          await enactOmnibusReconciliationPackage(
            db,
            countryId,
            bill,
            bill.supplyPlan,
            currentTurn
          );
        }
      } else {
        await stateBillsCollection(db).updateOne({ _id: bill._id }, { $set: { supplyOutcome } });
      }
    }
    if (bill.budgetFiscalYear != null) await enactNationalAnnualBudget(db, bill, currentTurn);
    if (bill.provisions?.some((provision) => provision.type === "corporate_operating_limit")) {
      await stampCorporateOperatingLimitStart(db, bill._id, currentTurn);
    }
    const legislationTypes = await applyLegislationEffect(db, bill, currentTurn);
    if (legislationTypes) await onBillEnacted(db, bill, currentTurn, legislationTypes);
    else await onBillEnacted(db, bill, currentTurn);
  } catch (error) {
    logger.error("applyEnactedBillEffects", labels.enactment, error);
    throw error;
  }
}
