/** @vitest-environment happy-dom */
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor, within } from "@testing-library/react";
import DefenceContractsTab from "./DefenceContractsTab";
import type {
  CorporationBoardOfferView,
  CorporationContractView,
  CorporationDefenceView,
} from "./CorporationPageTypes";

afterEach(cleanup);

// The panel formats money through the currency context; the identity stub keeps the
// assertions about the panel's own arithmetic rather than the formatter's.
vi.mock("@/contexts/CurrencyContext", () => ({
  useCurrency: () => ({ formatAmount: (v: number) => `$${Math.round(v).toLocaleString("en-US")}` }),
}));

const contract = (over: Partial<CorporationContractView> = {}): CorporationContractView => ({
  _id: "c1",
  countryId: "RU",
  component: "ground",
  lotsOrdered: 100,
  lotsDelivered: 40,
  pricePerLot: 1_000,
  status: "active",
  awardedTurn: 4,
  projectedLotsPerTurn: 20,
  earned: 40_000,
  lotsBuiltNotDelivered: 0,
  partialLot: 0,
  amountPaid: 40_000,
  productionCostPaid: 16_000,
  unitProductionCost: 400,
  encumberedAmount: 60_000,
  assignedFactories: 4,
  totalFactories: 4,
  plantLabel: "SEE",
  ...over,
});

const defence = (over: Partial<CorporationDefenceView> = {}): CorporationDefenceView => ({
  contracts: [contract()],
  board: [],
  boardPlants: [],
  standing: 100,
  pendingCount: 0,
  currentTurn: 10,
  gradeCeiling: 2,
  totalEarned: 40_000,
  totalNetMargin: 24_000,
  totalEncumbered: 60_000,
  ...over,
});

function setup(over: Partial<React.ComponentProps<typeof DefenceContractsTab>> = {}) {
  return render(<DefenceContractsTab corpId="corp1" defence={defence()} isCeo {...over} />);
}

describe("DefenceContractsTab", () => {
  it("summarises the order book a CEO acts on", () => {
    setup();
    const summary = within(screen.getByLabelText("Procurement summary"));
    // 100 ordered - 40 delivered.
    expect(summary.getByText("60")).toBeTruthy();
    expect(summary.getByText("20")).toBeTruthy();
    expect(summary.getByText("$40,000")).toBeTruthy();
  });

  it("names the plant the order is on, so 4 lines are not read as 4 plants", () => {
    setup();
    expect(screen.getByText("RU · ground")).toBeTruthy();
    expect(screen.getAllByText("SEE").length).toBeGreaterThan(0);
    expect(screen.getByText(/of 4 lines at SEE/)).toBeTruthy();
    expect(screen.getByText(/they do not add plants/)).toBeTruthy();
  });

  it("names the delivery grade rather than printing a bare number", () => {
    setup({ defence: defence({ gradeCeiling: 2 }) });
    expect(screen.getByText("Modernised")).toBeTruthy();
  });

  it("calls out a live contract that is delivering nothing", () => {
    setup({ defence: defence({ contracts: [contract({ projectedLotsPerTurn: 0 })] }) });
    expect(screen.getByText(/re-tooled off ground/)).toBeTruthy();
  });

  it("does not count a cancelled contract as outstanding work", () => {
    setup({
      defence: defence({
        contracts: [contract({ status: "cancelled", projectedLotsPerTurn: 0 })],
      }),
    });
    fireEvent.click(screen.getByRole("button", { name: /Contracts that Completed and Failed/ }));
    expect(screen.getByText("Terminated")).toBeTruthy();
    expect(screen.queryByText(/will not advance until that changes/)).toBeNull();
  });

  it("tells a CEO with no contracts how one is offered", () => {
    setup({ defence: defence({ contracts: [], totalEarned: 0 }) });
    expect(screen.getByText(/Defence ministers award them/)).toBeTruthy();
  });

  it("gives a non-CEO viewer the plain fact instead", () => {
    setup({ defence: defence({ contracts: [], totalEarned: 0 }), isCeo: false });
    expect(screen.getByText(/holds no government procurement contracts/)).toBeTruthy();
    expect(screen.queryByText(/Defence ministers award them/)).toBeNull();
  });

  it("renders with no defence payload at all", () => {
    setup({ defence: undefined });
    expect(screen.getByText("Order book")).toBeTruthy();
    expect(screen.getByText("None")).toBeTruthy();
  });

  // dueTurn and the late fee were stored on every board order but never rendered, so a CEO
  // read the delivery rate with no idea whether it cleared the deadline.
  it("shows the deadline and forecasts a late finish with its fee", () => {
    setup({
      defence: defence({
        contracts: [
          contract({
            dueTurn: 12,
            deliveryWindowTurns: 8,
            deadlineForecast: { projectedTurn: 15, lateTurns: 3, lateFee: 6_000 },
          }),
        ],
      }),
    });
    expect(screen.getByText("Turn 12")).toBeTruthy();
    expect(screen.getByText("Turn 15")).toBeTruthy();
    expect(screen.getByText("Late fee at risk")).toBeTruthy();
    expect(screen.getAllByText("$6,000").length).toBeGreaterThan(0);
    expect(screen.getByText(/finishes turn 15, 3 late, costing \$6,000 in late fees/)).toBeTruthy();
  });

  // The whole point of the schedule: the gap between the deadline and the projected
  // finish is drawn, so a late order is visible before the fee is settled.
  it("draws the deadline and the projected finish on one track", () => {
    setup({
      defence: defence({
        contracts: [
          contract({
            dueTurn: 12,
            deadlineForecast: { projectedTurn: 15, lateTurns: 3, lateFee: 6_000 },
          }),
        ],
      }),
    });
    expect(
      screen.getByRole("img", {
        name: /Signed turn 4\. Due turn 12\. Projected finish turn 15/,
      })
    ).toBeTruthy();
    expect(screen.getByText("Signed turn 4")).toBeTruthy();
    expect(screen.getByText("Due turn 12")).toBeTruthy();
    expect(screen.getByText("Finish turn 15")).toBeTruthy();
    expect(screen.getByText("now turn 10")).toBeTruthy();
  });

  it("quotes no fee at risk when the current output clears the deadline", () => {
    setup({
      defence: defence({
        contracts: [
          contract({
            dueTurn: 20,
            deadlineForecast: { projectedTurn: 15, lateTurns: 0, lateFee: 0 },
          }),
        ],
      }),
    });
    const risk = screen.getByText("Late fee at risk").closest("div") as HTMLElement;
    expect(within(risk).getByText("None")).toBeTruthy();
    expect(screen.getByText(/before the deadline/)).toBeTruthy();
  });

  it("says the finish is unknown rather than on time when the plant builds nothing", () => {
    setup({
      defence: defence({
        contracts: [
          contract({
            projectedLotsPerTurn: 0,
            dueTurn: 12,
            deadlineForecast: { projectedTurn: null, lateTurns: 0, lateFee: 0 },
          }),
        ],
      }),
    });
    expect(screen.getByText("No output")).toBeTruthy();
    expect(screen.getByText(/will not finish by it/)).toBeTruthy();
  });

  it("says so when current output clears the deadline", () => {
    setup({
      defence: defence({
        contracts: [
          contract({
            dueTurn: 20,
            deadlineForecast: { projectedTurn: 15, lateTurns: 0, lateFee: 0 },
          }),
        ],
      }),
    });
    expect(screen.getByText(/finishes turn 15, before the deadline/)).toBeTruthy();
  });

  it("reports the settled fee on a completed late order", () => {
    setup({
      defence: defence({
        contracts: [
          contract({
            status: "complete",
            lotsDelivered: 100,
            projectedLotsPerTurn: 0,
            dueTurn: 5,
            completedTurn: 8,
            lateFee: 120,
            lateFeePaid: true,
          }),
        ],
      }),
    });
    fireEvent.click(screen.getByRole("button", { name: /Contracts that Completed and Failed/ }));
    expect(
      screen.getByText(
        /Delivered turn 8, 3 turns past the turn 5 deadline\. The \$120 late fee was charged\./
      )
    ).toBeTruthy();
  });

  it("keeps completed and failed contracts hidden until asked for", () => {
    setup({
      defence: defence({
        contracts: [
          contract(),
          contract({ _id: "c2", status: "cancelled", projectedLotsPerTurn: 0 }),
        ],
      }),
    });
    expect(screen.queryByText("Terminated")).toBeNull();
    expect(screen.getByText(/1 open/)).toBeTruthy();
    fireEvent.click(
      screen.getByRole("button", { name: /Contracts that Completed and Failed \(1\)/ })
    );
    expect(screen.getByText("Terminated")).toBeTruthy();
  });

  it("shows charged late fees on an active order stalled after switching products", () => {
    setup({
      defence: defence({
        contracts: [
          contract({
            status: "active",
            projectedLotsPerTurn: 0,
            dueTurn: 10,
            carryReason: "retooled_off_component",
            carryReasonText:
              "This plant switched to a different product line and no longer builds the contracted item, so nothing shipped. Past the deadline, late fees accrue each turn up to the contract cap.",
            lateFee: 4_000,
            lateFeePaid: true,
            deadlineForecast: { projectedTurn: null, lateTurns: 0, lateFee: 0 },
          }),
        ],
      }),
    });
    expect(screen.getByText("Wrong product")).toBeTruthy();
    expect(screen.getByText("plant switched lines")).toBeTruthy();
    expect(screen.getByText("charged while stalled")).toBeTruthy();
    expect(screen.getByText("$4,000")).toBeTruthy();
    expect(
      screen.getByText(/\$4,000 in late fees has been charged because this plant switched off/)
    ).toBeTruthy();
  });

  it("warns a pending offer would land late before it is accepted", () => {
    setup({
      defence: defence({
        contracts: [
          contract({
            status: "pending",
            lotsDelivered: 0,
            dueTurn: 14,
            deadlineForecast: { projectedTurn: 18, lateTurns: 4, lateFee: 4_000 },
          }),
        ],
        pendingCount: 1,
      }),
    });
    expect(screen.getByText("Turn 18")).toBeTruthy();
    expect(screen.getByText(/finish turn 18, 4 late, which would cost \$4,000/)).toBeTruthy();
  });
});

describe("DefenceContractsTab — answering an offer", () => {
  const pending = () =>
    defence({
      contracts: [contract({ status: "pending", lotsDelivered: 0, earned: 0 })],
      pendingCount: 1,
    });

  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: true, json: async () => ({ success: true }) }))
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  it("accepts an offer through the corporation's own route", async () => {
    const onUpdate = vi.fn();
    setup({ defence: pending(), onUpdate });

    fireEvent.click(screen.getByText("Accept"));

    await waitFor(() => expect(onUpdate).toHaveBeenCalled());
    const [url, init] = (globalThis.fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(url).toBe("/api/corporations/corp1/defence-contracts/c1");
    expect(JSON.parse((init as RequestInit).body as string)).toEqual({ action: "accept" });
  });

  it("declines through the same route", async () => {
    const onUpdate = vi.fn();
    setup({ defence: pending(), onUpdate });

    fireEvent.click(screen.getByText("Decline"));

    await waitFor(() => expect(onUpdate).toHaveBeenCalled());
    const [, init] = (globalThis.fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(JSON.parse((init as RequestInit).body as string)).toEqual({ action: "decline" });
  });

  // The minister can withdraw the offer between render and click; silence would read as a
  // dead button.
  it("surfaces the route's refusal rather than failing silently", async () => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({
        ok: false,
        json: async () => ({ error: "That offer has already been answered or withdrawn." }),
      }))
    );
    const onUpdate = vi.fn();
    setup({ defence: pending(), onUpdate });

    fireEvent.click(screen.getByText("Accept"));

    await waitFor(() =>
      expect(screen.getByText(/already been answered or withdrawn/)).toBeTruthy()
    );
    expect(onUpdate).not.toHaveBeenCalled();
  });

  // A pending offer is not work in progress — counting it would tell the CEO they have
  // throughput committed that nobody has agreed to.
  it("keeps an unanswered offer out of outstanding and throughput", () => {
    setup({ defence: pending() });
    expect(screen.getByText("Offers awaiting you")).toBeTruthy();
    expect(screen.getByText(/Awaiting your answer/)).toBeTruthy();
    // Outstanding and per-turn are both 0 while nothing is accepted.
    expect(screen.getAllByText("0").length).toBeGreaterThanOrEqual(2);
  });

  it("hides the pending-offer management panel from a non-CEO", () => {
    setup({ defence: pending(), isCeo: false });
    expect(screen.queryByText("Offers awaiting you")).toBeNull();
    expect(screen.queryByText("Offers awaiting your answer")).toBeNull();
    expect(screen.queryByText("awaiting your answer")).toBeNull();
    expect(screen.getByText(/Awaiting the CEO's answer/)).toBeTruthy();
    expect(screen.queryByText("Accept")).toBeNull();
    expect(screen.queryByText("Decline")).toBeNull();
  });

  // Accepting a dead plant starts nothing — worth knowing before agreeing to build.
  it("warns when the offered plant is producing nothing", () => {
    setup({
      defence: defence({
        contracts: [
          contract({ status: "pending", lotsDelivered: 0, earned: 0, projectedLotsPerTurn: 0 }),
        ],
        pendingCount: 1,
      }),
    });
    expect(screen.getByText(/would not start deliveries/)).toBeTruthy();
  });
});

describe("DefenceContractsTab — requirements board", () => {
  const offer = (over: Partial<CorporationBoardOfferView> = {}): CorporationBoardOfferView => ({
    _id: "o1",
    name: "Rifle lots",
    component: "ground",
    grade: 1,
    lots: 4,
    pricePerLot: 10_000,
    value: 40_000,
    windowTurns: 5,
    minStanding: 60,
    standing: 100,
    basis: "deficit",
    basisText: "Deficit buy",
    note: "the army is short of rifles",
    postedTurn: 10,
    expiresTurn: 18,
    turnsLeft: 5,
    eligible: true,
    ...over,
  });

  const plant = { _id: "plant1", label: "SEE", components: ["ground"] };

  beforeEach(() => {
    vi.stubGlobal(
      "fetch",
      vi.fn(async () => ({ ok: true, json: async () => ({ success: true }) }))
    );
  });
  afterEach(() => vi.unstubAllGlobals());

  // A hidden panel reads as a missing feature; the empty state has to say the ministry has
  // nothing to ask for.
  it("keeps the board in place and says why it is empty", () => {
    setup();
    expect(screen.getByText("DOD requirements board")).toBeTruthy();
    expect(screen.getByText(/Nothing posted right now/)).toBeTruthy();
  });

  it("leads with what can be signed and names why the rest are out of reach", () => {
    setup({
      defence: defence({
        board: [
          offer({
            _id: "locked",
            name: "Artillery lots",
            value: 90_000,
            eligible: false,
            ineligibleReason: "research reaches grade 1 of 2",
          }),
          offer({ _id: "open", name: "Rifle lots", value: 40_000 }),
        ],
        boardPlants: [plant],
      }),
    });

    expect(screen.getByText("Can sign now")).toBeTruthy();
    expect(screen.getByText("Out of reach for now")).toBeTruthy();
    expect(screen.getByText(/research reaches grade 1 of 2/)).toBeTruthy();
    expect(screen.getByText("Locked")).toBeTruthy();
  });

  // The description states the lifetime; the column is what makes a closing posting visible
  // without counting turns by hand.
  it("shows how many turns are left to answer each posting", () => {
    setup({
      defence: defence({
        board: [
          offer({ _id: "closing", name: "Rifle lots", turnsLeft: 1 }),
          offer({ _id: "fresh", name: "Tank lots", turnsLeft: 7 }),
        ],
        boardPlants: [plant],
      }),
    });

    const closing = screen.getByText("Rifle lots").closest("tr") as HTMLElement;
    const fresh = screen.getByText("Tank lots").closest("tr") as HTMLElement;
    expect(within(closing).getByText(/5 turns · 1 left/)).toBeTruthy();
    expect(within(fresh).getByText(/5 turns · 7 left/)).toBeTruthy();
  });

  it("ranks the postings it can sign by value", () => {
    setup({
      defence: defence({
        board: [
          offer({ _id: "small", name: "Rifle lots", value: 40_000, lots: 4 }),
          offer({ _id: "large", name: "Tank lots", value: 400_000, lots: 2 }),
        ],
        boardPlants: [plant],
      }),
    });

    const rows = screen.getAllByText(/(Rifle|Tank) lots/);
    expect(rows[0].textContent).toContain("Tank lots");
  });

  it("filters down to the postings this corporation can sign", () => {
    setup({
      defence: defence({
        board: [
          offer({
            _id: "locked",
            name: "Artillery lots",
            eligible: false,
            ineligibleReason: "no plant on a line that builds this component",
          }),
          offer({ _id: "open", name: "Rifle lots" }),
        ],
        boardPlants: [plant],
      }),
    });

    fireEvent.click(screen.getByText("Can sign 1"));

    expect(screen.queryByText("Artillery lots")).toBeNull();
    expect(screen.getByText("Rifle lots")).toBeTruthy();
  });

  it("signs a posting against the chosen plant", async () => {
    const onUpdate = vi.fn();
    setup({ defence: defence({ board: [offer()], boardPlants: [plant] }), onUpdate });

    fireEvent.click(screen.getByRole("button", { name: "Sign" }));

    await waitFor(() => expect(onUpdate).toHaveBeenCalled());
    const [url, init] = (globalThis.fetch as unknown as ReturnType<typeof vi.fn>).mock.calls[0];
    expect(url).toBe("/api/corporations/corp1/defence-contracts/board");
    expect(JSON.parse((init as RequestInit).body as string)).toEqual({
      offerId: "o1",
      sectorId: "plant1",
    });
  });

  it("shows the earned revenue on each order card", () => {
    setup();
    const orderBook = screen.getByText("Order book").closest("section")!;
    expect(within(orderBook).getByText("Earned")).toBeTruthy();
    // 40 lots delivered x $1,000 struck price.
    expect(within(orderBook).getAllByText("$40,000").length).toBeGreaterThan(0);
  });

  it("renders the earnings ledger with per-contract rows", () => {
    setup();
    const ledger = screen.getByText("Earnings ledger").closest("section")!;
    expect(within(ledger).getByText("ground")).toBeTruthy();
    expect(within(ledger).getByText("active")).toBeTruthy();
    expect(within(ledger).getByText("40 / 100")).toBeTruthy();
    // earned $40,000 and net $24,000 are scoped to the ledger rows.
    expect(within(ledger).getAllByText("$40,000").length).toBeGreaterThan(0);
    expect(within(ledger).getByText("$24,000")).toBeTruthy();
  });

  it("shows an empty state in the earnings ledger when there are no contracts", () => {
    setup({
      defence: defence({ contracts: [], totalEarned: 0, totalNetMargin: 0, totalEncumbered: 0 }),
    });
    expect(screen.getByText("Earnings ledger")).toBeTruthy();
    expect(screen.getByText(/No contracts on the books yet/)).toBeTruthy();
  });
});

describe("DefenceContractsTab — arm tabs and statistics", () => {
  const boardOffer = (
    over: Partial<CorporationBoardOfferView> = {}
  ): CorporationBoardOfferView => ({
    _id: "o1",
    name: "Rifle lots",
    component: "ground",
    grade: 1,
    lots: 4,
    pricePerLot: 10_000,
    value: 40_000,
    windowTurns: 12,
    minStanding: 0,
    standing: 100,
    basis: "deficit",
    basisText: "Deficit buy",
    note: "rifles",
    postedTurn: 10,
    expiresTurn: 22,
    turnsLeft: 8,
    eligible: true,
    ...over,
  });

  it("filters the requirements board by arm", () => {
    setup({
      defence: defence({
        board: [
          boardOffer({ _id: "g", name: "Rifle lots", component: "ground" }),
          boardOffer({ _id: "n", name: "Patrol boats", component: "naval" }),
        ],
        boardPlants: [{ _id: "plant1", label: "SEE", components: ["ground"] }],
      }),
    });

    const group = screen.getByRole("group", { name: "Filter requirements by arm" });
    fireEvent.click(within(group).getByRole("button", { name: "Naval" }));

    expect(screen.queryByText("Rifle lots")).toBeNull();
    expect(screen.getByText("Patrol boats")).toBeTruthy();
  });

  it("filters the order book by arm without touching the ledger", () => {
    setup({
      defence: defence({
        contracts: [
          contract({ _id: "g", plantLabel: "GROUNDLINE" }),
          contract({ _id: "n", component: "naval", plantLabel: "NAVYLINE" }),
        ],
      }),
    });

    const group = screen.getByRole("group", { name: "Filter orders by arm" });
    fireEvent.click(within(group).getByRole("button", { name: "Naval" }));

    const book = screen.getByText("Order book").closest("section")!;
    expect(within(book).queryByText(/GROUNDLINE/)).toBeNull();
    expect(within(book).getAllByText(/NAVYLINE/).length).toBeGreaterThan(0);

    const ledger = screen.getByText("Earnings ledger").closest("section")!;
    expect(within(ledger).getByText(/GROUNDLINE/)).toBeTruthy();
  });

  it("breaks the book down by arm and totals every arm", () => {
    setup({
      defence: defence({
        contracts: [
          contract({ component: "ground" }),
          contract({
            _id: "n2",
            component: "naval",
            lotsOrdered: 50,
            lotsDelivered: 10,
            pricePerLot: 2_000,
            earned: 20_000,
            amountPaid: 20_000,
            productionCostPaid: 5_000,
          }),
        ],
      }),
    });

    const table = within(screen.getByRole("table", { name: "Contracts by arm" }));
    const groundRow = table.getByText("Ground").closest("tr") as HTMLElement;
    expect(within(groundRow).getByText("$40,000")).toBeTruthy();

    const navalRow = table.getByText("Naval").closest("tr") as HTMLElement;
    expect(within(navalRow).getByText("40")).toBeTruthy();
    expect(within(navalRow).getByText("$80,000")).toBeTruthy();

    expect(table.getByText("All arms")).toBeTruthy();
  });

  it("adds open value, margin share, completions and lateness to the summary", () => {
    setup({
      defence: defence({
        contracts: [
          contract({
            status: "complete",
            lotsDelivered: 100,
            dueTurn: 8,
            completedTurn: 10,
            lateFee: 120,
          }),
        ],
      }),
    });

    const summary = within(screen.getByLabelText("Procurement summary"));
    expect(summary.getByText("Open order value")).toBeTruthy();
    expect(summary.getByText("Margin share")).toBeTruthy();
    expect(summary.getByText("Completed orders")).toBeTruthy();
    expect(summary.getByText("Orders late")).toBeTruthy();
    // 24,000 net on 40,000 earned.
    expect(summary.getByText("60%")).toBeTruthy();
  });
});
