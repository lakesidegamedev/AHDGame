// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { StatePartyInfluencePanel } from "./StatePartyInfluencePanel";
vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));
vi.mock("next/navigation", () => ({ useSearchParams: () => new URLSearchParams() }));
vi.mock("@/contexts/ToastContext", () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock("@/components/influence/NppRosterPanel", () => ({ NppRosterPanel: () => null }));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
it("submits the selected local politician, election, candidate and opposition", async () => {
  const data = {
    partyId: "1",
    partyName: "Party",
    stateId: "TX",
    treasury: 100,
    politicalStrength: 1,
    nppActionPoints: 5,
    nppActionPointCap: 10,
    nppActionPointRegen: 1,
    actions: [],
    npps: [{ id: "npp", name: "Roe" }],
    canRequestElectionPositions: true,
    electionRaces: [{ id: "race", name: "Senate", candidates: [{ id: "candidate", name: "Lee" }] }],
  };
  const fetchMock = vi.fn().mockImplementation((_url, options) =>
    Promise.resolve({
      ok: true,
      json: async () => (options?.method === "POST" ? { success: true, message: "Done" } : data),
    })
  );
  vi.stubGlobal("fetch", fetchMock);
  render(
    <StatePartyInfluencePanel
      countryId="US"
      stateId="TX"
      stateName="Texas"
      partyId="1"
      partyColor="#123456"
    />
  );
  await screen.findByText("title");
  fireEvent.change(screen.getByLabelText("npp"), { target: { value: "npp" } });
  fireEvent.change(screen.getByLabelText("race"), { target: { value: "race" } });
  fireEvent.change(screen.getByLabelText("candidate"), { target: { value: "candidate" } });
  fireEvent.change(screen.getByLabelText("stance"), { target: { value: "oppose_candidate" } });
  fireEvent.click(screen.getByText("request"));
  await waitFor(() =>
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining("/influence"),
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          nppId: "npp",
          influenceType: "oppose_candidate",
          context: { electionId: "race", candidateId: "candidate" },
        }),
      })
    )
  );
});
