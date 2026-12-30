import type { Metadata } from "next";
import Link from "next/link";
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
      .find({ countryId: "US" }, { projection: { abbreviation: 1 } })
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

  // Worlds with merged regions have no fifty-state roster, so only offices for
  // states this world really has can be vacant.
  const stateAbbreviations = states.flatMap((s) =>
    typeof s.abbreviation === "string" && s.abbreviation ? [s.abbreviation as string] : []
  );
  const existingStates = new Set(stateAbbreviations);

  // Check for Senate vacancies
  const senateVacancies: Array<{ state: string; senateClass: number }> = [];
  US_SENATE_2020.forEach((seat) => {
    if (
      seat.senateClass &&
      existingStates.has(seat.state) &&
      !filledSeats.has(`${seat.state}-${seat.senateClass}`)
    ) {
      senateVacancies.push({
        state: seat.state,
        senateClass: seat.senateClass,
      });
    }
  });

  // Get Governor vacancies
  const governorStates = new Set(governorOfficials.map((g) => g.state));
  const governorVacancies = stateAbbreviations
    .filter((state) => !governorStates.has(state))
    .map((state) => ({ state }));

  // House vacancies would require a districts table - skip for now
  const houseVacancies: Array<{ state: string; district?: number }> = [];

  const totalOpenSeats = senateVacancies.length + houseVacancies.length + governorVacancies.length;

  return (
    <div className="mx-auto max-w-7xl space-y-6 px-4 py-8 pb-16 sm:px-6">
      <div>
        <nav
          className="mb-2 flex items-center gap-1.5 text-body-sm text-muted"
          aria-label="Breadcrumb"
        >
          <Link href="/world" className="transition-colors hover:text-foreground">
            World
          </Link>
          <span aria-hidden>/</span>
          <span className="font-medium text-foreground">Officials &amp; vacancies</span>
        </nav>
        <h1 className="text-display font-bold">Officials &amp; vacancies</h1>
        <p className="mt-2 text-muted">View current elected officials and vacant offices</p>
      </div>

      <div className="grid grid-cols-3 gap-px overflow-hidden rounded-xl border border-card-border bg-card-border">
        <div className="bg-card px-4 py-3">
          <div className="text-body-sm text-muted">Senate vacancies</div>
          <div className="mt-0.5 font-mono text-heading font-semibold tabular-nums text-foreground">
            {senateVacancies.length}
          </div>
        </div>
        <div className="bg-card px-4 py-3">
          <div className="text-body-sm text-muted">Governor vacancies</div>
          <div className="mt-0.5 font-mono text-heading font-semibold tabular-nums text-foreground">
            {governorVacancies.length}
          </div>
        </div>
        <div className="bg-card px-4 py-3">
          <div className="text-body-sm text-muted">Total open seats</div>
          <div className="mt-0.5 font-mono text-heading font-semibold tabular-nums text-foreground">
            {totalOpenSeats}
          </div>
        </div>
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
