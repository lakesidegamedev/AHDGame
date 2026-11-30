import type { Db, ObjectId } from "mongodb";
import { getExecutiveOfficeKeys, isExecutiveOffice } from "@/lib/elections/executiveOffice";
import { cabinetMembersCollection } from "@/lib/db/repositories/cabinetMembers";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { FEDERAL_RESERVE_COUNTRY } from "@/lib/constants/federalReserve";

/** An NPP chair must be active and independent of executive and cabinet office. */
export async function eligibleFedChairNpp(db: Db, nppId: ObjectId): Promise<boolean> {
  const npp = await nppsCollection(db).findOne({
    _id: nppId,
    countryId: FEDERAL_RESERVE_COUNTRY,
    retiredAt: null,
  });
  if (!npp || isExecutiveOffice(npp.currentOffice)) return false;
  const [executive, cabinet] = await Promise.all([
    electedOfficialsCollection(db).findOne(
      { nppId, officeType: { $in: [...getExecutiveOfficeKeys()] } },
      { projection: { _id: 1 } }
    ),
    cabinetMembersCollection(db).findOne({ nppId }, { projection: { _id: 1 } }),
  ]);
  return !executive && !cabinet;
}
