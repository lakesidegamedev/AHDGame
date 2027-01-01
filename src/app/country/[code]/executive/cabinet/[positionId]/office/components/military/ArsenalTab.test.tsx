/** @vitest-environment happy-dom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { render, screen, cleanup, fireEvent, waitFor } from "@testing-library/react";
import { ArsenalTab } from "./ArsenalTab";
import type {
  DefenceBoardActivityView,
  DefenceBoardPostingView,
  DefenceContractorView,
  DefenceContractView,
  DefenceSupplierView,
  MilitaryUnitView,
} from "../../useCabinetOffice";

vi.mock("next-intl", () => ({
  useTranslations: () => (key: string) =>
    key === "openBoard" ? "Open country contract board" : "Publish and award government tenders.",
}));

afterEach(cleanup);

const unit = (over: Partial<MilitaryUnitView> = {}) =>
  ({
    _id: "u1",
    domain: "ground",
    type: "Infantry Division",
    equipment: { firepower: 0, protection: 0, support: 0 },
    ...over,
  }) as MilitaryUnitView;

const contract = (over: Partial<DefenceContractView> = {}): DefenceContractView => ({
  _id: "c1",
  corporationId: "corp1",
  sectorId: "s1",
  supplierName: "Uralvagon Industrial",
  component: "ground",
  lotsOrdered: 100,
  lotsDelivered: 25,
  pricePerLot: 1_000,
  awardedTurn: 3,
  ...over,
});

const supplier = (over: Partial<DefenceSupplierView> = {}): DefenceSupplierView => ({
  sectorId: "s1",
  corporationId: "corp1",
  corporationName: "Uralvagon Industrial",
  plantLabel: "Sverdlovsk",
  strategyId: "heavy_armor",
  component: "ground",
  components: ["ground"],
  projectedLotsPerTurn: 20,
  gradeCeiling: 2,
  alreadyContracted: false,
  // 85% of the 1,000 lot price below. Build cost is a share of price now (ticket #1134), so a
  // fixture where the two are unrelated quotes a band the server would never produce.
  unitProductionCost: 850,
  freeFactories: 4,
  totalFactories: 4,
  stateOwned: false,
  availableLots: 6,
  allowanceWindowEndTurn: 12,
  ...over,
});

const posting = (over: Partial<DefenceBoardPostingView> = {}): DefenceBoardPostingView => ({
  _id: "p1",
  name: "M48 Patton",
  component: "ground",
  grade: 1,
  lots: 4,
  pricePerLot: 8_000,
  value: 32_000,
  basisText: "Arsenal shortfall",
  note: "Medium tank battalion",
  postedTurn: 8,
  expiresTurn: 16,
  turnsLeft: 5,
  ...over,
});

const activity = (over: Partial<DefenceBoardActivityView> = {}): DefenceBoardActivityView => ({
  _id: "a1",
  name: "M48 Patton",
  note: "Medium tank battalion",
  component: "ground",
  grade: 1,
  lots: 4,
  value: 32_000,
  basisText: "Arsenal shortfall",
  postedTurn: 4,
  corporationName: "Uralvagon Industrial",
  signedTurn: 6,
  outcome: "delivered",
  dueTurn: 16,
  completedTurn: 15,
  lateTurns: 0,
  ...over,
});

const contractor = (over: Partial<DefenceContractorView> = {}): DefenceContractorView => ({
  corporationId: "corp1",
  name: "Uralvagon Industrial",
  value: 120_000,
  orders: 3,
  shareOfDefenceLine: 0.24,
  ...over,
});

function setup(over: Partial<React.ComponentProps<typeof ArsenalTab>> = {}) {
  return render(
    <ArsenalTab
      countryId="US"
      arsenal={{
        stock: { ground: 40, naval: 0, air: 0, rocket: 0, space: 0, marine: 0 },
        grade: { ground: 2, naval: 0, air: 0, rocket: 0, space: 0, marine: 0 },
      }}
      contracts={[contract()]}
      board={[posting()]}
      units={[unit()]}
      currencySymbol="$"
      canAct
      busy={false}
      suppliers={[supplier()]}
      lotPricePerLot={1_000}
      onAwardContract={vi.fn(async () => true)}
      onCancelContract={vi.fn()}
      {...over}
    />
  );
}

describe("ArsenalTab", () => {
  it("lists every arm of service, including ones with nothing in store", () => {
    setup();
    for (const label of ["Ground", "Naval", "Air", "Rocket", "Marine", "Space"]) {
      expect(screen.getByText(label)).toBeTruthy();
    }
  });

  it("names the grade of what is in store rather than a bare number", () => {
    setup();
    expect(screen.getByText("Modernised")).toBeTruthy();
  });

  // A domain with no units needs nothing — reporting "0 needed" there would read as
  // satisfied rather than as not-applicable.
  it("distinguishes a domain with no units from one that is fully equipped", () => {
    setup({ units: [] });
    expect(screen.getAllByText("no units").length).toBeGreaterThan(0);
  });

  it("reports what the current roster is still short of", () => {
    setup();
    expect(screen.getByText(/needed/)).toBeTruthy();
  });

  // Without a contract the arsenal never fills, which is the one thing a new minister needs
  // told rather than left to infer from an empty table.
  it("explains the consequence when there are no contracts", () => {
    setup({ contracts: [] });
    expect(screen.getByText(/never fills/i)).toBeTruthy();
  });

  it("shows a contract's supplier, progress and unit price", () => {
    setup();
    expect(screen.getByText("Uralvagon Industrial")).toBeTruthy();
    expect(screen.getByText(/25 \/ 100/)).toBeTruthy();
    expect(screen.getByText(/25% delivered/)).toBeTruthy();
  });

  // Cancelling is destructive and irreversible, so it takes two clicks.
  it("requires confirmation before cancelling a contract", () => {
    const onCancelContract = vi.fn();
    setup({ onCancelContract });
    // fireEvent, not a raw DOM .click(): the latter runs outside React's act() and the
    // state change that swaps in the Confirm button is never flushed.
    fireEvent.click(screen.getByRole("button", { name: /^cancel$/i }));
    expect(onCancelContract).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole("button", { name: /confirm/i }));
    expect(onCancelContract).toHaveBeenCalledWith("c1");
  });

  it("offers no cancel control to a viewer who cannot act", () => {
    setup({ canAct: false });
    expect(screen.queryByRole("button", { name: /^cancel$/i })).toBeNull();
  });

  it("renders without an arsenal document at all", () => {
    expect(() => setup({ arsenal: undefined, contracts: undefined })).not.toThrow();
  });
});

describe("ArsenalTab requirements board", () => {
  // The ministry authors the postings, so the tab has to show them what the department is
  // currently asking industry for, not just the contracts that came back.
  it("lists the postings the board is making, with their clock", () => {
    setup({ board: [posting({ turnsLeft: 3 })] });
    expect(screen.getByText("Requirements board")).toBeTruthy();
    expect(screen.getByText(/M48 Patton/)).toBeTruthy();
    expect(screen.getByText(/Medium tank battalion/)).toBeTruthy();
    expect(screen.getByText(/1 posting/)).toBeTruthy();
    expect(screen.getByText("3 turns left")).toBeTruthy();
  });

  it("warns when a posting is about to be withdrawn", () => {
    setup({ board: [posting({ turnsLeft: 1 })] });
    expect(screen.getByText("withdrawn next turn")).toBeTruthy();
  });

  // An empty board is a fact about the store, not a reason to hide the section.
  it("says the board is empty rather than dropping the panel", () => {
    setup({ board: [] });
    expect(screen.getByText("Requirements board")).toBeTruthy();
    expect(screen.getByText(/Nothing is posted right now/)).toBeTruthy();
  });

  // The board writes the shortfall itself, but a minister may know something it does not.
  it("posts a requirement the minister writes by hand", async () => {
    const onPostRequirement = vi.fn(async () => true);
    setup({ onPostRequirement });
    fireEvent.click(screen.getByRole("button", { name: "Post a requirement" }));
    fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "3" } });
    fireEvent.click(screen.getByRole("button", { name: "Post requirement" }));
    await waitFor(() => expect(onPostRequirement).toHaveBeenCalledWith("ground", 3, false));
  });

  it("marks a hand-written posting as a rush when the minister asks for one", async () => {
    const onPostRequirement = vi.fn(async () => true);
    setup({ onPostRequirement });
    fireEvent.click(screen.getByRole("button", { name: "Post a requirement" }));
    fireEvent.change(screen.getByRole("spinbutton"), { target: { value: "3" } });
    fireEvent.click(screen.getByLabelText(/Rush/));
    fireEvent.click(screen.getByRole("button", { name: "Post requirement" }));
    await waitFor(() => expect(onPostRequirement).toHaveBeenCalledWith("ground", 3, true));
  });

  it("offers no manual posting to a viewer who cannot act", () => {
    setup({ canAct: false });
    expect(screen.queryByRole("button", { name: "Post a requirement" })).toBeNull();
  });

  // The open board says what the ministry wants; the history says whether asking for it
  // turns into materiel, which is the question a minister actually has.
  it("names who took a closed posting and whether it arrived on time", () => {
    setup({ board: [], boardActivity: [activity()] });
    expect(screen.getByText("Recently closed")).toBeTruthy();
    expect(screen.getByText(/Signed by Uralvagon Industrial/)).toBeTruthy();
    expect(screen.getByText("Delivered on time, turn 15")).toBeTruthy();
  });

  it("reports a late delivery with the fee it cost", () => {
    setup({
      board: [],
      boardActivity: [
        activity({ outcome: "delivered-late", completedTurn: 18, lateTurns: 2, lateFee: 4_000 }),
      ],
    });
    expect(screen.getByText(/Delivered 2 turns late, fee/)).toBeTruthy();
  });

  it("shows fees already charged on overdue and cancelled orders", () => {
    setup({
      board: [],
      boardActivity: [
        activity({ _id: "a1", outcome: "overdue", dueTurn: 12, lateTurns: 3, lateFee: 6_000 }),
        activity({ _id: "a2", outcome: "cancelled", lateFee: 2_000 }),
      ],
    });
    expect(screen.getByText(/Overdue, due turn 12, fee/)).toBeTruthy();
    expect(screen.getByText(/Order cancelled, fee/)).toBeTruthy();
  });

  it("shows a withdrawn posting as nobody having signed it", () => {
    setup({
      board: [],
      boardActivity: [
        activity({
          outcome: "expired",
          corporationName: undefined,
          signedTurn: undefined,
          dueTurn: undefined,
          completedTurn: undefined,
        }),
      ],
    });
    expect(screen.getByText(/Nobody signed it/)).toBeTruthy();
    expect(screen.getByText("Withdrawn, nobody signed")).toBeTruthy();
  });

  // The two halves of the same problem: what the shortfall costs, and what is being bought
  // to close it. Reading them apart is what made the penalty look like weather.
  it("reads the board beside the readiness penalty it is meant to lift", () => {
    setup({
      arsenal: {
        stock: { ground: 10, naval: 0, air: 0, rocket: 0, space: 0, marine: 0 },
        grade: { ground: 1, naval: 0, air: 0, rocket: 0, space: 0, marine: 0 },
        readiness: { suppression: 0.25, missingLots: 50, targetLots: 60 },
      },
      board: [posting({ turnsLeft: 2 })],
    });
    expect(screen.getByText(/Formations are running 25% below/)).toBeTruthy();
    expect(screen.getByText(/Store 10 of 60 lots/)).toBeTruthy();
  });

  // Who the money goes to is the other half of "is the board working": a market where one
  // supplier builds everything is a different problem from one spread across six.
  it("ranks the contractors the defence money goes to against the line", () => {
    setup({
      contractors: [
        contractor(),
        contractor({
          corporationId: "corp2",
          name: "Krauss-Maffei Wegmann",
          value: 60_000,
          orders: 1,
          shareOfDefenceLine: 0.12,
        }),
      ],
    });
    expect(screen.getByText("Largest contractors")).toBeTruthy();
    expect(screen.getByText("Krauss-Maffei Wegmann")).toBeTruthy();
    // Uralvagon already appears in the contract list; the ranking is what is new here.
    expect(screen.getAllByText("Uralvagon Industrial").length).toBeGreaterThan(1);
    expect(screen.getByText("24.0% of the line")).toBeTruthy();
    expect(screen.getByText("Top 2 hold 36.0% of the defence line")).toBeTruthy();
  });

  it("hides the contractor list until an order has been awarded", () => {
    setup({ contractors: [] });
    expect(screen.queryByText("Largest contractors")).toBeNull();
  });
});

describe("ArsenalTab bidding replacement", () => {
  it("links to this country's defence tenders instead of selecting a supplier", () => {
    setup({ countryId: "JP" });
    expect(
      screen.getByRole("link", { name: "Open country contract board" }).getAttribute("href")
    ).toBe("/country/jp/government-contracts?type=defence");
    expect(screen.queryByText("Award a contract")).toBeNull();
    expect(screen.queryByRole("button", { name: "Offer contract" })).toBeNull();
  });
});
