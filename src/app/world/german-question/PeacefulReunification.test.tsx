// @vitest-environment happy-dom
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { PeacefulReunification } from "./PeacefulReunification";
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
it("lets a German player approve the specific visible proposal", async () => {
  const proposal = {
    id: "0123456789abcdef01234567",
    status: "consenting",
    approvals: { DE: true, DD: false },
    window: null,
    result: null,
  };
  const fetchMock = vi
    .fn()
    .mockResolvedValue({ ok: true, json: async () => ({ countryId: "DD", proposal }) });
  vi.stubGlobal("fetch", fetchMock);
  render(<PeacefulReunification countryId="DD" />);
  fireEvent.click(await screen.findByRole("button", { name: "Approve referendum" }));
  await waitFor(() =>
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/world/german-question?view=peaceful-reunification",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({ action: "consent", countryId: "DD", proposalId: proposal.id }),
      })
    )
  );
});
it("shows both electorates and campaigns only in the player's country", async () => {
  const proposal = {
    id: "0123456789abcdef01234567",
    status: "campaigning",
    approvals: { DE: true, DD: true },
    window: { opensTurn: 10, closesTurn: 58, westYes: 51, eastYes: 48 },
    result: null,
  };
  const fetchMock = vi
    .fn()
    .mockResolvedValue({ ok: true, json: async () => ({ countryId: "DE", proposal }) });
  vi.stubGlobal("fetch", fetchMock);
  render(<PeacefulReunification countryId="DE" />);
  fireEvent.click(await screen.findByRole("button", { name: "Campaign yes" }));
  await waitFor(() =>
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/world/german-question?view=peaceful-reunification",
      expect.objectContaining({ method: "POST", body: expect.stringContaining('"countryId":"DE"') })
    )
  );
  expect(screen.getByText(/West 51.0%; East 48.0%/)).toBeTruthy();
});
