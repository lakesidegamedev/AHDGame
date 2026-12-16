/** Active investment and universal bank charters can accept managed fund investments. */
import type { Db } from "mongodb";
import type { IndexFund } from "@/lib/db/types/indexFund";
import { bankMayManageFunds } from "./sponsorship/rules/eligibility";
import { corporationsCollection } from "@/lib/db/repositories/corporations";

export async function bankFundAcceptsSubscriptions(db: Db, fund: IndexFund): Promise<boolean> {
  if (fund.status !== "active") return false;
  if (fund.mandate?.mode !== "picked_stocks") return true;
  if (!fund.sponsorCorporationId) return false;
  const manager = await corporationsCollection(db).findOne(
    { _id: fund.sponsorCorporationId },
    { projection: { bankCharter: 1 } }
  );
  return bankMayManageFunds(manager?.bankCharter);
}
