/** @vitest-environment happy-dom */
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { CommitteeElection } from "../../../../../../lib/parties/dto/partyView";
import { NationalCommitteeElectionPanel } from "./NationalCommitteeElectionPanel";

vi.mock("next/image", () => ({
  default: (props: React.ImgHTMLAttributes<HTMLImageElement>) => (
    // eslint-disable-next-line @next/next/no-img-element
    <img {...props} alt={props.alt ?? ""} />
  ),
}));

const election: CommitteeElection = {
  id: "election-1",
  status: "voting",
  startTime: "2026-11-01T00:00:00.000Z",
  endTime: "2026-11-09T00:00:00.000Z",
  startTurn: 800,
  endTurn: 900,
  durationTurns: 168,
  totalVoters: 4,
  winnerIds: [],
  candidates: [
    {
      id: "candidate-1",
      characterId: "character-1",
      sequentialId: 42,
      characterName: "Forrest Gump",
      avatarUrl: "/forrest.png",
      borderKey: "gold-gradient",
      tintColor: "#d4a24c",
      voteCount: 3,
      isCurrentCommittee: true,
    },
  ],
};

function renderPanel() {
  return render(
    <NationalCommitteeElectionPanel
      election={election}
      partyId="8"
      country="US"
      canVote
      canRun
      runCooldownUntil={null}
      userVotes={[]}
      isCandidate={false}
      currentTurn={850}
      onRefresh={() => {}}
    />
  );
}

describe("NationalCommitteeElectionPanel candidate profiles", () => {
  it("links each candidate name and portrait to their profile with their border", () => {
    renderPanel();

    const link = screen.getByRole("link", { name: "Forrest Gump" });
    expect(link.getAttribute("href")).toBe("/character/42");

    const avatar = document.querySelector('img[alt="Forrest Gump"]');
    expect(avatar?.getAttribute("src")).toContain("forrest.png");
    const frame = avatar?.closest("div[style]");
    expect(frame?.getAttribute("style")).toContain("linear-gradient");
  });

  it("falls back to the standard avatar when the candidate has no picture", () => {
    const candidateWithoutImage = {
      ...election,
      candidates: [
        {
          ...election.candidates[0]!,
          avatarUrl: null,
          borderKey: null,
          tintColor: null,
        },
      ],
    };
    render(
      <NationalCommitteeElectionPanel
        election={candidateWithoutImage}
        partyId="8"
        country="US"
        canVote
        canRun
        runCooldownUntil={null}
        userVotes={[]}
        isCandidate={false}
        currentTurn={850}
        onRefresh={() => {}}
      />
    );

    expect(screen.getByRole("link", { name: "Forrest Gump" }).getAttribute("href")).toBe(
      "/character/42"
    );
    expect(screen.getByText("F")).toBeTruthy();
  });
});
