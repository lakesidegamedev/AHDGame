import { SupplyDocketLink } from "@/components/budget/SupplyDocketLink";
import { resolveAppropriationsFlagsFromGameState } from "@/lib/appropriations/runtimeScope";
import { notFound } from "next/navigation";
import { getDb } from "@/lib/mongodb";
import { getAuthUserWithCharacter } from "@/lib/auth";
import { resolvePartyNppProposalAccess } from "@/lib/legislature/queries/partyNppProposalAccess";
import { RESET_V2_READY } from "@/lib/resetVersions/availability";
import { resetSystemVersionsForCountry } from "@/lib/resetVersions/rules";
import type { State } from "@/lib/db/types/state";
import { canonicalRegionId, type CountryId } from "@/lib/constants/countries";
import { subNationalChamberSeats } from "@/lib/constants/states";
import { getGameStateCollection } from "@/lib/db/collections/gameState";

import { StateLegislatureClient } from "./StateLegislatureClient";
import { statesCollection } from "@/lib/db/repositories/states";

export default async function StateLegislaturePage({
  params,
}: {
  params: Promise<{ code: string; id: string }>;
}) {
  const { code, id: rawRegionParam } = await params;
  const id = canonicalRegionId(code.toUpperCase(), rawRegionParam);
  const stateId = id.toUpperCase();
  const countryId = code.toUpperCase() as CountryId;
  const db = await getDb();

  // The session, state document and world preset are independent;
  // fetch them together rather than serially.
  const [state, auth, gameState] = await Promise.all([
    statesCollection(db).findOne({
      _id: stateId,
      countryId,
    }),
    getAuthUserWithCharacter(),
    getGameStateCollection(db).then((collection) =>
      collection.findOne(
        { _id: "current" },
        {
          projection: {
            preset: 1,
            resetWorldId: 1,
            resetVersionSeeds: 1,
            metricsSystemVersion: 1,
            legislationSystemVersion: 1,
            appropriationsEnabled: 1,
            appropriationsStartTurn: 1,
            currentTurn: 1,
          },
        }
      )
    ),
  ]);

  if (!state) {
    notFound();
  }

  const partyAccess = await resolvePartyNppProposalAccess(db, countryId, stateId, auth?.character);
  const appropriationsEnabled =
    resolveAppropriationsFlagsFromGameState(gameState).startTurn !== null;

  return (
    <>
      <SupplyDocketLink countryId={countryId} stateId={stateId} enabled={appropriationsEnabled} />
      <StateLegislatureClient
        legislationVersion={
          resetSystemVersionsForCountry(gameState, RESET_V2_READY, countryId).legislation
        }
        canProposeViaPartyNpp={partyAccess.authorized}
        partyNppUnavailable={partyAccess.npp === null}
        partyNppUsesStateStrength={partyAccess.stateChair === true}
        stateId={state._id}
        countryId={code.toUpperCase()}
        stateName={state.name}
        totalSeats={subNationalChamberSeats(countryId, state, gameState?.preset)}
        isLoggedIn={!!auth}
        characterId={auth?.character?._id.toString()}
        isAdmin={auth?.isAdmin ?? false}
      />
    </>
  );
}
