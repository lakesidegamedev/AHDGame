/** @vitest-environment happy-dom */
import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import BondsTab from "./BondsTab";
import type { BondInfo, CorporationDetail, Financials } from "./CorporationPageTypes";
import { MIN_BOND_ISSUANCE_PER_ISSUE } from "@/lib/constants/bonds";

vi.mock("@/contexts/CurrencyContext", () => ({
  useCurrency: () => ({
    formatAmount: (value: number) => `A${Math.round(value)}`,
    formatFull: (value: number) => `A${Math.round(value)}`,
    formatAmountIn: (value: number) => `A${Math.round(value)}`,
    toInternalFrom: (value: number) => value,
    displayCurrencyPreference: "local",
  }),
}));
vi.mock("next/navigation", () => ({ useRouter: () => ({ push: vi.fn(), refresh: vi.fn() }) }));
vi.mock("next/link", () => ({
  default: ({ children, href }: { children: React.ReactNode; href: string }) => (
    <a href={href}>{children}</a>
  ),
}));
vi.mock("./bonds/BondHistoryPanel", () => ({ default: () => null }));
vi.mock("./finance/BondMaturityTimeline", () => ({ BondMaturityTimeline: () => null }));
vi.mock("./PrimaryUnderwritingMandateControl", () => ({
  PrimaryUnderwritingMandateControl: () => null,
}));

const corporation = {
  liquidCapital: 1_000_000,
  shareholders: [],
  totalShares: 0,
  isPrivate: true,
} as unknown as CorporationDetail;

const bondInfo = {
  bonds: [],
  imfFacility: null,
  totalDebt: 0,
  isCeo: true,
  cooldownTurnsRemaining: 0,
  currentTurn: 10,
  minIssuance: 40_000,
  maxPerIssuance: 500_000_000,
  maxAllowedIssuance: 2_000_000,
  bondsAvailable: true,
  bondUnitFaceAnchor: 1_000,
  creditRating: {
    rating: "A",
    effectiveCouponRate: 5,
    couponRatesByDuration: { 96: 5, 240: 6, 336: 7 },
  },
} as unknown as BondInfo;

function renderTab() {
  return render(
    <BondsTab
      bondInfo={bondInfo}
      bondLoading={false}
      corpId="c"
      corporation={corporation}
      onRefresh={vi.fn()}
      financials={null as unknown as Financials}
    />
  );
}

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("BondsTab issuance", () => {
  it("states the real per-issue cap rule including the floor", () => {
    renderTab();
    const row = screen.getByText("Per-issue cap");
    const tip = row.closest("[title]")?.getAttribute("title") ?? row.getAttribute("title") ?? "";
    const all = document.querySelector(`[title*="25% of annual revenue"]`)?.getAttribute("title");
    expect(tip + (all ?? "")).toContain("25% of annual revenue");
    expect(all).toContain(`A${MIN_BOND_ISSUANCE_PER_ISSUE}`);
    expect(all).toContain("₳500M, about");
  });

  it("leads with the amount that can be issued now and names the binding limit", () => {
    renderTab();
    expect(screen.getByText("You can issue now")).toBeTruthy();
    expect(screen.getByText(/Limited by /)).toBeTruthy();
    expect(screen.queryByText("Largest issue now")).toBeNull();
  });

  it("offers the server minimum, lowered for a small corporation", () => {
    renderTab();
    const button = screen.getByRole("button", { name: "Issue bonds" }) as HTMLButtonElement;
    expect(button.disabled).toBe(true);
    expect(screen.getByText(/Minimum/).textContent).toContain("A40000");
    expect(screen.getByText(/Minimum/).textContent).toContain("₳40K, about A40000 at today's rate");
    expect(screen.getByText(/Minimum/).textContent).toContain("moves with the exchange rate");
  });

  it("enables the issue button at a valid amount and clears a stale refusal", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: false,
      json: () =>
        Promise.resolve({
          error: "faceValue: Minimum bond issuance is ₳100,000",
          code: "BAD_REQUEST",
        }),
    });
    vi.stubGlobal("fetch", fetchMock);
    renderTab();
    const slider = document.querySelector('input[type="range"]') as HTMLInputElement;
    fireEvent.change(slider, { target: { value: "150000" } });
    const button = screen.getByRole("button", { name: "Issue bonds" }) as HTMLButtonElement;
    expect(button.disabled).toBe(false);
    fireEvent.click(button);
    const msg = await screen.findByText("Minimum bond issuance is ₳100,000");
    expect(msg.textContent).not.toContain("faceValue");
    expect(msg.textContent).not.toContain("BAD_REQUEST");
    fireEvent.change(slider, { target: { value: "200000" } });
    expect(screen.queryByText("Minimum bond issuance is ₳100,000")).toBeNull();
  });

  it("shows both total pool cash and the single-issue upfront cap", () => {
    render(
      <BondsTab
        bondInfo={{
          ...bondInfo,
          primaryMarket: {
            hasPool: true,
            poolCurrency: "USD",
            poolCashAnchor: 122_000_000,
            fundableNowAnchor: 24_400_000,
            singleIssueShare: 0.2,
            unsoldPlacementSharePerTurn: 0.02,
          },
        }}
        bondLoading={false}
        corpId="c"
        corporation={corporation}
        onRefresh={vi.fn()}
        financials={null as unknown as Financials}
      />
    );
    const notice = screen.getByText(/holds about/i);
    expect(notice.textContent).toContain("A122000000");
    expect(notice.textContent).toContain("A24400000");
    expect(notice.textContent).toContain("20% of pool liquidity cash");
    expect(notice.textContent).not.toMatch(/[—–]/);
  });

  const poolBondInfo = {
    ...bondInfo,
    maxAllowedIssuance: 500_000_000,
    primaryMarket: {
      hasPool: true,
      poolCurrency: "USD",
      poolCashAnchor: 122_000_000,
      fundableNowAnchor: 24_400_000,
      singleIssueShare: 0.2,
      unsoldPlacementSharePerTurn: 0.02,
    },
  } as unknown as BondInfo;

  it("splits what funds at issuance from what places later and asks before issuing above it", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: () =>
        Promise.resolve({
          faceValue: 100_000_000,
          couponRate: 5,
          fillRatio: 0.244,
          unitsUnsold: 75_600,
        }),
    });
    vi.stubGlobal("fetch", fetchMock);
    render(
      <BondsTab
        bondInfo={poolBondInfo}
        bondLoading={false}
        corpId="c"
        corporation={corporation}
        onRefresh={vi.fn()}
        financials={null as unknown as Financials}
      />
    );
    const slider = document.querySelector('input[type="range"]') as HTMLInputElement;
    fireEvent.change(slider, { target: { value: "100000000" } });
    expect(screen.getByText("Funded at issuance")).toBeTruthy();
    expect(screen.getByText("Places over later turns")).toBeTruthy();
    const split = screen.getByText(/pool funds at most/i).textContent ?? "";
    expect(split).toContain("A24400000");
    expect(split).toContain("A2000000");
    expect(split).toContain("about 38 turns");
    expect(split).not.toMatch(/[—–]/);

    fireEvent.click(screen.getByRole("button", { name: "Issue bonds" }));
    expect(fetchMock).not.toHaveBeenCalled();
    const confirm = screen.getByText(/larger than the market will fund now/i);
    expect(confirm).toBeTruthy();
    expect(screen.getByRole("button", { name: /Issue anyway/ }).textContent).toContain("A24400000");

    fireEvent.click(screen.getByRole("button", { name: /Issue anyway/ }));
    await screen.findByText(/Bond issued/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it("issues a request inside the upfront slice without a confirmation step", async () => {
    const fetchMock = vi.fn().mockResolvedValue({
      ok: true,
      json: () => Promise.resolve({ faceValue: 20_000_000, couponRate: 5, fillRatio: 1 }),
    });
    vi.stubGlobal("fetch", fetchMock);
    render(
      <BondsTab
        bondInfo={poolBondInfo}
        bondLoading={false}
        corpId="c"
        corporation={corporation}
        onRefresh={vi.fn()}
        financials={null as unknown as Financials}
      />
    );
    const slider = document.querySelector('input[type="range"]') as HTMLInputElement;
    fireEvent.change(slider, { target: { value: "20000000" } });
    expect(screen.getByText("Funded at issuance")).toBeTruthy();
    expect(screen.queryByText("Places over later turns")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Issue bonds" }));
    await screen.findByText(/Bond issued/);
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });
});

describe("BondsTab outstanding bond list", () => {
  type BondRow = NonNullable<BondInfo["bonds"]>[number];
  const makeBond = (over: Partial<BondRow>): BondRow =>
    ({
      _id: "b1",
      faceValue: 1000,
      couponRate: 4.25,
      maturityTurns: 96,
      issuedAtTurn: 10,
      maturityTurn: 106,
      marketPrice: 1,
      totalIssued: 1_000_000,
      publicFloat: 250,
      defaulted: false,
      matured: false,
      turnsRemaining: 96,
      holders: 3,
      ...over,
    }) as BondRow;

  const renderWithBonds = (bonds: BondRow[]) =>
    render(
      <BondsTab
        bondInfo={{ ...bondInfo, bonds } as unknown as BondInfo}
        bondLoading={false}
        corpId="c"
        corporation={corporation}
        onRefresh={vi.fn()}
        financials={null as unknown as Financials}
      />
    );

  it("counts and lists only outstanding issues, hiding matured ones", () => {
    renderWithBonds([
      makeBond({ _id: "live1", couponRate: 4.25 }),
      makeBond({ _id: "old1", couponRate: 5.75, matured: true, turnsRemaining: 0 }),
      makeBond({ _id: "old2", couponRate: 6.5, matured: true, turnsRemaining: 0 }),
    ]);
    expect(screen.getByText("1 issue")).toBeTruthy();
    expect(document.querySelector('a[href="/bond/live1"]')).toBeTruthy();
    expect(document.querySelector('a[href="/bond/old1"]')).toBeNull();
    expect(document.querySelector('a[href="/bond/old2"]')).toBeNull();
  });

  it("explains a fully matured list and points to bond history", () => {
    renderWithBonds([
      makeBond({ _id: "old1", couponRate: 5.75, matured: true, turnsRemaining: 0 }),
      makeBond({ _id: "old2", couponRate: 6.5, matured: true, turnsRemaining: 0 }),
    ]);
    expect(screen.queryByText(/^\d+ issues?$/)).toBeNull();
    const note = screen.getByText(/No outstanding bonds/);
    expect(note.textContent).toContain("2 matured issues");
    expect(note.textContent).toContain("Bond history");
    expect(document.querySelector('a[href="/bond/old1"]')).toBeNull();
  });

  it("still shows a defaulted issue that has not matured", () => {
    renderWithBonds([
      makeBond({ _id: "defaulted1", couponRate: 7.25, defaulted: true, matured: false }),
    ]);
    expect(screen.getByText("1 issue")).toBeTruthy();
    expect(document.querySelector('a[href="/bond/defaulted1"]')).toBeTruthy();
  });
});
