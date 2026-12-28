// @vitest-environment happy-dom
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { afterEach, describe, expect, it, vi } from "vitest";
import type { WarResponseView } from "@/lib/military/queries/warResponse";
import { WorldResponsePanel } from "./WorldResponsePanel";

vi.mock("next/navigation", () => ({ useRouter: () => ({ refresh: vi.fn() }) }));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const sides = [
  { id: "RU", name: "Russia" },
  { id: "UKR", name: "Ukraine" },
];
const base: WarResponseView = {
  conflictId: "war-1",
  rows: [],
  mediations: [],
  actions: {
    countryId: "FR",
    countryName: "France",
    canNegotiate: true,
    canSanction: false,
    belligerents: sides,
    principals: sides,
    refugeFromName: "Ukraine",
  },
};

describe("WorldResponsePanel", () => {
  it("renders nothing when there is nothing to show or do", () => {
    const { container } = render(<WorldResponsePanel view={{ ...base, actions: null }} />);
    expect(container.innerHTML).toBe("");
  });

  it("shows only the roles the viewer's office allows", () => {
    render(<WorldResponsePanel view={base} />);
    expect(screen.getByText("Take in refugees from Ukraine")).toBeTruthy();
    expect(screen.queryByText("Embargo a side")).toBeNull();
  });

  it("sends a signature for the package", async () => {
    const fetchMock = vi.fn(async () => ({ ok: true, json: async () => ({ warResolved: true }) }));
    vi.stubGlobal("fetch", fetchMock);
    render(
      <WorldResponsePanel
        view={{
          ...base,
          actions: null,
          mediations: [
            {
              id: "m1",
              mediatorName: "Turkey",
              summary: "Stop the war",
              terms: ["Fighting stops"],
              sideA: { name: "Russia", signed: true },
              sideB: { name: "Ukraine", signed: false },
              status: "pending",
              rejectedByName: null,
              turnsLeft: 5,
              canAnswer: true,
            },
          ],
        }}
      />
    );
    fireEvent.click(screen.getByText("Sign"));
    await waitFor(() => expect(screen.getByText(/The war is over/)).toBeTruthy());
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/world/diplomacy/mediation",
      expect.objectContaining({ body: JSON.stringify({ mediationId: "m1", action: "accept" }) })
    );
  });
});
