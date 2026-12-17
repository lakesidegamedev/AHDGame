import type { Metadata } from "next";
import { getAuthUserWithCharacter } from "@/lib/auth";
import { getDb } from "@/lib/mongodb";
import VacanciesPanel from "@/components/officials/VacanciesPanel";
import type { ElectedOfficial } from "@/lib/db/types/officials";
import { publicPageMetadata } from "@/lib/siteMetadata";
import { canAppointToSenateSeat } from "@/lib/governors/senateVacancy";
import { US_SENATE_2020 } from "@/lib/constants/historicalSeatsTables";
import { statesCollection } from "@/lib/db/repositories/states";
import type { Document } from "mongodb";
import { electedOfficialsCollection } from "@/lib/db/repositories/electedOfficials";

export const metadata: Metadata = {
  ...publicPageMetadata({
    title: "Officials & vacancies | A House Divided",
    description:
      "Browse current player and NPC elected officials across the simulation and find vacant offices you can run for in the next election cycle.",
    pathname: "/officials",
  }),
  robots: {
    index: false,
    follow: true,
  },
};

export default async function OfficialsPage() {
  const user = await getAuthUserWithCharacter();
  const db = await getDb();
  const officialsCollection = electedOfficialsCollection(db);

  // Check if user is a governor
  let isGovernor = false;
  let governorState: string | undefined;

  if (user?.character) {
    const governorOfficial = await officialsCollection.findOne({
      characterId: user.character._id,
      officeType: "governor",
    });

    if (governorOfficial && governorOfficial.state) {
      isGovernor = true;
      governorState = governorOfficial.state;
    }
  }

  // Get Senate officials, states, and Governor officials in one round
  const [senateOfficials, states, governorOfficials] = await Promise.all([
    officialsCollection.find({ officeType: "senate" }).toArray(),
    statesCollection<Document>(db)
      .find({}, { projection: { abbreviation: 1 } })
      .toArray(),
    officialsCollection.find({ officeType: "governor" }).toArray(),
  ]);

  // Build map of filled seats
  const filledSeats = new Map<string, boolean>();
  senateOfficials.forEach((off) => {
    if (off.state && off.senateClass && !canAppointToSenateSeat(off)) {
      filledSeats.set(`${off.state}-${off.senateClass}`, true);
    }
  });

  // Check for Senate vacancies
  const senateVacancies: Array<{ state: string; senateClass: number }> = [];
  US_SENATE_2020.forEach((seat) => {
    if (seat.senateClass && !filledSeats.has(`${seat.state}-${seat.senateClass}`)) {
      senateVacancies.push({
        state: seat.state,
        senateClass: seat.senateClass,
      });
    }
  });

  const stateAbbreviations = states.map((s) => s.abbreviation);

  // Get Governor vacancies
  const governorStates = new Set(governorOfficials.map((g) => g.state));
  const governorVacancies = stateAbbreviations
    .filter((state) => !governorStates.has(state))
    .map((state) => ({ state }));

  // House vacancies would require a districts table - skip for now
  const houseVacancies: Array<{ state: string; district?: number }> = [];

  return (
    <div className="mx-auto max-w-7xl px-4 pb-16 sm:px-6">
      <div className="mb-6">
        <h1 className="text-display font-bold">Officials & vacancies</h1>
        <p className="mt-2 text-muted">View current elected officials and vacant offices</p>
      </div>

      <VacanciesPanel
        senateVacancies={senateVacancies}
        houseVacancies={houseVacancies}
        governorVacancies={governorVacancies}
        isGovernor={isGovernor}
        governorState={governorState}
      />
    </div>
  );
}
