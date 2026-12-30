/** @vitest-environment happy-dom */
/**
 * A two-round presidential race run through the general direct-vote path
 * (such as Russia in A World Divided) ends its first round in a runoff, not a
 * win. The first-round page must not render the native Russian ballot panel
 * ("votes are accumulating" forever) and must point at the deciding runoff.
 */
import React from "react";
import { screen } from "@testing-library/react";
import { renderWithElectionsMessages as render } from "@/lib/test-utils/renderWithElectionsMessages";
import { describe, expect, it, vi } from "vitest";
import type { CandidateDetail, GeneralVotes } from "./ElectionDetailTypes";

vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), replace: vi.fn(), refresh: vi.fn() }),
}));
vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock("@/contexts/ToastContext", () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock("@/contexts/CurrencyContext", () => ({ useCurrency: () => ({ baseRates: {} }) }));
vi.mock("@/hooks/useWorldFlags", () => ({ useWorldFlags: () => ({ campaignPriceLevel: 1 }) }));
vi.mock("./ElectionDetailCharts", () => ({ GeneralVoteCharts: () => <div /> }));
vi.mock("./PresidentialMapWithStateDetail", () => ({
  PresidentialMapWithStateDetail: () => <div />,
}));
vi.mock("./StateByStateResultsTable", () => ({ StateByStateResultsTable: () => <div /> }));

import { GeneralElectionPanel } from "./GeneralElectionPanel";

const makeCandidate = (id: string, name: string, party: string): CandidateDetail =>
  ({
    id,
    characterId: id,
    characterName: name,
    party,
    partyName: party,
    partyColor: "#123456",
    partyEcon: 0,
    partySocial: 0,
    isNPP: true,
    nppId: null,
    economicPosition: 0,
    socialPosition: 0,
    favorability: 50,
    politicalInfluence: 10,
    nationalInfluence: 10,
    primaryScore: 0,
    sharePct: 0,
    enteredAt: "2026-12-27T00:00:00.000Z",
    endorsements: [],
    isYou: false,
  }) as CandidateDetail;

const tally: GeneralVotes = {
  totalVotes: { a: 10_913_909, b: 4_919_922 },
  candidateNames: { a: "Vladimirio Putinio", b: "Imants Auzins" },
  candidateParties: { a: "1", b: "2" },
  candidateColors: { a: "#1E4C9A", b: "#2862B3" },
  finalized: true,
  seatsEstimate: null,
  turnSnapshots: [],
};

describe("GeneralElectionPanel first round that went to a runoff", () => {
  it("shows the runoff instead of the native Russian ballot panel", () => {
    render(
      <GeneralElectionPanel
        tally={tally}
        candidates={[
          makeCandidate("a", "Vladimirio Putinio", "1"),
          makeCandidate("b", "Imants Auzins", "2"),
        ]}
        isEnded
        electionType="president"
        electionId="e1"
        myCharId={null}
        myEndorsedCandidateId={null}
        countryId={"RU" as never}
        showCollegeSummary={false}
        presidentialRunoffElectionId="runoff1"
        presidentialRunoffDecided
      />
    );
    expect(screen.queryByText(/Votes are accumulating/)).toBeNull();
    expect(screen.getByText(/No candidate won a majority/)).toBeTruthy();
    expect(screen.getByRole("link", { name: /View the runoff/ }).getAttribute("href")).toBe(
      "/elections/runoff1"
    );
  });

  it("keeps the native Russian ballot panel for Russia's own single-ballot race", () => {
    render(
      <GeneralElectionPanel
        tally={tally}
        candidates={[
          makeCandidate("a", "Vladimirio Putinio", "1"),
          makeCandidate("b", "Imants Auzins", "2"),
        ]}
        isEnded
        electionType="president"
        electionId="e1"
        myCharId={null}
        myEndorsedCandidateId={null}
        countryId={"RU" as never}
        showCollegeSummary={false}
        russianPresidentialBallot
      />
    );
    expect(screen.getByText(/Votes are accumulating/)).toBeTruthy();
  });
});
