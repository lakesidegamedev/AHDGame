import type { Db } from "mongodb";
import { getCabinetPositions } from "@/lib/constants/cabinetMechanics";
import type { CountryId } from "@/lib/constants/countries";
import type { GameState } from "@/lib/db/types/gameState";
import { cabinetMembersCollection } from "@/lib/db/repositories/cabinetMembers";
import { resolveCabinetRoster } from "./rosterEra";
import { ministryCapacityPercent } from "./rules/vacantMinistry";

/** Reads who sits in each cabinet once and answers per ministry. */
export async function loadMinistryCapacity(
  db: Db,
  countries: readonly CountryId[],
  gameState: Pick<GameState, "currentYear" | "manuallyEnabledSeats">
): Promise<(countryId: CountryId, seatId: string) => number> {
  const members = await cabinetMembersCollection(db)
    .find({ countryId: { $in: [...countries] } }, { projection: { countryId: 1, positionId: 1 } })
    .toArray();
  const enabled = new Set(gameState.manuallyEnabledSeats ?? []);
  const byCountry = new Map(
    countries.map((countryId) => [
      countryId,
      {
        activeSeatIds: new Set(
          resolveCabinetRoster(
            getCabinetPositions(countryId),
            gameState.currentYear ?? null,
            enabled
          )
            .filter((seat) => !seat.isHeadOfGovernment)
            .map((seat) => seat.id)
        ),
        heldSeatIds: new Set(
          members.filter((m) => m.countryId === countryId).map((m) => m.positionId)
        ),
      },
    ])
  );
  return (countryId, seatId) => {
    const seats = byCountry.get(countryId);
    return seats ? ministryCapacityPercent({ seatId, ...seats }) : 100;
  };
}
