/** @vitest-environment happy-dom */
import { afterEach, describe, expect, it } from "vitest";
import { cleanup, render } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import enMessages from "@/../messages/en/parties.json";
import deMessages from "@/../messages/de/parties.json";
import { ProposalCard } from "./ProposalCard";
import { requiredYesVotes } from "@/lib/parties/proposalConstants";
import type { ProposalView } from "@/lib/parties/dto/partyView";

afterEach(cleanup);

const proposal: ProposalView = {
  id: "rename-1",
  type: "rename",
  status: "open",
  proposedBy: "chair",
  proposedByName: "Chair",
  createdAtTurn: 1,
  expiresAtTurn: 25,
  rename: { newName: "New", newAbbreviation: "N" },
  proposingVoteSummary: { yes: 3, no: 1, notVoted: 1, yesNeeded: 3 },
};

describe("committee proposal pass threshold", () => {
  it("rounds 60% of filled seats up", () => {
    expect([1, 2, 3, 5, 6, 10].map(requiredYesVotes)).toEqual([1, 2, 2, 3, 4, 6]);
  });

  it("tells voters how many yes votes are needed and that non-voters count as no", () => {
    render(
      <NextIntlClientProvider locale="en" messages={enMessages}>
        <ProposalCard
          proposal={proposal}
          country="UK"
          partyId="1"
          canVote={false}
          votingSide={null}
          onVoted={() => {}}
        />
      </NextIntlClientProvider>
    );
    const text = document.body.textContent ?? "";
    expect(text).toContain("3 yes votes needed to pass (60% of 5 seats).");
    expect(text).toContain("count as no");
  });

  it("renders expelMember with optional reason and unbanMember titles in English and German", () => {
    const expelProposal: ProposalView = {
      ...proposal,
      id: "expel-1",
      type: "expelMember",
      rename: undefined,
      expelMember: {
        targetCharacterId: "c1",
        targetCharacterName: "Sam Saboteur",
        reason: "Primary interference",
      },
    };
    const { rerender } = render(
      <NextIntlClientProvider locale="en" messages={enMessages}>
        <ProposalCard
          proposal={expelProposal}
          country="US"
          partyId="1"
          canVote={false}
          votingSide={null}
          onVoted={() => {}}
        />
      </NextIntlClientProvider>
    );
    expect(document.body.textContent).toContain("Expel member Sam Saboteur");
    expect(document.body.textContent).toContain("Reason: Primary interference");

    const unbanProposal: ProposalView = {
      ...proposal,
      id: "unban-1",
      type: "unbanMember",
      rename: undefined,
      unbanMember: {
        targetCharacterId: "c1",
        targetCharacterName: "Sam Saboteur",
      },
    };
    rerender(
      <NextIntlClientProvider locale="de" messages={deMessages}>
        <ProposalCard
          proposal={unbanProposal}
          country="US"
          partyId="1"
          canVote={false}
          votingSide={null}
          onVoted={() => {}}
        />
      </NextIntlClientProvider>
    );
    expect(document.body.textContent).toContain("Parteisperre aufheben für Sam Saboteur");
  });
});

it("labels a new UK duration proposal as applying to future leadership", () => {
  const { getByText } = render(
    <NextIntlClientProvider locale="en" messages={enMessages}>
      <ProposalCard
        proposal={{
          ...proposal,
          type: "electionDuration",
          rename: undefined,
          electionDuration: { durationTurns: 96, leadershipOnly: true },
        }}
        country="uk"
        countryCode="UK"
        partyId="1"
        canVote={false}
        votingSide={null}
        onVoted={() => {}}
      />
    </NextIntlClientProvider>
  );
  expect(getByText("Set future UK party leadership elections to 96 turns.")).toBeTruthy();
});
