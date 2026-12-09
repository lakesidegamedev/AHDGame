/**
 * Parliamentary seats by party. tallySeatsByParty counts seats in the active
 * lower chamber, and loadGovernmentSupportSeats totals the governing bloc.
 */
import type { Db } from "mongodb";
import type { GovernmentFormation } from "@/lib/db/types/governmentFormation";
import type { CountryId } from "@/lib/constants/countries";
import { getGameStatePreset } from "@/lib/db/collections/gameState";
import { loadRuntimeCountryOffices } from "@/lib/countries/runtimeOffices";
import { getElectedOfficialsCollection } from "@/lib/db/collections/electedOfficials";
import { coalitionsCollection } from "@/lib/db/repositories/coalitions";
import {
  countGoverningPartySeats,
  countLowerChamberSeatsByCountry,
  countSeatsByParty,
  sumPartySeats,
} from "./rules/seats";

/**
 * Sum seats held by each party from electedOfficials, scoped to the lower
 * chamber of the given country.
 */
export async function tallySeatsByParty(
  db: Db,
  countryId: CountryId,
  preset?: string
): Promise<Record<string, number>> {
  const activePreset = preset ?? (await getGameStatePreset(db));
  const { lowerOfficeType } = await loadRuntimeCountryOffices(db, countryId, activePreset);

  const officials = await (
    await getElectedOfficialsCollection(db)
  )
    // Seat tallies only need the party key and seat count; the full official
    // document is what made /world's per-country scans expensive.
    .find({ officeType: lowerOfficeType, countryId }, { projection: { party: 1, seatsHeld: 1 } })
    .toArray();

  return countSeatsByParty(officials);
}

/**
 * `tallySeatsByParty` for several countries with one read of `electedOfficials`
 * instead of one read per country.
 */
export async function tallySeatsByPartyForCountries(
  db: Db,
  countryIds: CountryId[],
  preset?: string
): Promise<Record<string, Record<string, number>>> {
  const activePreset = preset ?? (await getGameStatePreset(db));
  if (countryIds.length === 0) return {};
  const layouts = await Promise.all(
    countryIds.map(
      async (countryId) =>
        [
          countryId,
          (await loadRuntimeCountryOffices(db, countryId, activePreset)).lowerOfficeType,
        ] as const
    )
  );

  const officials = await (
    await getElectedOfficialsCollection(db)
  )
    .find(
      {
        $or: layouts.map(([countryId, officeType]) => ({ officeType, countryId })),
      },
      { projection: { party: 1, seatsHeld: 1, countryId: 1, officeType: 1 } }
    )
    .toArray();

  return countLowerChamberSeatsByCountry(officials, new Map(layouts));
}

export async function loadGovernmentSupportSeats(
  db: Db,
  countryId: CountryId,
  government: Pick<GovernmentFormation, "coalitionId" | "coalitionPartyIds" | "governingPartyId">,
  seatsByParty: Readonly<Record<string, number>>
): Promise<number> {
  // A chartered coalition's live membership supersedes the stored list, even
  // if the coalition has dissolved. Minority governments can have a charter too.
  if (government.coalitionId != null) {
    const coalition = await coalitionsCollection(db).findOne({
      sequentialId: government.coalitionId,
      countryId,
    });
    return sumPartySeats(
      seatsByParty,
      (coalition?.members ?? []).map((member) => String(member.partySequentialId))
    );
  }
  return countGoverningPartySeats(
    seatsByParty,
    government.governingPartyId,
    government.coalitionPartyIds
  );
}
