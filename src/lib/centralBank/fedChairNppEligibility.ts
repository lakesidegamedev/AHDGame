import type { Db, ObjectId } from "mongodb";
import { getExecutiveOfficeKeys, isExecutiveOffice } from "@/lib/elections/executiveOffice";
import { cabinetMembersCollection } from "@/lib/db/repositories/cabinetMembers";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { FEDERAL_RESERVE_COUNTRY } from "@/lib/constants/federalReserve";

/** An NPP chair must be active and independent of executive and cabinet office. */
export async function eligibleFedChairNpp(db: Db, nppId: ObjectId): Promise<boolean> {
  return (await eligibleFedChairNpps(db, [nppId])).has(nppId.toString());
}

/** Resolve independence for all pending NPP chair nominees in three reads. */
export async function eligibleFedChairNpps(db: Db, ids: readonly ObjectId[]): Promise<Set<string>> {
  if (ids.length === 0) return new Set();
  const [npps, executives, cabinet] = await Promise.all([
    nppsCollection(db)
      .find(
        {
          _id: { $in: ids },
          countryId: FEDERAL_RESERVE_COUNTRY,
          retiredAt: null,
        },
        { projection: { currentOffice: 1 } }
      )
      .toArray(),
    electedOfficialsCollection(db)
      .find(
        {
          nppId: { $in: ids },
          officeType: { $in: [...getExecutiveOfficeKeys()] },
        },
        { projection: { nppId: 1 } }
      )
      .toArray(),
    cabinetMembersCollection(db)
      .find({ nppId: { $in: ids } }, { projection: { nppId: 1 } })
      .toArray(),
  ]);
  const blocked = new Set([...executives, ...cabinet].map((row) => row.nppId?.toString()));
  return new Set(
    npps
      .filter((npp) => !isExecutiveOffice(npp.currentOffice) && !blocked.has(npp._id.toString()))
      .map((npp) => npp._id.toString())
  );
}
