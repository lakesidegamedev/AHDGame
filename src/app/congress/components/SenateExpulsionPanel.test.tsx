// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, expect, it, vi } from "vitest";
import { SenateExpulsionPanel } from "./SenateExpulsionPanel";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
it("offers Senate motions to a seated senator and makes multi-seat targets unavailable", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn().mockResolvedValue({
      ok: true,
      json: async () => ({
        currentTurn: 10,
        canAct: true,
        motions: [],
        senators: [
          { seatId: "one", name: "Adams", state: "CA", senateClass: 1, eligible: true },
          { seatId: "bloc", name: "Bloc", state: "NY", senateClass: 2, eligible: false },
        ],
      }),
    })
  );
  render(<SenateExpulsionPanel />);
  await waitFor(() => expect(screen.getByText("File motion")).toBeTruthy());
  expect(screen.getByText(/two thirds of seated Senate seats/)).toBeTruthy();
  expect((screen.getByRole("option", { name: /Bloc/ }) as HTMLOptionElement).disabled).toBe(true);
});

it("submits the holder and term selected with the seat", async () => {
  const senator = {
    seatId: "seat",
    targetId: "holder",
    targetKind: "npp",
    electedAt: "2026-01-01T00:00:00.000Z",
    name: "Adams",
    state: "CA",
    senateClass: 1,
    eligible: true,
  };
  const fetcher = vi
    .fn()
    .mockImplementation(async (_url, options) =>
      options?.method === "POST"
        ? { ok: true, json: async () => ({ success: true }) }
        : {
            ok: true,
            json: async () => ({ currentTurn: 10, canAct: true, motions: [], senators: [senator] }),
          }
    );
  vi.stubGlobal("fetch", fetcher);
  render(<SenateExpulsionPanel />);
  await waitFor(() => expect(screen.getByText("File motion")).toBeTruthy());
  fireEvent.change(screen.getByLabelText("Senator"), { target: { value: "seat" } });
  fireEvent.change(screen.getByLabelText("Reason"), { target: { value: "A reason for review" } });
  fireEvent.click(screen.getByText("File motion"));
  await waitFor(() =>
    expect(fetcher).toHaveBeenCalledWith(
      "/api/congress/senate-expulsions",
      expect.objectContaining({
        method: "POST",
        body: JSON.stringify({
          action: "file",
          seatId: "seat",
          targetId: "holder",
          targetKind: "npp",
          electedAt: senator.electedAt,
          reason: "A reason for review",
        }),
      })
    )
  );
});
