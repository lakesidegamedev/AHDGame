/** @vitest-environment happy-dom */
import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { CreateProposalForm } from "./CreateProposalForm";
vi.mock("next-intl", () => ({ useTranslations: () => (key: string) => key }));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
it.each([
  ["uk", "96"],
  ["us", "168"],
])("shows the %s minimum and submits it", async (countryCode, minimum) => {
  const fetchMock = vi.fn().mockResolvedValue({ ok: true, json: async () => ({}) });
  vi.stubGlobal("fetch", fetchMock);
  render(
    <CreateProposalForm
      country={countryCode.toUpperCase()}
      countryCode={countryCode}
      partyId="1"
      isChair
      currentTransactionApprovalMode="single"
      onCreated={vi.fn()}
    />
  );
  fireEvent.click(screen.getByRole("button", { name: "+ New proposal" }));
  fireEvent.click(screen.getByRole("button", { name: "Election duration" }));
  const input = screen.getByRole("spinbutton");
  expect(input.getAttribute("min")).toBe(minimum);
  fireEvent.change(input, { target: { value: minimum } });
  fireEvent.click(screen.getByRole("button", { name: "Submit proposal" }));
  await waitFor(() => expect(fetchMock).toHaveBeenCalled());
  expect(JSON.parse(fetchMock.mock.calls[0][1].body)).toEqual({
    type: "electionDuration",
    durationTurns: Number(minimum),
  });
});
