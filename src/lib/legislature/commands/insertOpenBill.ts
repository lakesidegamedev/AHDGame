import { logger } from "@/lib/observability/logger";
import type { Db, ObjectId } from "mongodb";
import { stateBillsCollection } from "@/lib/db/repositories/stateBills";
import { getSubNationalLegislatureKey } from "@/lib/constants/countries";
import { loadRuntimeCountryOffices } from "@/lib/countries/runtimeOffices";
import { getVotingUpperChamberKey } from "@/lib/countries/rules/officeLayout";
import type { Bill } from "@/lib/db/types/legislation";
import type { StateBill } from "@/lib/db/types/stateBill";
import { billsCollection } from "@/lib/db/repositories/bills";
import { createNotifications } from "@/lib/notifications";
import { buildBillVoteOpenNotifications } from "@/lib/turn/billLifecycle/lifecycleHelpers";

/** Bills inserted directly onto the floor skip the lifecycle's proposed-to-active notice. */
export async function insertOpenBill(
  db: Db,
  bill: Omit<Bill, "_id"> & { _id?: ObjectId },
  options: { immediatelyEnacted?: boolean } = {}
) {
  const result = await billsCollection<Omit<Bill, "_id">>(db).insertOne(bill);
  if (!options.immediatelyEnacted && bill.status === "active") {
    try {
      const country = bill.countryId ?? "US";
      const { config, lowerOfficeType, upperOfficeType } = await loadRuntimeCountryOffices(
        db,
        country
      );
      const lower = config.legislature.lowerChamber;
      if (lower.elected === false || lower.seats < 1) return result;
      const key = bill.currentChamber === "joint" ? lower.key : bill.currentChamber;
      const chamberType =
        key === lower.key
          ? lowerOfficeType
          : key === getVotingUpperChamberKey(config)
            ? (upperOfficeType ?? key)
            : null;
      if (!chamberType) return result;
      const inputs = await buildBillVoteOpenNotifications(db, [
        { bill: { ...bill, _id: result.insertedId }, chamberType },
      ]);
      await createNotifications(inputs, db);
    } catch (error) {
      logger.error("insertOpenBill", "Vote notice failed", error, {
        billId: result.insertedId.toString(),
      });
    }
  }
  return result;
}

export async function insertOpenStateBill(
  db: Db,
  bill: Omit<StateBill, "_id"> & { _id?: ObjectId }
) {
  const result = await stateBillsCollection<Omit<StateBill, "_id">>(db).insertOne(bill);
  try {
    const chamberType = getSubNationalLegislatureKey(bill.countryId ?? "US");
    const inputs = await buildBillVoteOpenNotifications(
      db,
      [{ bill: { ...bill, _id: result.insertedId }, chamberType }],
      bill.stateId
    );
    await createNotifications(inputs, db);
  } catch (error) {
    logger.error("insertOpenStateBill", "Vote notice failed", error, {
      billId: result.insertedId.toString(),
    });
  }
  return result;
}
