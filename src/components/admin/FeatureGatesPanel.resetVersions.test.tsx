/** @vitest-environment happy-dom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { FeatureGatesPanel } from "./FeatureGatesPanel";

afterEach(() => vi.restoreAllMocks());

describe("reset system controls", () => {
  it("distinguishes the running version from the next-reset selection", async () => {
    const state = {
      booleans: {},
      nppAutonomyLevel: "off",
      nppForeignPolicyMode: "off",
      nppForeignPolicyStage: "votes",
      nppEntryViabilityMode: "off",
      resetSystemVersions: {
        metrics: "v1",
        legislation: "v1",
        cabinet: "v1",
        demographics: "v1",
      },
      resetSystemSelections: {
        metrics: "v2",
        legislation: "v1",
        cabinet: "v1",
        demographics: "v1",
      },
      resetV2Ready: {
        metrics: true,
        legislation: false,
        cabinet: false,
        demographics: true,
      },
      resetV2Seeded: {
        metrics: false,
        legislation: false,
        cabinet: false,
        demographics: false,
      },
    };
    global.fetch = vi.fn((url: string) =>
      Promise.resolve(
        new Response(JSON.stringify(url === "/api/admin/feature-gates" ? state : {}), {
          status: 200,
          headers: { "content-type": "application/json" },
        })
      )
    ) as typeof fetch;
    render(<FeatureGatesPanel />);
    const section = await screen.findByLabelText("Reset-era system versions");
    await waitFor(() =>
      expect(
        within(section).getByText(
          "Next reset: v2. Changing this selection does not switch the running world."
        )
      ).toBeTruthy()
    );
    expect(within(section).getAllByText("v1 live")).toHaveLength(4);
    expect(within(section).getByText("Demographics")).toBeTruthy();
    const metrics = within(section).getByText("Metrics").closest("div.rounded-lg");
    expect(metrics).toBeTruthy();
    expect(metrics!.querySelector("button.bg-primary")?.textContent).toBe("v2");
  });

  it("exposes the Retail V2 toggle on the Admin dashboard and PATCHes /api/admin/config/market", async () => {
    const state = {
      booleans: {},
      nppAutonomyLevel: "off",
      nppForeignPolicyMode: "off",
      nppForeignPolicyStage: "votes",
      nppEntryViabilityMode: "off",
      resetSystemVersions: {
        metrics: "v1",
        legislation: "v1",
        cabinet: "v1",
        demographics: "v1",
      },
      resetSystemSelections: {
        metrics: "v1",
        legislation: "v1",
        cabinet: "v1",
        demographics: "v1",
      },
      resetV2Ready: {
        metrics: false,
        legislation: false,
        cabinet: false,
        demographics: false,
      },
      resetV2Seeded: {
        metrics: false,
        legislation: false,
        cabinet: false,
        demographics: false,
      },
    };
    const fetchMock = vi.fn((url: string, init?: RequestInit) => {
      if (url === "/api/admin/feature-gates") {
        return Promise.resolve(
          new Response(JSON.stringify(state), {
            status: 200,
            headers: { "content-type": "application/json" },
          })
        );
      }
      if (url === "/api/admin/config/market" && init?.method === "PATCH") {
        return Promise.resolve(
          new Response(JSON.stringify({ ok: true }), {
            status: 200,
            headers: { "content-type": "application/json" },
          })
        );
      }
      return Promise.resolve(
        new Response(JSON.stringify({ retailV2Enabled: false }), {
          status: 200,
          headers: { "content-type": "application/json" },
        })
      );
    });
    global.fetch = fetchMock as typeof fetch;

    render(<FeatureGatesPanel />);
    const heading = await screen.findByText("Retail V2");
    const card = heading.closest("div.rounded-lg") as HTMLElement;
    expect(card).toBeTruthy();
    expect(within(card).getByText("Off")).toBeTruthy();

    fireEvent.click(within(card).getByRole("button", { name: "Enable" }));

    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        "/api/admin/config/market",
        expect.objectContaining({
          method: "PATCH",
          body: JSON.stringify({ retailV2Enabled: true }),
        })
      )
    );
    expect(await within(card).findByText("On")).toBeTruthy();
    expect(within(card).getByRole("button", { name: "Disable" })).toBeTruthy();
  });
});
