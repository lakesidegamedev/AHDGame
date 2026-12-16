import type { Db } from "mongodb";
import { getCountryConfig, type CountryId } from "@/lib/constants/countries";
import type { ElectedOfficial } from "@/lib/db/types/officials";
import type { GameState } from "@/lib/db/types/gameState";
import type { SupremeCourtSeat } from "@/lib/db/types/scotus";
import {
  assessDemocraticCompetition,
  type CourtJusticeAlignment,
  type DemocraticCompetition,
  type SeatControlHistoryRow,
} from "./competition";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { parliamentSeatsHistoryCollection } from "@/lib/db/repositories/parliamentSeatsHistory";
import { supremeCourtSeatsCollection } from "@/lib/db/repositories/supremeCourtSeats";

interface ParliamentSeatHistoryDoc extends SeatControlHistoryRow {
  countryId: string;
  officeType: string;
}

export async function loadDemocraticCompetition(
  db: Db,
  countryId: CountryId,
  preset: string | undefined,
  gameState: Pick<GameState, "presidentialTenureByCountry"> | null
): Promise<DemocraticCompetition> {
  const byCountry = await loadDemocraticCompetitionByCountry(db, [countryId], preset, gameState);
  return byCountry.get(countryId)!;
}

export async function loadDemocraticCompetitionByCountry(
  db: Db,
  countryIds: readonly CountryId[],
  preset: string | undefined,
  gameState: Pick<GameState, "presidentialTenureByCountry"> | null
): Promise<Map<CountryId, DemocraticCompetition>> {
  if (countryIds.length === 0) return new Map();
  const countries = countryIds.map((countryId) => {
    const config = getCountryConfig(countryId, preset);
    const legislature = config.legislature;
    const chamberKeys = [legislature.lowerChamber.key];
    if (legislature.bicameral && legislature.upperChamber) {
      chamberKeys.push(legislature.upperChamber.key);
    }
    const officeType = chamberKeys.length === 1 ? chamberKeys[0] : { $in: chamberKeys };
    return { countryId, chamberKeys, officeType, config };
  });
  const filters = countries.map(({ countryId, officeType }) => ({ countryId, officeType }));
  const filter = filters.length === 1 ? filters[0] : { $or: filters };
  const courtCountry = countries.find(({ countryId }) => countryHasFeature("usLib", countryId));
  const [officials, history, courtSeats] = await Promise.all([
    electedOfficialsCollection(db)
      .find(filter)
      .project<Pick<ElectedOfficial, "countryId" | "officeType" | "party" | "seatsHeld">>({
        countryId: 1,
        officeType: 1,
        party: 1,
        seatsHeld: 1,
      })
      .toArray(),
    parliamentSeatsHistoryCollection<ParliamentSeatHistoryDoc>(db)
      .find(filter, { projection: { countryId: 1, officeType: 1, turn: 1, party: 1, seats: 1 } })
      .sort({ turn: 1 })
      .toArray(),
    courtCountry
      ? supremeCourtSeatsCollection(db)
          .find({ countryId: "US" })
          .project<
            Pick<
              SupremeCourtSeat,
              | "justiceParty"
              | "justiceMode"
              | "justiceCharacterId"
              | "justiceNppId"
              | "economicLean"
              | "socialLean"
            >
          >({
            justiceParty: 1,
            justiceMode: 1,
            justiceCharacterId: 1,
            justiceNppId: 1,
            economicLean: 1,
            socialLean: 1,
          })
          .toArray()
      : Promise.resolve([]),
  ]);

  const justices: CourtJusticeAlignment[] = [];
  for (const seat of courtSeats) {
    const occupied =
      seat.justiceCharacterId != null ||
      seat.justiceNppId != null ||
      seat.justiceMode === "historical";
    if (!occupied) continue;
    justices.push({
      economicLean: seat.economicLean,
      socialLean: seat.socialLean,
      partyId: seat.justiceParty,
    });
  }

  const talliesByCountry = new Map<CountryId, Map<string, Record<string, number>>>();
  for (const official of officials) {
    if (!official.party) continue;
    const countryId =
      official.countryId ?? (countries.length === 1 ? countries[0].countryId : undefined);
    if (!countryId) continue;
    const chamberTallies =
      talliesByCountry.get(countryId) ?? new Map<string, Record<string, number>>();
    const seatsByParty = chamberTallies.get(official.officeType) ?? {};
    seatsByParty[official.party] = (seatsByParty[official.party] ?? 0) + (official.seatsHeld ?? 1);
    chamberTallies.set(official.officeType, seatsByParty);
    talliesByCountry.set(countryId, chamberTallies);
  }

  const historyByCountry = new Map<string, ParliamentSeatHistoryDoc[]>();
  for (const row of history) {
    const countryId =
      row.countryId ?? (countries.length === 1 ? countries[0].countryId : undefined);
    if (!countryId) continue;
    const rows = historyByCountry.get(countryId) ?? [];
    rows.push(row);
    historyByCountry.set(countryId, rows);
  }

  return new Map(
    countries.map(({ countryId, chamberKeys, config }) => {
      const executiveTenure = gameState?.presidentialTenureByCountry?.[countryId];
      const hasSeparateExecutive = config.governmentType === "presidential";
      const chamberTallies = talliesByCountry.get(countryId);
      return [
        countryId,
        assessDemocraticCompetition({
          chambersByParty: chamberKeys.map((key) => chamberTallies?.get(key) ?? {}),
          history: historyByCountry.get(countryId) ?? [],
          executiveSystem: hasSeparateExecutive ? "presidential" : "parliamentary",
          executivePartyId: hasSeparateExecutive ? executiveTenure?.party : null,
          consecutiveExecutiveTerms: hasSeparateExecutive
            ? (executiveTenure?.consecutiveTerms ?? 0)
            : 0,
          justices: countryHasFeature("usLib", countryId) ? justices : [],
        }),
      ];
    })
  );
}
