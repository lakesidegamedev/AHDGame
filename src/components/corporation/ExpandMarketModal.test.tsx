/**
 * @vitest-environment happy-dom
 */
import {
  cleanup,
  fireEvent,
  render as renderView,
  screen,
  waitFor,
  within,
} from "@testing-library/react";
import type { ComponentProps, ReactElement } from "react";
import { NextIntlClientProvider } from "next-intl";
import messages from "../../../messages/en/corporations.json";
import { afterEach, describe, expect, it, vi } from "vitest";
import ExpandMarketModal from "./ExpandMarketModal";
import { OPERATING_SECTOR_TYPES } from "@/lib/constants/corporations";

const router = vi.hoisted(() => ({ push: vi.fn(), refresh: vi.fn() }));

function render(view: ReactElement) {
  return renderView(
    <NextIntlClientProvider locale="en" messages={messages}>
      {view}
    </NextIntlClientProvider>
  );
}

vi.mock("next/navigation", () => ({ useRouter: () => router }));
vi.mock("@/hooks/useWorldFlags", () => ({
  useWorldFlags: () => ({ preset: "1991-default", eurozoneEnabled: false, loaded: true }),
}));
vi.mock("next/link", () => ({
  default: ({ children, href, ...props }: ComponentProps<"a">) => (
    <a href={href} {...props}>
      {children}
    </a>
  ),
}));
vi.mock("@/contexts/CurrencyContext", () => {
  const fmt = (amount: number) => `$${Math.round(amount).toLocaleString("en-US")}`;
  return {
    useCurrency: () => ({
      formatAmount: fmt,
      formatAmountChip: fmt,
      formatPrice: fmt,
      formatPriceOrder: fmt,
      formatFull: fmt,
      toInternalFrom: (amount: number) => amount,
    }),
  };
});

const marketResponse = {
  suggestions: [
    {
      stateId: "CA",
      stateName: "California",
      countryId: "US",
      canAfford: true,
      ownedSectorId: null,
      competitors: [],
      totalCompetitorRevenue: 0,
      starterBuildCostAnchor: 1_100,
      foundingTotalAnchor: 1_600,
      entry: { canEnter: true, reason: null, message: null },
      roomToBuildUnits: 543_000,
      roomScope: "state",
      labour: {
        jobseekers: 71_765,
        labourForce: 1_813_167,
        labourDemand: 1_500_000,
        tightness: 0.9,
      },
    },
  ],
  availableCountries: ["US"],
  liquidCapitalLocal: 25_400,
  liquidCapital: 25_400,
  liquidCurrencyCode: "USD",
  plantsMode: true,
  starterUnits: 60,
  foundingFeeAnchor: 500,
  foundingBuildTurns: 24,
  starterWorkers: 1_150,
};

function suggestionReply() {
  return Promise.resolve({
    ok: true,
    json: async () => marketResponse,
  } as Response);
}

describe("ExpandMarketModal plants market finder", () => {
  afterEach(() => {
    cleanup();
    vi.restoreAllMocks();
    vi.unstubAllGlobals();
  });

  it("opens on ranked new markets and offers every sector type with primary/secondary first", async () => {
    const fetchMock = vi.fn(suggestionReply);
    vi.stubGlobal("fetch", fetchMock);

    render(
      <ExpandMarketModal
        corpId="corp-1"
        primaryType="agriculture"
        secondaryType="retail"
        liquidCapital={25_400}
        plantsMode
        onClose={() => undefined}
      />
    );

    expect(screen.getByText("Build a new sector")).toBeTruthy();
    expect(screen.queryByText("Back to sector type selection")).toBeNull();

    await screen.findAllByText("California");
    expect(fetchMock).toHaveBeenCalledWith(
      expect.stringContaining("sectorType=agriculture&mode=unowned&ownership=unowned"),
      expect.objectContaining({ signal: expect.anything() })
    );
    const sectorTypeSelect = screen.getByLabelText("Sector type") as HTMLSelectElement;
    expect(sectorTypeSelect.value).toBe("agriculture");
    // #310 ("allow building in any sector type") made the plants picker list EVERY sector type
    // (primary/secondary badged first, others tagged with their margin penalty), not just the
    // two on-type ones. Query through testing-library (a real array) rather than touching
    // `select.options` — happy-dom's live HTMLCollection proxy throws "Cannot convert a Symbol
    // value to a number" on access under 20.10.2. (#310 left this assertion stale, past a red verify.)
    const optionEls = within(sectorTypeSelect).getAllByRole("option");
    expect(optionEls).toHaveLength(OPERATING_SECTOR_TYPES.length);
    expect(optionEls.map((option) => option.textContent)).toContain("Retail (secondary)");
    expect(screen.getByText("Room to build")).toBeTruthy();
    // Room is counted in farms (1,500 units each under 25x quantum), with the units on hover.
    expect(screen.getByText("362")).toBeTruthy();
    expect(screen.getByText("362").getAttribute("title")).toBe("543k units/day of unmet demand");
    expect(screen.getAllByText("Can enter now").length).toBeGreaterThan(0);
    expect(
      screen.getByText(
        "Ranks affordable markets by unmet demand for all outputs, then by lower entry cost. Demand shared across states can overlap."
      )
    ).toBeTruthy();
    expect(screen.getByText(/Room to build: about 362 farms/)).toBeTruthy();
    expect(screen.queryByText(/units\/day open/)).toBeNull();
    expect(screen.getByText("Best fit")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Sector type"), { target: { value: "retail" } });
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(
        expect.stringContaining("sectorType=retail"),
        expect.objectContaining({ signal: expect.anything() })
      )
    );
  });

  it("reviews the selected market and sends its sector type to founding", async () => {
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(suggestionReply)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          strategies: [{ id: "special", name: "Special", description: "", locked: false }],
          starterUnits: 60,
          starterBuildLocal: 1100,
          entryFeeLocal: 500,
          totalCostLocal: 1600,
          buildTurns: 24,
          affordable: true,
        }),
      })
      .mockResolvedValueOnce({ ok: true, json: async () => ({ sectorId: "sector-9" }) });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <ExpandMarketModal
        corpId="corp-1"
        primaryType="agriculture"
        secondaryType="retail"
        liquidCapital={25_400}
        plantsMode
        onClose={() => undefined}
      />
    );

    await screen.findByText("Best fit");
    fireEvent.click(screen.getByRole("button", { name: "Review farm" }));
    expect(await screen.findByText("Review California")).toBeTruthy();

    await screen.findByRole("option", { name: "Special" });
    await waitFor(() =>
      expect((screen.getByRole("button", { name: "Build it" }) as HTMLButtonElement).disabled).toBe(
        false
      )
    );
    fireEvent.click(screen.getByRole("button", { name: "Build it" }));
    await waitFor(() => expect(fetchMock).toHaveBeenCalledTimes(3));
    expect(fetchMock.mock.calls[2][0]).toBe("/api/corporations/corp-1/sectors");
    expect(JSON.parse(fetchMock.mock.calls[2][1].body as string)).toEqual({
      stateId: "CA",
      sectorType: "agriculture",
      maximumCostLocal: 1600,
    });
    expect(router.push).toHaveBeenCalledWith("/corporation/corp-1/sector/sector-9");
  });

  it("shows the jobs the first facility creates and the workers the state can hire", async () => {
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(suggestionReply)
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          strategies: [],
          starterUnits: 60,
          starterBuildLocal: 1100,
          entryFeeLocal: 500,
          totalCostLocal: 1600,
          buildTurns: 24,
          affordable: true,
          // A heavier method than the envelope default: the strategy quote
          // refines the crew figure.
          starterWorkers: 940,
        }),
      });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <ExpandMarketModal
        corpId="corp-1"
        primaryType="agriculture"
        secondaryType="retail"
        liquidCapital={25_400}
        plantsMode
        onClose={() => undefined}
      />
    );

    await screen.findByText("Best fit");
    fireEvent.click(screen.getByRole("button", { name: "Review farm" }));
    expect(await screen.findByText("Jobs and workers")).toBeTruthy();
    // The strategy quote's crew wins over the envelope figure.
    expect(await screen.findByText("940")).toBeTruthy();
    expect(screen.getByText("New jobs at full staffing")).toBeTruthy();
    expect(screen.getByText("Jobseekers in California")).toBeTruthy();
    expect(screen.getByText("72k")).toBeTruthy();
    expect(screen.getByText("Jobs employers in California want")).toBeTruthy();
    expect(screen.getByText("1.5M")).toBeTruthy();
    expect(
      screen.getByText("There are more jobseekers in California than the new farm needs.")
    ).toBeTruthy();
  });

  it("warns when the state's employers already want more workers than it has", async () => {
    const tightResponse = {
      ...marketResponse,
      suggestions: [
        {
          ...marketResponse.suggestions[0],
          labour: {
            jobseekers: 9_000,
            labourForce: 1_800_000,
            labourDemand: 2_400_000,
            tightness: 1.4,
          },
        },
      ],
    };
    const fetchMock = vi
      .fn()
      .mockImplementationOnce(() =>
        Promise.resolve({ ok: true, json: async () => tightResponse } as Response)
      )
      .mockResolvedValueOnce({
        ok: true,
        json: async () => ({
          strategies: [],
          starterUnits: 60,
          starterBuildLocal: 1100,
          entryFeeLocal: 500,
          totalCostLocal: 1600,
          buildTurns: 24,
          affordable: true,
        }),
      });
    vi.stubGlobal("fetch", fetchMock);

    render(
      <ExpandMarketModal
        corpId="corp-1"
        primaryType="agriculture"
        secondaryType="retail"
        liquidCapital={25_400}
        plantsMode
        onClose={() => undefined}
      />
    );

    await screen.findByText("Best fit");
    fireEvent.click(screen.getByRole("button", { name: "Review farm" }));
    // No crew in the strategy quote reply: the envelope figure stands.
    expect(await screen.findByText("1,150")).toBeTruthy();
    expect(
      screen.getByText(
        "Employers in California already want more workers than the state has. These jobs fill only partly at first, and your pay relative to other employers decides your share."
      )
    ).toBeTruthy();
  });

  it("quotes the selected strategy and submits its price limit", async () => {
    const fetchMock = vi.fn(async (url: string, init?: RequestInit) => {
      if (url.includes("expand-suggestions")) return suggestionReply();
      const body = JSON.parse(String(init?.body));
      if (body.preview)
        return {
          ok: true,
          json: async () => ({
            strategies: [
              { id: "special", name: "Special", description: "", locked: false },
              {
                id: "locked",
                name: "Locked",
                description: "",
                locked: true,
                reason: "Research required",
              },
            ],
            starterUnits: 1,
            starterBuildLocal: 2000,
            entryFeeLocal: 500,
            totalCostLocal: 2500,
            buildTurns: 24,
            affordable: true,
          }),
        };
      return { ok: true, json: async () => ({ sectorId: "sector-9" }) };
    });
    vi.stubGlobal("fetch", fetchMock);
    render(
      <ExpandMarketModal
        corpId="corp-1"
        primaryType="agriculture"
        liquidCapital={25400}
        plantsMode
        onClose={() => undefined}
      />
    );
    await screen.findByText("Best fit");
    fireEvent.click(screen.getByRole("button", { name: "Review farm" }));
    const option = await screen.findByRole("option", { name: "Special" });
    expect(option).toBeTruthy();
    expect((screen.getByRole("option", { name: /Locked/ }) as HTMLOptionElement).disabled).toBe(
      true
    );
    fireEvent.change(screen.getByLabelText("Operating strategy"), { target: { value: "special" } });
    await waitFor(() =>
      expect(
        fetchMock.mock.calls.some(
          ([, init]) => init?.body && JSON.parse(String(init.body)).strategyId === "special"
        )
      ).toBe(true)
    );
    await waitFor(() =>
      expect((screen.getByRole("button", { name: "Build it" }) as HTMLButtonElement).disabled).toBe(
        false
      )
    );
    fireEvent.click(screen.getByRole("button", { name: "Build it" }));
    await waitFor(() =>
      expect(router.push).toHaveBeenCalledWith("/corporation/corp-1/sector/sector-9")
    );
    const finalBody = JSON.parse(String(fetchMock.mock.calls.at(-1)?.[1]?.body));
    expect(finalBody).toMatchObject({
      stateId: "CA",
      strategyId: "special",
      maximumCostLocal: 2500,
    });
  });

  it("leaves a zero-room market unselected and offers manual review", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve({
          ok: true,
          json: async () => ({
            ...marketResponse,
            suggestions: [{ ...marketResponse.suggestions[0], roomToBuildUnits: 0 }],
          }),
        } as Response)
      )
    );

    render(
      <ExpandMarketModal
        corpId="corp-1"
        primaryType="agriculture"
        secondaryType="retail"
        liquidCapital={25_400}
        plantsMode
        onClose={() => undefined}
      />
    );

    await screen.findByText("Other locations");
    expect(screen.queryByRole("button", { name: "Review farm" })).toBeNull();
    expect(screen.getByText("California").closest("button")?.getAttribute("aria-pressed")).toBe(
      "false"
    );
    expect(screen.queryByText("Best fit")).toBeNull();
  });

  it.each([null, 59])("does not preselect incomplete demand of %s units", async (room) => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({
          ...marketResponse,
          suggestions: [{ ...marketResponse.suggestions[0], roomToBuildUnits: room }],
        }),
      }))
    );
    render(
      <ExpandMarketModal
        corpId="corp-1"
        primaryType="agriculture"
        liquidCapital={25_400}
        plantsMode
        onClose={() => undefined}
      />
    );
    await screen.findByText("Other locations");
    expect(screen.queryByText("Best fit")).toBeNull();
    expect(screen.queryByRole("button", { name: "Review farm" })).toBeNull();
  });

  it("does not add the no-room note when the market has room", async () => {
    vi.stubGlobal("fetch", vi.fn(suggestionReply));

    render(
      <ExpandMarketModal
        corpId="corp-1"
        primaryType="agriculture"
        secondaryType="retail"
        liquidCapital={25_400}
        plantsMode
        onClose={() => undefined}
      />
    );

    await screen.findByText("Best fit");
    expect(screen.queryByText(/Do not build here for sales/i)).toBeNull();
  });
  it("hides the split action and warning for a fully captured market", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: true,
        json: async () => ({ ...marketResponse, plantsMode: false }),
      }))
    );
    render(
      <ExpandMarketModal
        corpId="corp-1"
        primaryType="retail"
        initialSectorType="retail"
        liquidCapital={25_400}
        onClose={() => undefined}
      />
    );
    await screen.findByText("California");
    expect(screen.queryByRole("link", { name: "View state economy to split" })).toBeNull();
    expect(screen.queryByText(/You cannot split here currently/)).toBeNull();
  });
  it("shows one country-shared demand estimate while keeping state selection", async () => {
    const fetchMock = vi.fn(() =>
      Promise.resolve({
        ok: true,
        json: async () => ({
          ...marketResponse,
          countrySharedDemand: true,
          countryDemandEstimates: [{ countryId: "US", roomToBuildUnits: 543_000 }],
          suggestions: [
            { ...marketResponse.suggestions[0], roomToBuildUnits: undefined, roomScope: "country" },
            {
              ...marketResponse.suggestions[0],
              stateId: "NY",
              stateName: "New York",
              roomToBuildUnits: undefined,
              roomScope: "country",
              foundingTotalAnchor: 1_800,
            },
          ],
        }),
      } as Response)
    );
    vi.stubGlobal("fetch", fetchMock);

    render(
      <ExpandMarketModal
        corpId="corp-1"
        primaryType="agriculture"
        liquidCapital={25_400}
        plantsMode
        onClose={() => undefined}
      />
    );

    await screen.findByText("New York");
    expect(screen.getAllByText("362")).toHaveLength(1);
    expect(screen.getByText(/new farms, shared across/)).toBeTruthy();
    expect(screen.getByText("shared above")).toBeTruthy();

    const newYorkRow = screen.getAllByRole("button", { name: /New York/ })[0];
    fireEvent.click(newYorkRow);
    expect(newYorkRow.getAttribute("aria-pressed")).toBe("true");
  });

  it("keeps per-state estimates for state-scoped or mixed output", async () => {
    vi.stubGlobal("fetch", vi.fn(suggestionReply));

    render(
      <ExpandMarketModal
        corpId="corp-1"
        primaryType="agriculture"
        liquidCapital={25_400}
        plantsMode
        onClose={() => undefined}
      />
    );

    await screen.findByText("362");
    expect(screen.queryByText(/new farms, shared across/)).toBeNull();
  });

  it("groups markets by whether they can be entered now and explains the refusal", async () => {
    const pausedMessage =
      "New Retail sectors are paused while consumer demand is rebalanced (40 turns remaining).";
    const fetchMock = vi.fn(() =>
      Promise.resolve({
        ok: true,
        json: async () => ({
          ...marketResponse,
          suggestions: [
            marketResponse.suggestions[0],
            {
              ...marketResponse.suggestions[0],
              stateId: "NY",
              stateName: "New York",
              canAfford: true,
              entry: { canEnter: false, reason: "retail_paused", message: pausedMessage },
            },
          ],
        }),
      } as Response)
    );
    vi.stubGlobal("fetch", fetchMock);

    render(
      <ExpandMarketModal
        corpId="corp-1"
        primaryType="agriculture"
        liquidCapital={25_400}
        plantsMode
        onClose={() => undefined}
      />
    );

    await screen.findByText("New York");
    expect(screen.getAllByText("Can enter now").length).toBeGreaterThan(0);
    expect(screen.getByText("Not available now")).toBeTruthy();
    expect(screen.getByText("Retail paused")).toBeTruthy();

    const newYorkRow = screen.getAllByRole("button", { name: /New York/ })[0];
    fireEvent.click(newYorkRow);
    expect(newYorkRow.getAttribute("aria-pressed")).toBe("true");
    fireEvent.click(screen.getByRole("button", { name: "Review farm" }));
    await screen.findByText("Review New York");
    const buildButton = screen.getByRole("button", { name: "Build it" }) as HTMLButtonElement;
    expect(buildButton.disabled).toBe(true);
    expect(screen.getAllByText(pausedMessage).length).toBeGreaterThan(0);
    fireEvent.click(buildButton);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("opens a deep-linked market directly without requesting the global ranking", async () => {
    const fetchMock = vi.fn(async (url: string) => ({
      ok: true,
      json: async () =>
        url.includes("expand-suggestions")
          ? {
              ...marketResponse,
              suggestions: [
                { ...marketResponse.suggestions[0], stateId: "NY", stateName: "New York" },
              ],
            }
          : { affordable: true },
    }));
    vi.stubGlobal("fetch", fetchMock);

    render(
      <ExpandMarketModal
        corpId="corp-1"
        primaryType="agriculture"
        liquidCapital={25_400}
        plantsMode
        initialStateId="NY"
        onClose={() => undefined}
      />
    );

    expect(await screen.findByText("Review New York")).toBeTruthy();
    const requests = fetchMock.mock.calls
      .map(([url]) => url)
      .filter((url) => url.includes("expand-suggestions"));
    expect(requests).toHaveLength(1);
    expect(requests[0]).toContain("onlyState=NY");
  });

  it("looks up a chosen state while rankings are still loading", async () => {
    const fetchMock = vi.fn(async (url: string) => {
      if (url.includes("ownership=unowned")) return new Promise(() => {});
      return {
        ok: true,
        json: async () =>
          url.includes("/api/game/states")
            ? [{ _id: "OH", name: "Ohio", countryId: "US" }]
            : url.includes("onlyState=OH")
              ? {
                  ...marketResponse,
                  suggestions: [
                    { ...marketResponse.suggestions[0], stateId: "OH", stateName: "Ohio" },
                  ],
                }
              : { affordable: true },
      };
    });
    vi.stubGlobal("fetch", fetchMock);
    render(
      <ExpandMarketModal
        corpId="corp-1"
        primaryType="agriculture"
        liquidCapital={25_400}
        plantsMode
        onClose={() => undefined}
      />
    );

    const search = screen.getByRole("searchbox", { name: "Find a state or region" });
    fireEvent.focus(search);
    fireEvent.change(search, { target: { value: "Ohio" } });
    fireEvent.click(await screen.findByRole("button", { name: "Ohio US" }));
    expect(await screen.findByText("Review Ohio")).toBeTruthy();
  });

  it("shows room to build and no unowned revenue figure", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(() =>
        Promise.resolve({
          ok: true,
          json: async () => ({
            ...marketResponse,
            suggestions: [{ ...marketResponse.suggestions[0], roomToBuildUnits: 0 }],
          }),
        } as Response)
      )
    );

    render(
      <ExpandMarketModal
        corpId="corp-1"
        primaryType="agriculture"
        liquidCapital={25_400}
        plantsMode
        onClose={() => undefined}
      />
    );

    fireEvent.click(await screen.findByText("California"));
    await screen.findByText(/Room to build: none right now/);
    expect(screen.queryByText("Best fit")).toBeNull();
    // Company cash is the company's own figure, not an anchor round trip.
    expect(screen.getByText(/\$25,400 company cash/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Review farm" }));
    await screen.findByText(/Review California/);
    expect(screen.queryByText(/legacy revenue/i)).toBeNull();
  });
});
