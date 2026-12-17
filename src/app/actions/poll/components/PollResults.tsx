"use client";

import { useState } from "react";
import type { Character } from "@/lib/db/types/character";
import type { CountryId } from "@/lib/constants/countriesCore";
import { ElectionComparisonPanel } from "./ElectionComparisonPanel";
import type { StoredPoll, PollData } from "../types";
import { StatCards } from "./pollResults/StatCards";
import { DemographicTurnoutPanel } from "./pollResults/DemographicTurnoutPanel";
import { GranularPollPanel } from "./pollResults/GranularPollPanel";
import { AppealLegend } from "./pollResults/AppealLegend";
import { PollRecommendations } from "./pollResults/PollRecommendations";

export function PollResults({
  poll,
  selectedTier,
  pollData,
  character,
}: {
  poll: StoredPoll;
  selectedTier: "small" | "large";
  pollData: PollData;
  character: Character;
}) {
  const [demoTurnoutOpen, setDemoTurnoutOpen] = useState(false);

  return (
    <div className="space-y-8">
      <StatCards poll={poll} />

      {pollData.electionContext && (
        <ElectionComparisonPanel
          electionContext={pollData.electionContext}
          countryId={(character.countryId ?? "US") as CountryId}
          myPotentialVoters={poll.totalPotentialVoters}
          myAppeal={poll.overallAppeal}
          inRaceVoteShare={pollData.currentRaceVotes ?? undefined}
          myParty={character.party}
          partyColors={pollData.partyColors}
        />
      )}

      <PollRecommendations poll={poll} pollData={pollData} />

      {selectedTier === "large" ? (
        <>
          {/* The granular electorate IS the poll: it is the substrate the vote
              engine counts, so it is the only per-group breakdown shown. */}
          <GranularPollPanel poll={poll} pollData={pollData} />

          {pollData.demographicTurnout && (
            <DemographicTurnoutPanel
              demographicTurnout={pollData.demographicTurnout}
              demoTurnoutOpen={demoTurnoutOpen}
              setDemoTurnoutOpen={setDemoTurnoutOpen}
            />
          )}
        </>
      ) : null}

      <AppealLegend />
    </div>
  );
}
