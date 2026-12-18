/** @vitest-environment happy-dom */
import { render, screen } from "@testing-library/react";
import { describe, expect, it, vi } from "vitest";
import type { NationalElectionEntry } from "../../../../../../lib/parties/dto/partyView";
import { NationalElectionPanel } from "./NationalElectionPanel";

vi.mock("next/image", () => ({
  default: (props: React.ImgHTMLAttributes<HTMLImageElement>) => (
    // eslint-disable-next-line @next/next/no-img-element
    <img {...props} alt={props.alt ?? ""} />
  ),
}));

const election: NationalElectionEntry = {
  id: "election-1",
  position: "chair",
  positionLabel: "Chair",
  status: "voting",
  startTime: "2026-11-01T00:00:00.000Z",
  endTime: "2026-11-09T00:00:00.000Z",
  startTurn: 800,
  endTurn: 900,
  durationTurns: 168,
  totalVotes: 3,
  winnerId: null,
  winnerName: null,
  candidates: [
    {
      id: "candidate-1",
      characterId: "character-1",
      sequentialId: 43,
      characterName: "Dwight David Eisenhower",
      avatarUrl: "/ike.png",
      borderKey: "soft-glow",
      tintColor: "#abcdef",
      voteCount: 3,
      isCurrentHolder: true,
    },
  ],
};

describe("NationalElectionPanel candidate profiles", () => {
  it("links each candidate name and portrait to their profile with their border", () => {
    render(
      <NationalElectionPanel
        election={election}
        position="chair"
        partyId="8"
        country="US"
        canVote
        canRun
        runCooldownUntil={null}
        userVote={null}
        isCandidate={false}
        isCandidateElsewhere={false}
        currentTurn={850}
        onRefresh={() => {}}
      />
    );

    const link = screen.getByRole("link", { name: "Dwight David Eisenhower" });
    expect(link.getAttribute("href")).toBe("/character/43");

    const avatar = document.querySelector('img[alt="Dwight David Eisenhower"]');
    expect(avatar?.getAttribute("src")).toContain("ike.png");
    const frame = avatar?.closest("div[style]");
    expect(frame?.getAttribute("style")).toContain("linear-gradient");
  });
});
