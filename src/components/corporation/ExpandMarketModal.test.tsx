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
import { Profiler } from "react";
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
      expect.stringContaining("sectorType=agriculture&mode=unowned&ownership=unowned")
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
    // Room is counted in farms (60 units each), with the units on hover.
    expect(screen.getByText("9,050")).toBeTruthy();
    expect(screen.getByText("9,050").getAttribute("title")).toBe("543k units/day of unmet demand");
    expect(screen.getAllByText("Can enter now").length).toBeGreaterThan(0);
    expect(
      screen.getByText(
        "Some demand is local to each state. Other demand is shared across reachable markets in the same country, so state estimates can overlap. These estimates are not a sales guarantee."
      )
    ).toBeTruthy();
    expect(screen.getByText(/Room to build: about 9,050 farms/)).toBeTruthy();
    expect(screen.queryByText(/units\/day open/)).toBeNull();
    expect(screen.getByText("Best fit")).toBeTruthy();

    fireEvent.change(screen.getByLabelText("Sector type"), { target: { value: "retail" } });
    await waitFor(() =>
      expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining("sectorType=retail"))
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
    expect(router.push).toHaveBeenCalledWith("/corporation/corp-1/sector/sector-9?build=1");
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
      expect(router.push).toHaveBeenCalledWith("/corporation/corp-1/sector/sector-9?build=1")
    );
    const finalBody = JSON.parse(String(fetchMock.mock.calls.at(-1)?.[1]?.body));
    expect(finalBody).toMatchObject({
      stateId: "CA",
      strategyId: "special",
      maximumCostLocal: 2500,
    });
  });

  it("says do not build here for sales on a zero-room market and never calls it best fit", async () => {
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

    expect(await screen.findByText(/Do not build here for sales/i)).toBeTruthy();
    expect(screen.queryByText("Best fit")).toBeNull();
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
    expect(screen.getAllByText("9,050")).toHaveLength(1);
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

    await screen.findByText("9,050");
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

  it.each([
    ["NY", "New York"],
    ["missing", "California"],
  ])(
    "selects deep-linked state %s once and resets for a new sector type",
    async (stateId, name) => {
      const renderedSelections: string[] = [];
      const fetchMock = vi
        .fn()
        .mockResolvedValueOnce({
          ok: true,
          json: async () => ({
            ...marketResponse,
            suggestions: [
              marketResponse.suggestions[0],
              { ...marketResponse.suggestions[0], stateId: "NY", stateName: "New York" },
            ],
          }),
        })
        .mockImplementation(suggestionReply);
      vi.stubGlobal("fetch", fetchMock);

      render(
        <Profiler
          id="market-selection"
          onRender={() => {
            const selected = screen.queryByRole("button", { pressed: true });
            if (selected) renderedSelections.push(selected.textContent ?? "");
          }}
        >
          <ExpandMarketModal
            corpId="corp-1"
            primaryType="agriculture"
            liquidCapital={25_400}
            plantsMode
            initialStateId={stateId}
            onClose={() => undefined}
          />
        </Profiler>
      );

      await screen.findAllByText("New York");
      // The linked market must already be selected when the fetched rows first
      // appear, before any passive effect could reset a player's next click.
      expect(renderedSelections[0]).toContain(name);
      expect(fetchMock).toHaveBeenCalledWith(expect.stringContaining(`&state=${stateId}`));
      expect(
        screen.getAllByRole("button", { name: new RegExp(name) })[0].getAttribute("aria-pressed")
      ).toBe("true");
      fireEvent.click(screen.getByRole("button", { name: "Review farm" }));
      expect(await screen.findByText(`Review ${name}`)).toBeTruthy();

      fireEvent.click(screen.getByRole("button", { name: "Back to markets" }));
      fireEvent.change(screen.getByLabelText("Sector type"), { target: { value: "retail" } });
      await waitFor(() => expect(screen.queryByText("New York")).toBeNull());
      expect(
        screen.getAllByRole("button", { name: /California/ })[0].getAttribute("aria-pressed")
      ).toBe("true");
      fireEvent.click(screen.getByRole("button", { name: "Review store" }));
      expect(await screen.findByText("Review California")).toBeTruthy();
      expect(
        fetchMock.mock.calls.filter((call) => String(call[0]).includes("expand-suggestions"))
      ).toHaveLength(2);
    }
  );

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

    await screen.findByText(/Room to build: none right now/);
    expect(screen.queryByText("Best fit")).toBeNull();
    // Company cash is the company's own figure, not an anchor round trip.
    expect(screen.getByText(/\$25,400 company cash/)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Review farm" }));
    await screen.findByText(/Review California/);
    expect(screen.queryByText(/legacy revenue/i)).toBeNull();
  });
});
