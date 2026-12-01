/**
 * @vitest-environment happy-dom
 */
import { afterEach, describe, expect, it, vi } from "vitest";
import { fireEvent, render, screen, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import messages from "../../../../../messages/en/parties.json";
import { ToastProvider } from "@/contexts/ToastContext";
import { quoteOrganizationBatch } from "@/lib/parties/rules/repeatedOrganization";
import { BuildOrgPanel } from "./BuildOrgPanel";

afterEach(() => vi.unstubAllGlobals());

function renderPanel(extra?: Partial<React.ComponentProps<typeof BuildOrgPanel>>) {
  return render(
    <NextIntlClientProvider locale="en" messages={messages} timeZone="UTC">
      <ToastProvider>
        <BuildOrgPanel
          countryCode="US"
          stateId="AK"
          partyId="9"
          partyColor="#2563eb"
          ps={100}
          hasPresence
          canBuildOrg
          onSuccess={() => {}}
          {...extra}
        />
      </ToastProvider>
    </NextIntlClientProvider>
  );
}

describe("BuildOrgPanel", () => {
  it("renders the fixed contribution and projected Org share gain", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        if (input.includes("/ps-spend-scope")) {
          return {
            json: async () => ({
              ok: true,
              eligibleScopes: { state: true, national: false },
              statePoolPS: 100,
              nationalPoolPS: 0,
            }),
          };
        }
        // build-org/preview
        return {
          json: async () => ({
            ok: true,
            effectiveCost: 5,
            pressureValue: 0,
            projectedGain: 1.25,
            contributionUnits: 1,
            projectedOrganizationUnits: 21,
            scope: "state",
          }),
        };
      })
    );
    renderPanel();
    await waitFor(() => expect(screen.getByText("This click")).toBeTruthy());
    expect(screen.getByText("Cost")).toBeTruthy();
    expect(screen.getByText("Organization share")).toBeTruthy();
    expect(screen.getByText(/\+1\.25/)).toBeTruthy();
  });

  it("renders per-rival dilution lines from the preview", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        if (input.includes("/ps-spend-scope")) {
          return {
            json: async () => ({
              ok: true,
              eligibleScopes: { state: true, national: false },
              statePoolPS: 100,
              nationalPoolPS: 0,
            }),
          };
        }
        return {
          json: async () => ({
            ok: true,
            effectiveCost: 1,
            pressureValue: 0,
            projectedGain: 0.36,
            contributionUnits: 1,
            projectedOrganizationUnits: 61,
            dilutions: [
              { partyId: "2", loss: 0.17 },
              { partyId: "3", loss: 0.19 },
            ],
            scope: "state",
          }),
        };
      })
    );
    renderPanel();
    await waitFor(() => expect(screen.getByText(/share dilution/i)).toBeTruthy());
    expect(screen.getByText(/−0\.17 Org/)).toBeTruthy();
    expect(screen.getByText(/−0\.19 Org/)).toBeTruthy();
  });

  it("prefers rival party names over Party #id in the dilution list", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        if (input.includes("/ps-spend-scope")) {
          return {
            json: async () => ({
              ok: true,
              eligibleScopes: { state: true, national: false },
              statePoolPS: 100,
              nationalPoolPS: 0,
            }),
          };
        }
        return {
          json: async () => ({
            ok: true,
            effectiveCost: 1,
            pressureValue: 0,
            projectedGain: 0.36,
            contributionUnits: 1,
            projectedOrganizationUnits: 61,
            dilutions: [
              { partyId: "2", loss: 0.17, partyName: "Democratic Party", abbreviation: "DEM" },
              { partyId: "3", loss: 0.19, partyName: "Green Party", abbreviation: "GRN" },
            ],
            scope: "state",
          }),
        };
      })
    );
    renderPanel();
    await waitFor(() => expect(screen.getByText("DEM")).toBeTruthy());
    expect(screen.getByText("GRN")).toBeTruthy();
    expect(screen.queryByText(/Party #2/)).toBeNull();
  });

  it("disables the action when the viewer cannot build org", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ json: async () => ({ ok: false, reason: "auth", message: "no" }) }))
    );
    renderPanel({ canBuildOrg: false });
    await waitFor(() =>
      expect(
        (screen.getByRole("button", { name: "Build organization" }) as HTMLButtonElement).disabled
      ).toBe(true)
    );
  });

  it("shows national PS in the header when the preview spends the national pool", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        if (input.includes("/ps-spend-scope")) {
          return {
            json: async () => ({
              ok: true,
              eligibleScopes: { state: false, national: true },
              statePoolPS: 30,
              nationalPoolPS: 4,
            }),
          };
        }
        return {
          json: async () => ({
            ok: true,
            effectiveCost: 1,
            pressureValue: 0,
            projectedGain: 0.5,
            scope: "national-targeted",
          }),
        };
      })
    );
    renderPanel({ ps: 30 });
    await waitFor(() => expect(screen.getByText("National party PS")).toBeTruthy());
    expect(screen.getByText("4")).toBeTruthy();
    // The national cap is not loaded on this panel, so no "/ cap" suffix is shown.
    expect(screen.queryByText(/^\/ /)).toBeNull();
  });

  // ── Treasury cost (2026-09-02) ──────────────────────────────────────────

  function stubPreview(extra: Record<string, unknown>) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        if (input.includes("/ps-spend-scope")) {
          return {
            json: async () => ({
              ok: true,
              eligibleScopes: { state: true, national: false },
              statePoolPS: 100,
              nationalPoolPS: 0,
            }),
          };
        }
        return {
          json: async () => ({
            ok: true,
            effectiveCost: 2,
            pressureValue: 1,
            projectedGain: 1.25,
            scope: "state",
            ...extra,
          }),
        };
      })
    );
  }

  it("shows the cash price of the next click alongside the PS cost", async () => {
    stubPreview({ cashPrice: 5625, treasuryAvailable: 4_000_000, fundedFraction: 1 });
    renderPanel();

    await waitFor(() => expect(screen.getByText("This click")).toBeTruthy());
    expect(screen.getByText("Estimated funds")).toBeTruthy();
    expect(screen.getByText(/5,625/)).toBeTruthy();
  });

  it("warns when the treasury can only part-fund the click", async () => {
    stubPreview({ cashPrice: 5625, treasuryAvailable: 2000, fundedFraction: 0.355 });
    renderPanel();

    await waitFor(() => expect(screen.getByText("This click")).toBeTruthy());
    expect(screen.getByText(/Partly funded/i)).toBeTruthy();
    expect(screen.getByText(/36%/)).toBeTruthy();
  });

  it("does not warn about funding when the click is fully funded", async () => {
    stubPreview({ cashPrice: 5625, treasuryAvailable: 4_000_000, fundedFraction: 1 });
    renderPanel();

    await waitFor(() => expect(screen.getByText("This click")).toBeTruthy());
    expect(screen.queryByText(/Partly funded/i)).toBeNull();
  });

  // A dual-role officer sees both buttons but the estimate box can only quote
  // one tier. The national pool is billed at twice the state rate, so each
  // button has to carry its own price or the National one charges double what
  // was shown.
  it("prices each pool button separately when the viewer may spend either", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        if (input.includes("/ps-spend-scope")) {
          return {
            json: async () => ({
              ok: true,
              eligibleScopes: { state: true, national: true },
              statePoolPS: 20,
              nationalPoolPS: 150,
            }),
          };
        }
        return {
          json: async () => ({
            ok: true,
            effectiveCost: 1,
            pressureValue: 0,
            projectedGain: 1.25,
            cashPrice: 2813,
            fundedFraction: 1,
            scope: "state",
          }),
        };
      })
    );
    renderPanel();

    const stateButton = await screen.findByRole("button", { name: /\(state PS\)/ });
    const nationalButton = screen.getByRole("button", { name: /\(national PS\)/ });
    // US state 37,500 × 0.075 = 2,813; national 75,000 × 0.075 = 5,625.
    expect(stateButton.getAttribute("title")).toMatch(/\$2,813/);
    expect(nationalButton.getAttribute("title")).toMatch(/\$5,625/);
    expect(await screen.findByText(/State pool: 1 PS and \$2,813/)).toBeTruthy();
  });

  // Price scales with the state's size, so the per-pool button tooltips must
  // carry the multiplier too — they are computed client-side from the preview.
  it("scales both pool button prices by the state's size multiplier", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        if (input.includes("/ps-spend-scope")) {
          return {
            json: async () => ({
              ok: true,
              eligibleScopes: { state: true, national: true },
              statePoolPS: 20,
              nationalPoolPS: 150,
            }),
          };
        }
        return {
          json: async () => ({
            ok: true,
            effectiveCost: 1,
            pressureValue: 0,
            projectedGain: 1.25,
            cashPrice: 5625,
            sizeMultiplier: 2,
            fundedFraction: 1,
            scope: "state",
          }),
        };
      })
    );
    renderPanel();

    const stateButton = await screen.findByRole("button", { name: /\(state PS\)/ });
    const nationalButton = screen.getByRole("button", { name: /\(national PS\)/ });
    // 2x the flat rates: state 2,813 -> 5,625 ; national 5,625 -> 11,250.
    expect(stateButton.getAttribute("title")).toMatch(/\$5,625/);
    expect(nationalButton.getAttribute("title")).toMatch(/\$11,250/);
    expect(screen.getByText(/Larger state: 2\.00× the national average/)).toBeTruthy();
  });

  // ── Pressure-ladder PS gate (2026-09-24, issue #2348) ───────────────────
  // The buttons must gate on the preview's NEXT-click cost (base + pressure
  // ladder), not the base cost alone: after repeated spends the ladder can
  // price the next click above the remaining reserve.

  function stubLadderGate({
    effectiveCost,
    statePoolPS,
    nationalPoolPS,
  }: {
    effectiveCost: number;
    statePoolPS: number;
    nationalPoolPS: number;
  }) {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        if (input.includes("/ps-spend-scope")) {
          return {
            json: async () => ({
              ok: true,
              eligibleScopes: { state: true, national: true },
              statePoolPS,
              nationalPoolPS,
            }),
          };
        }
        return {
          json: async () => ({
            ok: true,
            effectiveCost,
            pressureValue: effectiveCost - 1,
            projectedGain: 0.5,
            scope: "state",
          }),
        };
      })
    );
  }

  it("disables the state button when the ladder cost exceeds the state pool", async () => {
    stubLadderGate({ effectiveCost: 8, statePoolPS: 5, nationalPoolPS: 150 });
    renderPanel({ ps: 5 });

    const stateButton = (await screen.findByRole("button", {
      name: /\(state PS\)/,
    })) as HTMLButtonElement;
    expect(stateButton.disabled).toBe(true);
    expect(stateButton.getAttribute("title")).toMatch(/Need 8 PS.*state party has 5/);
    // The national pool still covers it, so that button stays live.
    const nationalButton = screen.getByRole("button", { name: /\(national PS\)/ });
    expect((nationalButton as HTMLButtonElement).disabled).toBe(false);
  });

  it("disables both pool buttons when neither reserve covers the ladder cost", async () => {
    stubLadderGate({ effectiveCost: 6, statePoolPS: 2, nationalPoolPS: 2 });
    renderPanel({ ps: 2 });

    const stateButton = (await screen.findByRole("button", {
      name: /\(state PS\)/,
    })) as HTMLButtonElement;
    const nationalButton = screen.getByRole("button", { name: /\(national PS\)/ });
    expect(stateButton.disabled).toBe(true);
    expect((nationalButton as HTMLButtonElement).disabled).toBe(true);
    expect(nationalButton.getAttribute("title")).toMatch(/Need 6 PS.*national party has 2/);
  });

  it("keeps the buttons live when the reserve covers the ladder cost", async () => {
    stubLadderGate({ effectiveCost: 3, statePoolPS: 5, nationalPoolPS: 150 });
    renderPanel({ ps: 5 });

    const stateButton = (await screen.findByRole("button", {
      name: /\(state PS\)/,
    })) as HTMLButtonElement;
    expect(stateButton.disabled).toBe(false);
  });

  it("surfaces the treasury refusal message from the preview", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async (input: string) => {
        if (input.includes("/ps-spend-scope")) {
          return {
            json: async () => ({
              ok: true,
              eligibleScopes: { state: true, national: false },
              statePoolPS: 100,
              nationalPoolPS: 0,
            }),
          };
        }
        return {
          json: async () => ({
            ok: false,
            reason: "insufficient-funds",
            message: "This state party cannot afford to organize here.",
          }),
        };
      })
    );
    renderPanel();

    await waitFor(() => expect(screen.getByText(/cannot afford to organize here/i)).toBeTruthy());
  });
});

it("quotes repeated state and national builds separately for dual-role officers", async () => {
  vi.stubGlobal(
    "fetch",
    vi.fn(async (input: string) => ({
      json: async () =>
        input.includes("/ps-spend-scope")
          ? {
              ok: true,
              eligibleScopes: { state: true, national: true },
              statePoolPS: 100,
              nationalPoolPS: 100,
            }
          : {
              ok: true,
              effectiveCost: 1,
              pressureValue: 0,
              projectedGain: 1,
              contributionUnits: 1,
              projectedOrganizationUnits: 21,
              scope: "state",
              sizeMultiplier: 1,
            },
    }))
  );
  renderPanel();
  await screen.findByRole("button", { name: /state PS/ });
  fireEvent.click(screen.getByRole("button", { name: "x5" }));
  for (const scope of ["state", "national-targeted"] as const) {
    const quote = quoteOrganizationBatch({
      countryId: "US",
      scope,
      pressure: 0,
      count: 5,
      sizeMultiplier: 1,
    });
    const label = scope === "state" ? "state" : "national";
    expect(
      screen.getByText(
        `Estimated ${label} batch: ${quote.psCost} PS and $${Math.round(quote.cashPrice).toLocaleString("en-US")}.`
      )
    ).toBeTruthy();
  }
  expect(screen.getByRole("button", { name: "x5" }).getAttribute("aria-pressed")).toBe("true");
});
