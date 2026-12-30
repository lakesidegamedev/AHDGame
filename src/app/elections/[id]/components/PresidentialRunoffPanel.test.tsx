/** @vitest-environment happy-dom */
import React from "react";
import { cleanup, render, screen } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import { NextIntlClientProvider } from "next-intl";
import messages from "../../../../../messages/en/elections.json";
import { PresidentialRunoffPanel } from "./PresidentialRunoffPanel";

const candidates = [
  { id: "a", characterName: "First Finalist", partyName: "Red", isYou: true },
  { id: "b", characterName: "Second Finalist", partyName: "Blue" },
];

function panel(votes: Record<string, number>, isEnded = false, onEndorse = vi.fn()) {
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <PresidentialRunoffPanel
        candidates={candidates}
        tally={{ totalVotes: votes }}
        isEnded={isEnded}
        canEndorse={!isEnded}
        onEndorse={onEndorse}
      />
    </NextIntlClientProvider>
  );
  return onEndorse;
}

describe("presidential runoff page", () => {
  afterEach(cleanup);

  it("explains an uncounted runoff instead of showing bare zeros", () => {
    panel({ a: 0, b: 0 });
    expect(screen.getByText("Runoff: live count")).toBeTruthy();
    expect(screen.getByText(/The first count arrives next turn/)).toBeTruthy();
  });

  it("shows who leads, by how much, and each share", () => {
    panel({ a: 600, b: 400 });
    expect(screen.getByText("First Finalist leads by 200 votes.")).toBeTruthy();
    expect(screen.getByText("60.0%")).toBeTruthy();
    expect(screen.getByText("40.0%")).toBeTruthy();
  });

  it("lets a finalist endorse nobody but the opponent", () => {
    const onEndorse = panel({ a: 1, b: 1 });
    const buttons = screen.getAllByRole("button", { name: "Endorse" });
    expect(buttons).toHaveLength(1);
    buttons[0].click();
    expect(onEndorse).toHaveBeenCalledWith("b");
  });

  it("names the winner once the count is final", () => {
    panel({ a: 600, b: 400 }, true);
    expect(screen.getByText("First Finalist wins the runoff.")).toBeTruthy();
    expect(screen.getByText("Runoff result")).toBeTruthy();
  });
});
