/** @vitest-environment happy-dom */
import { beforeEach, afterEach, describe, it, expect, vi } from "vitest";
import { render, screen, fireEvent, cleanup, waitFor } from "@testing-library/react";
import { NextIntlClientProvider } from "next-intl";
import messages from "../../../messages/en/corporations.json";
import { GovernmentContractsBoard } from "./GovernmentContractsBoard";
const push = vi.hoisted(() => vi.fn());
vi.mock("next/navigation", () => ({ useRouter: () => ({ push }) }));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});
const row = {
  _id: "a".repeat(24),
  countryId: "JP",
  title: "Naval equipment tender",
  description: "Equipment for the national arsenal",
  terms: { type: "defence", component: "naval", lots: 3, grade: 1, maximumPricePerLot: 100 },
  tab: "active",
  closesTurn: 8,
  awardDeadlineTurn: 10,
  publishedTurn: 5,
};
beforeEach(() => {
  push.mockClear();
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async (url: string) =>
        new Response(
          JSON.stringify(
            url.endsWith("/access")
              ? {
                  defence: false,
                  nationalExtraction: false,
                  regionalExtraction: false,
                  states: [],
                  corporations: [],
                  window: { endTurn: 12 },
                  currentTurn: 5,
                }
              : { total: 23, page: 2, pageSize: 10, totalPages: 3, currentTurn: 5, tenders: [row] }
          ),
          { status: 200 }
        )
    )
  );
});
function show(
  tab: "active" | "closed" | "awarded" | "contractors" | "canceled" = "active",
  type: "all" | "defence" | "extraction" = "all",
  page = 2,
  supplier = "all"
) {
  return render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <GovernmentContractsBoard
        countryId="JP"
        countryName="Japan"
        tab={tab}
        type={type}
        page={page}
        supplier={supplier}
      />
    </NextIntlClientProvider>
  );
}
describe("country government contracts board", () => {
  it("shows the global pause and hides publishing even for an authorized minister", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async (url: string) =>
          new Response(
            JSON.stringify(
              url.endsWith("/access")
                ? {
                    enabled: false,
                    defence: true,
                    nationalExtraction: true,
                    regionalExtraction: true,
                    corporations: [],
                    states: [],
                    window: { endTurn: 12 },
                    currentTurn: 5,
                  }
                : { total: 0, page: 1, pageSize: 10, totalPages: 1, currentTurn: 5, tenders: [] }
            ),
            { status: 200 }
          )
      )
    );
    show();
    await screen.findByText("Government contracts are temporarily disabled", { exact: false });
    expect(screen.queryByRole("button", { name: "Publish tender" })).toBeNull();
  });
  it("opens a notification's tender even outside the visible results page", async () => {
    const focus = "d".repeat(24);
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async (url: string) =>
          new Response(
            JSON.stringify(
              url.endsWith("/access")
                ? {}
                : url.endsWith(focus)
                  ? {
                      tender: {
                        ...row,
                        _id: focus,
                        title: "Linked concession",
                        tab: "closed",
                        status: "open",
                        canManage: false,
                        bids: [],
                        bidHistory: [],
                      },
                      currentTurn: 8,
                    }
                  : { tenders: [row], total: 23, page: 2, totalPages: 3, currentTurn: 8 }
            )
          )
      )
    );
    render(
      <NextIntlClientProvider locale="en" messages={messages}>
        <GovernmentContractsBoard
          countryId="JP"
          countryName="Japan"
          focusTenderId={focus}
          page={2}
        />
      </NextIntlClientProvider>
    );
    expect(
      await screen.findByRole("heading", { name: (name) => name.includes("Linked concession") })
    ).toBeTruthy();
    expect(screen.getByText("No bids are available to display.")).toBeTruthy();
  });
  // The ministry posts its own shortfall; a supplier who never opened a corporation page still
  // needs to see it before the tenders, because the postings lapse.
  it("lists the ministry's requirements above the tenders", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async (url: string) =>
          new Response(
            JSON.stringify(
              url.endsWith("/access")
                ? {}
                : {
                    total: 1,
                    page: 1,
                    pageSize: 10,
                    totalPages: 1,
                    currentTurn: 5,
                    tenders: [row],
                    requirements: [
                      {
                        _id: "e".repeat(24),
                        name: "Type 10",
                        component: "ground",
                        grade: 1,
                        lots: 4,
                        pricePerLot: 100,
                        value: 400,
                        basisText: "Arsenal shortfall",
                        note: "Tank battalion",
                        postedTurn: 3,
                        expiresTurn: 9,
                        turnsLeft: 4,
                      },
                    ],
                  }
            ),
            { status: 200 }
          )
      )
    );
    show("active", "defence", 1);
    expect(await screen.findByRole("heading", { name: "Requirements board" })).toBeTruthy();
    expect(screen.getByText("Type 10", { exact: false })).toBeTruthy();
    expect(screen.getByText("4 turns left")).toBeTruthy();
    expect(
      screen.getByText((text) => text.includes("1 posting") || text.includes("Postings"))
    ).toBeTruthy();
  });

  it("shows the four requested tabs and preserves country and type while resetting their page", async () => {
    show("active", "defence");
    await screen.findByText("Naval equipment tender");
    for (const label of ["Active Bidding", "Bidding Closed", "Awarded", "Canceled"])
      expect(screen.getByRole("link", { name: label })).toBeTruthy();
    expect(screen.getByRole("link", { name: "Bidding Closed" }).getAttribute("href")).toBe(
      "/country/jp/government-contracts?tab=closed&type=defence&page=1"
    );
    expect(screen.getByRole("link", { name: "Next" }).getAttribute("href")).toBe(
      "/country/jp/government-contracts?tab=active&type=defence&page=3"
    );
    expect(screen.queryByRole("button", { name: "Publish tender" })).toBeNull();
  });

  it.each(["defence", "extraction"] as const)(
    "warns and requires a fresh acknowledgement for a conflicted %s award",
    async (type) => {
      const conflicted = "b".repeat(24),
        independent = "c".repeat(24);
      const closed = {
        ...row,
        tab: "closed",
        status: "open",
        canManage: true,
        bidHistory: [],
        terms:
          type === "defence"
            ? row.terms
            : {
                type: "extraction",
                stateId: "JP-01",
                resource: "oil",
                share: 0.3,
                termTurns: 48,
                royaltyRatePerTurn: 0.01,
                minimumSigningFeeAnchor: 0,
              },
        bids: [
          { corporationId: conflicted, corporationName: "Related supplier", amount: 90 },
          { corporationId: independent, corporationName: "Independent supplier", amount: 95 },
        ],
        awardWarnings: {
          [conflicted]: { basis: "owner", stakeShare: 0, favorabilityPenalty: 4.1 },
        },
      };
      const fetcher = vi.fn(async (url: string, init?: RequestInit) => {
        if (init?.method === "POST")
          return new Response(JSON.stringify({ contractId: "contract" }));
        return new Response(
          JSON.stringify(
            url.endsWith("/access")
              ? {}
              : url.endsWith(row._id)
                ? { tender: closed, currentTurn: 8 }
                : {
                    tenders: [closed],
                    total: 1,
                    page: 1,
                    pageSize: 10,
                    totalPages: 1,
                    currentTurn: 8,
                  }
          )
        );
      });
      vi.stubGlobal("fetch", fetcher);
      show("closed", type, 1);
      fireEvent.click(await screen.findByRole("button", { name: "View terms and bids" }));
      const radios = await screen.findAllByRole("radio");
      fireEvent.click(radios[0]);
      fireEvent.change(screen.getByRole("textbox"), {
        target: { value: "Reason for this award." },
      });
      expect(screen.getByRole("alert").textContent).toContain("4.1 favorability");
      const award = screen.getByRole("button", { name: "Award selected bid" }) as HTMLButtonElement;
      expect(award.disabled).toBe(true);
      fireEvent.click(screen.getByRole("checkbox"));
      expect(award.disabled).toBe(false);
      fireEvent.click(radios[1]);
      expect(screen.queryByRole("checkbox")).toBeNull();
      fireEvent.click(radios[0]);
      expect(award.disabled).toBe(true);
      fireEvent.click(screen.getByRole("checkbox"));
      fireEvent.click(award);
      await waitFor(() =>
        expect(fetcher.mock.calls.some(([, init]) => init?.method === "POST")).toBe(true)
      );
      const post = fetcher.mock.calls.find(([, init]) => init?.method === "POST")!;
      expect(JSON.parse(post[1]!.body as string)).toMatchObject({
        corporationId: conflicted,
        acknowledgeConflict: true,
      });
    }
  );

  it("resets the page on a type filter change", async () => {
    show();
    await screen.findByText("Naval equipment tender");
    fireEvent.change(screen.getByLabelText("Contract type"), { target: { value: "extraction" } });
    expect(push).toHaveBeenCalledWith(
      "/country/jp/government-contracts?tab=active&type=extraction&page=1"
    );
  });
  it("surfaces a failed request with retry instead of an empty-board message", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async () => new Response(JSON.stringify({ error: "Temporary failure" }), { status: 503 })
      )
    );
    show();
    await waitFor(() => expect(screen.getByRole("alert")).toBeTruthy());
    expect(screen.getByRole("button", { name: "Try again" })).toBeTruthy();
    expect(screen.queryByText("No tenders are accepting bids")).toBeNull();
  });
  it("uses the tab-specific empty state and shows pagination even on an out-of-range page", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async (url: string) =>
          new Response(
            JSON.stringify(
              url.endsWith("/access")
                ? {}
                : { total: 0, page: 4, pageSize: 10, totalPages: 1, currentTurn: 5, tenders: [] }
            ),
            { status: 200 }
          )
      )
    );
    show("awarded", "all", 4);
    expect(await screen.findByText("No tenders have been awarded")).toBeTruthy();
    expect(screen.getByText("This page has no results. Return to an earlier page.")).toBeTruthy();
  });
  it("shows the minister's declared interest and the largest contractors on awarded results", async () => {
    const awarded = {
      ...row,
      _id: "b".repeat(24),
      tab: "awarded",
      status: "awarded",
      contractId: "c".repeat(24),
      reservedAmount: 2_400,
      winningCorporationId: "e".repeat(24),
      winningCorporationName: "Acme Arms",
      selfDealing: { ministerName: "Public minister", favorabilityPenalty: 2 },
    };
    const awardedSummary = {
      contractors: [{ corporationId: "e".repeat(24), name: "Acme Arms", value: 2_400, orders: 2 }],
      ministerAwards: [
        {
          tenderId: "t".repeat(24),
          title: "Rifle order",
          corporationId: "e".repeat(24),
          corporationName: "Acme Arms",
          ministerName: "Public minister",
          favorabilityPenalty: 2,
          value: 1_200,
        },
      ],
      awards: [{ turn: 5, value: 1_200, name: "Acme Arms" }],
      awardedCount: 12,
    };
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async (url: string) =>
          new Response(
            JSON.stringify(
              url.endsWith("/access")
                ? {}
                : {
                    total: 1,
                    page: 1,
                    pageSize: 10,
                    totalPages: 1,
                    currentTurn: 5,
                    tenders: [awarded],
                    awardedSummary,
                  }
            ),
            { status: 200 }
          )
      )
    );
    const { unmount } = show("awarded", "all", 1);
    expect(await screen.findByText("Top contractors by value signed")).toBeTruthy();
    expect(screen.getByText("All 12 awarded contracts", { exact: false })).toBeTruthy();
    expect(await screen.findByText("Contracts made by the minister")).toBeTruthy();
    expect(screen.getAllByText("Public minister", { exact: false }).length).toBeGreaterThan(0);
    expect(screen.getAllByText("Acme Arms").length).toBeGreaterThan(0);
    const tabs = screen.getByRole("link", { name: "Awarded" });
    const leaderboard = screen.getByText("Top contractors by value signed");
    expect(
      tabs.compareDocumentPosition(leaderboard) & Node.DOCUMENT_POSITION_FOLLOWING
    ).toBeTruthy();
    expect(screen.queryByText("Contractor share (pie)")).toBeNull();
    expect(screen.queryByText("Awarded value over time (line)")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Show charts" }));
    expect(await screen.findByText("Contractor share (pie)")).toBeTruthy();
    expect(await screen.findByText("Awarded value over time (line)")).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Hide charts" }));
    expect(screen.queryByText("Contractor share (pie)")).toBeNull();
    expect(screen.queryByText("Awarded value over time (line)")).toBeNull();

    unmount();
    show("contractors", "all", 1);
    expect(await screen.findByText("Contractor share (pie)")).toBeTruthy();
    expect(screen.queryByText("Awarded value over time (line)")).toBeNull();
  });
  it("keeps the country-wide awarded leaderboard when this page has no rows", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(
        async (url: string) =>
          new Response(
            JSON.stringify(
              url.endsWith("/access")
                ? {}
                : {
                    total: 0,
                    page: 1,
                    pageSize: 10,
                    totalPages: 1,
                    currentTurn: 5,
                    tenders: [],
                    awardedSummary: {
                      contractors: [
                        {
                          corporationId: "e".repeat(24),
                          name: "Acme Arms",
                          value: 2_400,
                          orders: 2,
                        },
                      ],
                      ministerAwards: [],
                      awards: [],
                      awardedCount: 2,
                    },
                  }
            ),
            { status: 200 }
          )
      )
    );
    show("awarded", "all", 1);
    expect(await screen.findByText("Top contractors by value signed")).toBeTruthy();
    expect(await screen.findByText("No tenders have been awarded")).toBeTruthy();
  });
});

it("explains extraction as a total-capacity concession with daily units and local fee estimates", async () => {
  const focus = "f".repeat(24);
  vi.stubGlobal(
    "fetch",
    vi.fn(
      async (url: string) =>
        new Response(
          JSON.stringify(
            url.endsWith("/access")
              ? { corporations: [], states: [] }
              : url.endsWith(focus)
                ? {
                    tender: {
                      ...row,
                      _id: focus,
                      title: "Synthetic iron concession",
                      terms: {
                        type: "extraction",
                        stateId: "MN",
                        resource: "iron",
                        share: 0.1,
                        minimumSigningFeeAnchor: 500,
                        royaltyRatePerTurn: 0.02,
                        termTurns: 48,
                      },
                      currencyQuote: { code: "USD", rate: 1.25 },
                      capacityQuote: { totalDailyUnits: 10000, allocatedDailyUnits: 1000 },
                      tab: "closed",
                      status: "open",
                      canManage: false,
                      bids: [
                        { corporationId: "a", corporationName: "Synthetic supplier", amount: 1000 },
                      ],
                      bidHistory: [
                        {
                          corporationId: "a",
                          corporationName: "Synthetic supplier",
                          amount: 1000,
                          revision: 1,
                          submittedTurn: 5,
                        },
                      ],
                    },
                    currentTurn: 8,
                  }
                : { tenders: [], total: 0, page: 1, totalPages: 1, currentTurn: 8 }
          )
        )
    )
  );
  render(
    <NextIntlClientProvider locale="en" messages={messages}>
      <GovernmentContractsBoard countryId="US" countryName="United States" focusTenderId={focus} />
    </NextIntlClientProvider>
  );
  expect(
    await screen.findByText("1,000 iron units/day out of 10,000", { exact: false })
  ).toBeTruthy();
  expect(
    screen.getByText("MN: iron, 10% of total state resource capacity", { exact: false })
  ).toBeTruthy();
  expect(screen.getByText("corporation pays the government", { exact: false })).toBeTruthy();
  expect(screen.getByText("Minimum signing fee: 625 USD", { exact: false })).toBeTruthy();
  expect(screen.getByText("1,250 USD")).toBeTruthy();
  expect(screen.getByText("revision 1, turn 5, amount 1,250 USD", { exact: false })).toBeTruthy();
  expect(screen.getByText("not the amount currently mined", { exact: false })).toBeTruthy();
  expect(
    screen.getByText("even if actual production or sales are lower", { exact: false })
  ).toBeTruthy();
  expect(screen.queryByText("anchor units", { exact: false })).toBeNull();
});

it("preserves the viewer filter in tabs and pagination and resets its page when changed", async () => {
  show("closed", "extraction", 2, "mine");
  await screen.findByText("Naval equipment tender");
  expect(screen.getByRole("link", { name: "Next" }).getAttribute("href")).toBe(
    "/country/jp/government-contracts?tab=closed&type=extraction&page=3&supplier=mine"
  );
  expect(screen.getByRole("link", { name: "Awarded" }).getAttribute("href")).toBe(
    "/country/jp/government-contracts?tab=awarded&type=extraction&page=1&supplier=mine"
  );
  fireEvent.change(screen.getByLabelText("Corporation capability"), { target: { value: "all" } });
  expect(push).toHaveBeenLastCalledWith(
    "/country/jp/government-contracts?tab=closed&type=extraction&page=1"
  );
});
