import type { Db } from "mongodb";
import { getCountryConfig, type CountryId } from "@/lib/constants/countries";
import { loadRuntimeCountryOffices } from "@/lib/countries/runtimeOffices";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";
import { electionsCollection } from "@/lib/db/repositories/elections";
import {
  federalBudgetCollection,
  withNationalBudgetCountry,
} from "@/lib/db/repositories/federalBudget";
import { politicalMetricsCollection } from "@/lib/db/repositories/politicalMetrics";
import { stateBudgetsCollection } from "@/lib/db/repositories/stateBudgets";
import { statePartyOrgCollection } from "@/lib/db/repositories/statePartyOrg";
import { statesCollection } from "@/lib/db/repositories/states";
import { critical, ok, warn } from "./checkFactory";
import { countryOpeningFaults } from "./rules/worldOpening";
import type { SeedDiagnosticCheck } from "./types";

const EXECUTIVE_OFFICES = [
  "president",
  "vicePresident",
  "primeMinister",
  "premier",
  "king",
  "uachtaran",
];
const NATIONAL_EXECUTIVE_RACES = ["president", "uachtaran"];
const EXECUTIVE_RACES = ["president", "special_president", "governor", "uachtaran"];

/** Every 2027 country opens with a seated parliament, a next election and sane books. */
export async function checkWorldOpening(db: Db, preset: string): Promise<SeedDiagnosticCheck[]> {
  if (preset !== "2027-default") return [];
  const [regions, officials, races, ratings, stateBudgets, budgets, executiveRaces, partyOrgs] =
    await Promise.all([
      statesCollection(db)
        .find({}, { projection: { _id: 1, countryId: 1 } })
        .toArray(),
      electedOfficialsCollection(db)
        .find({}, { projection: { countryId: 1, officeType: 1, seatsHeld: 1 } })
        .toArray(),
      electionsCollection(db).distinct("countryId", {
        electionType: { $nin: EXECUTIVE_RACES },
        status: { $in: ["active", "upcoming"] },
      }),
      politicalMetricsCollection(db).distinct("_id"),
      stateBudgetsCollection(db).distinct("_id"),
      federalBudgetCollection(db).find({}).toArray(),
      electionsCollection(db)
        .find(
          {
            electionType: { $in: NATIONAL_EXECUTIVE_RACES },
            status: { $in: ["active", "upcoming"] },
          },
          { projection: { countryId: 1, electionType: 1 } }
        )
        .toArray(),
      statePartyOrgCollection(db)
        .find({}, { projection: { countryId: 1, partyId: 1, organization: 1 } })
        .toArray(),
    ]);
  const racing = new Set(races.map(String));
  const rated = new Set(ratings.map(String));
  const budgeted = new Set(stateBudgets.map(String));
  const nationalBudgets = new Map(
    budgets.map(withNationalBudgetCountry).map((row) => [String(row.countryId ?? row._id), row])
  );
  const seats = new Map<string, number>();
  for (const row of officials) {
    const key = `${row.countryId}:${row.officeType}`;
    seats.set(key, (seats.get(key) ?? 0) + (row.seatsHeld ?? 1));
  }

  const strengths = new Map<string, Map<string, { sum: number; rows: number }>>();
  for (const row of partyOrgs) {
    const parties = strengths.get(row.countryId) ?? new Map();
    const party = parties.get(row.partyId) ?? { sum: 0, rows: 0 };
    parties.set(row.partyId, { sum: party.sum + (row.organization ?? 0), rows: party.rows + 1 });
    strengths.set(row.countryId, parties);
  }

  const byCountry = new Map<CountryId, string[]>();
  for (const region of regions) {
    byCountry.set(region.countryId, [
      ...(byCountry.get(region.countryId) ?? []),
      String(region._id),
    ]);
  }
  const perCountry = await Promise.all(
    [...byCountry].map(async ([countryId, ids]): Promise<SeedDiagnosticCheck[]> => {
      const { lowerOfficeType } = await loadRuntimeCountryOffices(db, countryId, preset);
      const budget = nationalBudgets.get(countryId);
      const faults = countryOpeningFaults({
        countryId,
        chamberSeats: getCountryConfig(countryId, preset).legislature.lowerChamber.seats,
        seatedSeats: seats.get(`${countryId}:${lowerOfficeType}`) ?? 0,
        legislativeRaces: racing.has(countryId) ? 1 : 0,
        executives: Object.fromEntries(
          EXECUTIVE_OFFICES.map((office) => [office, seats.get(`${countryId}:${office}`) ?? 0])
        ),
        contestedExecutives: executiveRaces
          .filter((race) => race.countryId === countryId)
          .map((race) => String(race.electionType)),
        partyStrengths: [...(strengths.get(countryId)?.values() ?? [])].map(
          ({ sum, rows }) => sum / rows
        ),
        regions: ids.length,
        regionsWithRatings: ids.filter((id) => rated.has(id)).length,
        regionsWithBudget: ids.filter((id) => budgeted.has(id)).length,
        balanceShare: budget && budget.gdp > 0 ? budget.surplus / budget.gdp : null,
      });
      if (faults.length === 0)
        return [ok(`opening.${countryId}`, countryId, "opening politics and books", "ok", "ok")];
      return faults.map((fault) =>
        (fault.severity === "critical" ? critical : warn)(
          fault.id,
          countryId,
          fault.metric,
          fault.expected,
          fault.actual
        )
      );
    })
  );
  return perCountry.flat();
}
