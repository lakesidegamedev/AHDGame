/** @vitest-environment happy-dom */
import { render, screen } from "@testing-library/react";
import { expect, it, vi } from "vitest";
import { SpeakerSection } from "./SpeakerSection";

vi.mock("@/contexts/useGameClock", () => ({ useGameClock: () => ({}) }));

it("explains when voters rejected the field after the election closes", () => {
  render(
    <SpeakerSection
      data={{ currentSpeaker: null, election: { status: "closed", outcome: "rejected" } } as never}
      leadersAdmin={false}
      declaring={false}
      countryId="US"
      onDeclare={vi.fn()}
      onWithdraw={vi.fn()}
      onVote={vi.fn()}
      onStartElection={vi.fn()}
      onForceEnd={vi.fn()}
      onReset={vi.fn()}
      onFileVacate={vi.fn()}
      onVacateVote={vi.fn()}
    />
  );
  expect(
    screen.getByText("Voters chose no acceptable candidate. No Speaker was elected.")
  ).toBeDefined();
});
