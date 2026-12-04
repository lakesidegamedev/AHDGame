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
    expect(screen.getByText(/RU · ground · SEE/)).toBeTruthy();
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
    expect(screen.getByText("awaiting your answer")).toBeTruthy();
    // Outstanding and per-turn are both 0 while nothing is accepted.
    expect(screen.getAllByText("0").length).toBeGreaterThanOrEqual(2);
  });

  it("hides the pending-offer management panel from a non-CEO", () => {
    setup({ defence: pending(), isCeo: false });
    expect(screen.queryByText("Offers awaiting you")).toBeNull();
    expect(screen.queryByText("Offers awaiting your answer")).toBeNull();
    expect(screen.queryByText("awaiting your answer")).toBeNull();
    expect(screen.getByText("awaiting the CEO's answer")).toBeTruthy();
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
    expect(screen.getByText(/Nothing is posted for this country right now/)).toBeTruthy();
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
});
