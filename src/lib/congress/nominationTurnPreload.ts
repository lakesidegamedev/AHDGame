/** Shared chamber and party reads for nomination voting and resolution. */
import { ObjectId, type Db } from "mongodb";
import type { CountryId } from "@/lib/constants/countries";
import type { ElectedOfficial, NPP } from "@/lib/db/types";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { nppsCollection } from "@/lib/db/repositories/npps";
import { computeCabinetNominationTallies } from "./governmentVoteBreakdown";

export interface NominationTurnPreload {
  nppOfficials: ElectedOfficial[];
  nppMap: Map<string, NPP>;
  presidentParty: string | undefined;
}

export async function loadNominationTurnPreloads(
  db: Db,
  countries: readonly CountryId[],
  options: { includeHouse?: boolean; includeNppPresident?: boolean } = {}
): Promise<Map<CountryId, NominationTurnPreload>> {
  const countryIds = [...new Set(countries)];
  if (countryIds.length === 0) return new Map();
  const officials = await electedOfficialsCollection(db)
    .find(
      {
        countryId: { $in: countryIds },
        $or: [
          {
            officeType: { $in: options.includeHouse ? ["senate", "house"] : ["senate"] },
            isNPP: true,
            nppId: { $exists: true },
          },
          {
            officeType: "president",
            ...(options.includeNppPresident ? {} : { characterId: { $ne: null } }),
          },
        ],
      },
      { projection: { countryId: 1, officeType: 1, nppId: 1, party: 1, seatsHeld: 1 } }
    )
    .toArray();
  const ids = officials.flatMap((o) => (o.nppId instanceof ObjectId ? [o.nppId] : []));
  const npps = ids.length
    ? await nppsCollection(db)
        .find({ _id: { $in: ids } }, { projection: { party: 1 } })
        .toArray()
    : [];
  const nppMap = new Map(npps.map((n) => [n._id.toString(), n]));
  return new Map(
    countryIds.map((countryId) => [
      countryId,
      {
        nppOfficials: officials.filter(
          (o) => o.countryId === countryId && o.officeType !== "president"
        ),
        nppMap,
        presidentParty: officials.find(
          (o) => o.countryId === countryId && o.officeType === "president"
        )?.party,
      },
    ])
  );
}

export async function loadNominationTurnTallies<
  T extends Parameters<typeof computeCabinetNominationTallies>[2][number] & {
    countryId?: CountryId;
  },
>(db: Db, nominations: readonly T[]) {
  const countries = [...new Set(nominations.map((nom) => nom.countryId ?? "US"))];
  const batches = await Promise.all(
    countries.map((countryId) =>
      computeCabinetNominationTallies(
        db,
        countryId,
        nominations.filter((nom) => (nom.countryId ?? "US") === countryId)
      )
    )
  );
  return new Map(batches.flatMap((batch) => [...batch]));
}
