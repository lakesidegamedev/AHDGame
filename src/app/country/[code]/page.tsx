import * as Sentry from "@sentry/nextjs";
import { type Metadata } from "next";
import Link from "next/link";
import { notFound } from "next/navigation";
import { getAuthUserWithCharacter } from "@/lib/auth";
import { getCountryAccess } from "@/lib/countryAccess";
import { resolveCountryAvailability } from "@/lib/countryAvailability";
import { COUNTRY_CONFIGS, getCountryConfig, type CountryId } from "@/lib/constants/countries";
import { loadReformedStateSummary } from "@/lib/constitution/headOfState";
import { getCountryState } from "@/lib/countryState";
import { getCurrentTurn } from "@/lib/currentTurn";
import { getGameStatePreset } from "@/lib/db/collections/gameState";
import { getDb } from "@/lib/mongodb";
import { regionPartyUrl, regionUrl } from "@/lib/urls";
import { loadNationalGoals } from "@/lib/nationalGoals/nationalGoals";
import { loadNationalQuestion } from "@/lib/nationalQuestion/view";
import { loadCountryNameOverrides, resolveCountryIdentity } from "@/lib/country/countryIdentity";
import CountryOverviewClient from "./CountryOverviewClient";
import { electionsCollection } from "@/lib/db/repositories/elections";
import { statesCollection } from "@/lib/db/repositories/states";

interface Props {
  params: Promise<{ code: string }>;
}

export async function generateMetadata({ params }: Props): Promise<Metadata> {
  const { code } = await params;
  const countryId = code.toUpperCase() as CountryId;
  if (!COUNTRY_CONFIGS[countryId]) return {};
  const db = await getDb();
  const preset = await getGameStatePreset(db);
  const config = getCountryConfig(countryId, preset);
  // Runtime-aware, for the same reason the layout is: the era alias cannot know
  // the other Germany is gone.
  const identity = await resolveCountryIdentity(db, countryId, preset);
  const name = identity.name;
  return {
    title: `${name} | A House Divided`,
    description: config.tagline,
  };
}

export default async function CountryPage({ params }: Props) {
  const { code } = await params;
  const countryId = code.toUpperCase() as CountryId;
  if (!COUNTRY_CONFIGS[countryId]) notFound();
  const availability = resolveCountryAvailability(countryId, await getCountryAccess(countryId));

  // Resolved server-side and handed down, because the client cannot read runtime
  // state and the compiled config does not know a country has been unified.
  const db = await getDb();
  const preset = await getGameStatePreset(db);
  const [identity, countryStates, auth] = await Promise.all([
    resolveCountryIdentity(db, countryId, preset),
    statesCollection(db)
      .find({ countryId }, { projection: { _id: 1, name: 1 } })
      .limit(2)
      .toArray()
      .catch(() => []),
    getAuthUserWithCharacter().catch(() => null),
  ]);
  const reformedState = await Promise.all([getCountryState(db, countryId), getCurrentTurn(db)])
    .then(([state, turn]) => loadReformedStateSummary(db, state, turn))
    .catch(() => null);
  const nationalGoals = await Promise.all([
    loadNationalGoals(db, countryId),
    loadCountryNameOverrides(db),
    getCurrentTurn(db),
  ])
    .then(([found, names, currentTurn]) => {
      if (!found) return null;
      const nameOf = (id?: CountryId) =>
        id ? (names[id] ?? getCountryConfig(id, preset).name) : null;
      return {
        ...found,
        rivalName: nameOf(found.goals.rival?.countryId),
        partnerName: nameOf(found.goals.partner?.countryId),
        currentTurn,
      };
    })
    .catch(() => null);
  const nationalQuestion = await getCurrentTurn(db)
    .then((turn) => loadNationalQuestion(db, countryId, turn, auth?.character?._id ?? null))
    .catch((error: unknown) => {
      Sentry.captureException(error, { tags: { operation: "load-national-question" } });
      return null;
    });
  const singleAllRegion =
    countryStates.length === 1 && String(countryStates[0]!._id).endsWith("_ALL")
      ? { id: String(countryStates[0]!._id), name: String(countryStates[0]!.name ?? identity.name) }
      : null;
  const viewerPartyId =
    auth?.character &&
    auth.character.countryId === countryId &&
    auth.character.party &&
    auth.character.party !== "independent"
      ? auth.character.party
      : null;

  let activePresidentElection: { id: string; seatId?: string; status: string } | null = null;
  if (countryId === COUNTRY_CONFIGS.US.id) {
    const election = await electionsCollection(db).findOne(
      {
        electionType: "president",
        state: "US",
        status: { $in: ["active", "upcoming"] },
      },
      { projection: { _id: 1, seatId: 1, status: 1 } }
    );
    if (election) {
      activePresidentElection = {
        id: election._id.toString(),
        seatId: election.seatId ?? undefined,
        status: election.status,
      };
    }
  }

  return (
    <>
      {singleAllRegion && (
        <div className="mx-auto max-w-7xl px-4 pt-4 sm:px-6 lg:px-8">
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border border-card-border bg-card px-4 py-3 text-body-sm">
            <span className="font-medium text-foreground">
              {singleAllRegion.name} (unified region)
            </span>
            <div className="flex flex-wrap items-center gap-3">
              <Link
                href={`${regionUrl(countryId, singleAllRegion.id)}?tab=economy`}
                className="font-medium text-primary hover:underline"
              >
                Local Market / Sectors
              </Link>
              {viewerPartyId != null && (
                <Link
                  href={regionPartyUrl(countryId, singleAllRegion.id, viewerPartyId)}
                  className="font-medium text-primary hover:underline"
                >
                  Local Party Chapter
                </Link>
              )}
            </div>
          </div>
        </div>
      )}
      <CountryOverviewClient
        countryId={countryId}
        availability={availability}
        activePresidentElection={activePresidentElection}
        identity={identity}
        reformedState={reformedState}
        nationalGoals={nationalGoals}
        nationalQuestion={nationalQuestion}
      />
    </>
  );
}
