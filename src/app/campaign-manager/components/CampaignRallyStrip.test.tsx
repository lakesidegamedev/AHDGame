// @vitest-environment happy-dom
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { CampaignRallyStrip } from "./CampaignRallyStrip";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
});

describe("CampaignRallyStrip", () => {
  it("loads rally quote and executes a rally with live feedback", async () => {
    const fetchMock = vi.spyOn(globalThis, "fetch").mockImplementation(async (_url, init) => {
      if (init?.method === "POST") {
        return new Response(
          JSON.stringify({
            success: true,
            backfired: false,
            support: 64,
            dripTotal: 6,
            message: "Rally energized voters (+4 Support now, +6 over 3 turns).",
          }),
          { status: 200, headers: { "Content-Type": "application/json" } }
        );
      }
      return new Response(
        JSON.stringify({
          rallyQuote: {
            actionCost: 8,
            fundsCostLocal: 125000,
            currencyCode: "USD",
            backfireChancePct: 22,
            fatigueStreak: 1,
            alreadyRalliedThisTurn: false,
            regionLabel: "California",
            support: 60,
            pendingSupportDrip: 2.5,
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      );
    });

    const onActed = vi.fn();
    render(
      <CampaignRallyStrip electionId="elec-1" stage="general" version={0} onActed={onActed} />
    );

    await waitFor(() => {
      expect(screen.getByText("Campaign Support 60/100")).toBeTruthy();
    });
    expect(document.body.textContent).toContain("+2.5 queued");
    expect(document.body.textContent).toContain("8 AP");
    expect(document.body.textContent).toContain("22% backfire risk");
    expect(document.body.textContent).toContain("1 recent");

    fireEvent.click(screen.getByRole("button", { name: "Hold Rally" }));

    await waitFor(() => {
      expect(screen.getByRole("status").textContent).toContain("Rally energized voters");
    });
    expect(screen.getByRole("button", { name: "Rallied this turn" }).hasAttribute("disabled")).toBe(
      true
    );
    expect(onActed).toHaveBeenCalledTimes(1);
    expect(fetchMock).toHaveBeenCalledWith(
      "/api/elections/elec-1/campaigns",
      expect.objectContaining({ method: "POST" })
    );
  });

  it("shows primary momentum points when stage is primary", async () => {
    vi.spyOn(globalThis, "fetch").mockResolvedValue(
      new Response(
        JSON.stringify({
          rallyQuote: {
            actionCost: 6,
            fundsCostLocal: 50000,
            currencyCode: "USD",
            backfireChancePct: 14,
            fatigueStreak: 0,
            alreadyRalliedThisTurn: false,
            regionLabel: "Ohio",
            support: 75,
            pendingSupportDrip: 0,
          },
        }),
        { status: 200, headers: { "Content-Type": "application/json" } }
      )
    );

    render(<CampaignRallyStrip electionId="elec-2" stage="primary" compact />);

    await waitFor(() => {
      expect(screen.getByText("Campaign Support 75/100")).toBeTruthy();
    });
    expect(document.body.textContent).toContain("+5.0 primary pts");
  });
});
