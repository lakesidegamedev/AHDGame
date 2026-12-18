/** @vitest-environment happy-dom */
import { describe, it, expect, beforeEach, afterEach, vi } from "vitest";
import { screen, cleanup, fireEvent } from "@testing-library/react";
import { renderWithMessages as render } from "@/lib/test-utils/renderWithMessages";
import type { CabinetOfficeData, EstateSummaryView } from "./useCabinetOffice";

const office: {
  positionId: string;
  canView: boolean;
  nationalMetrics: Record<string, number>;
  estateSummary?: EstateSummaryView;
  cabinetVersion?: "v1" | "v2";
  resetCabinetActions?: CabinetOfficeData["resetCabinetActions"];
  departmentFinances?: CabinetOfficeData["departmentFinances"];
} = vi.hoisted(() => ({
  positionId: "secretary_of_treasury",
  canView: true,
  nationalMetrics: {},
}));

vi.mock("next/navigation", () => ({
  useParams: () => ({ code: "us", positionId: office.positionId }),
  useRouter: () => ({ push: vi.fn() }),
}));
vi.mock("next/link", () => ({
  default: ({ href, children }: { href: string; children: React.ReactNode }) => (
    <a href={href}>{children}</a>
  ),
}));
// eslint-disable-next-line @next/next/no-img-element -- test mock replaces next/image with a plain img
vi.mock("next/image", () => ({ default: (p: Record<string, unknown>) => <img alt="" {...p} /> }));
vi.mock("@/components/Avatar", () => ({ Avatar: () => <span /> }));
vi.mock("@/app/congress/components/CongressShared", () => ({ PartyChip: () => <span /> }));

// Stub the panel components so the test exercises tab routing, not panel internals/fetches.
vi.mock("./components/MinisterialOrderPanel", () => ({
  MinisterialOrderPanel: () => <div>ORDERS</div>,
}));
vi.mock("./components/ResetCabinetActionPanel", () => ({
  ResetCabinetActionPanel: () => <div>V2 ACTIONS</div>,
}));
vi.mock("./components/FxReserveTransferPanel", () => ({
  FxReserveTransferPanel: () => <div>FX</div>,
}));
vi.mock("./components/BondProfilePanel", () => ({ BondProfilePanel: () => <div>BOND</div> }));
vi.mock("./components/StateEnterprisesPanel", () => ({
  StateEnterprisesPanel: () => <div>ENTERPRISES</div>,
}));
vi.mock("./components/ChancellorFundingPanel", () => ({
  ChancellorFundingPanel: () => <div>GRANTS</div>,
}));
vi.mock("./components/TierSettingPanel", () => ({ TierSettingPanel: () => <div>TIER</div> }));
vi.mock("./components/RegionalTargetPanel", () => ({
  RegionalTargetPanel: () => <div>REGION</div>,
}));
vi.mock("./components/AdvocacyTogglePanel", () => ({
  AdvocacyTogglePanel: () => <div>ADVOCACY</div>,
}));
vi.mock("./components/EmergencyMechanicPanel", () => ({
  EmergencyMechanicPanel: () => <div>EMERGENCY</div>,
}));
vi.mock("./components/RegionalBreakdownTable", () => ({
  RegionalBreakdownTable: () => <div>BREAKDOWN</div>,
}));
vi.mock("./components/TradeEmbargoPanel", () => ({ TradeEmbargoPanel: () => <div>TRADE</div> }));
vi.mock("./components/ForeignSecPanels", () => ({ ForeignSecPanels: () => <div>FOREIGN</div> }));
vi.mock("./components/CabinetBannerUploader", () => ({ CabinetBannerUploader: () => <div /> }));
vi.mock("./components/DepartmentFinancePanel", () => ({
  DepartmentFinancePanel: () => <div>DEPARTMENT FINANCE PANEL</div>,
}));

vi.mock("./useCabinetOffice", () => ({
  useCabinetOffice: () => ({
    loading: false,
    error: null,
    refetch: vi.fn(),
    data: {
      canView: office.canView,
      cabinetVersion: office.cabinetVersion,
      resetCabinetActions: office.resetCabinetActions,
      departmentFinances: office.departmentFinances,
      canAct: false,
      member: {
        characterId: "c1",
        characterName: "Jane Doe",
        party: "p1",
        partyName: "Unity",
        partyColor: "#fff",
        ministerialActions: 3,
        bannerImageUrl: null,
      },
      nationalMetrics: office.nationalMetrics,
      estateSummary: office.estateSummary,
      regionData: [],
      regionalBudgets: [],
      currentSettings: null,
      orders: [],
      activeOrders: [],
      targetCountries: [],
      mechanics: {},
    },
  }),
}));

import CabinetOfficePage from "./page";

beforeEach(() => {
  office.positionId = "secretary_of_treasury";
  office.canView = true;
  office.nationalMetrics = {};
  office.estateSummary = undefined;
  office.cabinetVersion = undefined;
  office.resetCabinetActions = undefined;
  office.departmentFinances = undefined;
});
afterEach(cleanup);

describe("CabinetOfficePage tabs", () => {
  it("falls back from an obsolete Actions selection when switching offices or versions", () => {
    office.cabinetVersion = "v2";
    office.resetCabinetActions = { charges: 2, nextRechargeTurn: 20, actions: [], active: [] };
    const view = render(<CabinetOfficePage />);
    fireEvent.click(screen.getByRole("button", { name: "Actions" }));
    office.cabinetVersion = "v1";
    office.positionId = "secretary_of_labor";
    view.rerender(<CabinetOfficePage />);
    expect(screen.getByText("ORDERS")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Actions" })).toBeNull();
  });
  it("shows v2 actions and the shared charge pool without the legacy orders", () => {
    office.positionId = "secretary_of_labor";
    office.cabinetVersion = "v2";
    office.resetCabinetActions = { charges: 2, nextRechargeTurn: 20, actions: [], active: [] };
    render(<CabinetOfficePage />);
    expect(screen.getByText("V2 ACTIONS")).toBeTruthy();
    expect(screen.queryByText("ORDERS")).toBeNull();
    expect(screen.getByText(/^2\/4 /)).toBeTruthy();
    fireEvent.click(screen.getByRole("button", { name: "Actions" }));
    expect(screen.getByText("V2 ACTIONS")).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Programs" })).toBeNull();
  });

  it("shows 0/4 charges on v2 when all v2 charges are spent even if legacy ministerialActions is non-zero", () => {
    office.positionId = "secretary_of_labor";
    office.cabinetVersion = "v2";
    office.resetCabinetActions = { charges: 0, nextRechargeTurn: 20, actions: [], active: [] };
    render(<CabinetOfficePage />);
    expect(screen.getByText(/^0\/4 /)).toBeTruthy();
  });

  it("explains unavailable v2 state without displaying legacy orders or charges", () => {
    office.cabinetVersion = "v2";
    render(<CabinetOfficePage />);
    expect(screen.getByRole("status").textContent).toContain("unavailable");
    expect(screen.queryByText("ORDERS")).toBeNull();
    expect(screen.queryByText(/^3\/\d /)).toBeNull();
  });

  it("defaults to Overview (ministerial orders) and switches to Treasury (fiscal panels)", async () => {
    render(<CabinetOfficePage />);
    expect(screen.getByRole("heading", { name: "Secretary of the Treasury" })).toBeTruthy();
    // Overview is the default tab — ministerial orders always render there.
    expect(screen.getByText("ORDERS")).toBeTruthy();
    expect(screen.queryByText("ENTERPRISES")).toBeNull();

    fireEvent.click(screen.getByText("Treasury"));

    // Treasury now holds the fiscal panels (state enterprises); the monetary panels
    // (bond profile / FX transfer) relocated to the Monetary flagship tab. The
    // treasury panels are lazy chunks, so the assertion waits for them to land.
    expect(await screen.findByText("ENTERPRISES")).toBeTruthy();
    expect(screen.queryByText("ORDERS")).toBeNull();
    expect(screen.queryByText("FX")).toBeNull();
    expect(screen.queryByText("BOND")).toBeNull();
  });

  it("moves department account and allocation panels to the Allocations tab", async () => {
    office.departmentFinances = [
      {
        enabled: true,
        departmentId: "justice",
        departmentName: "Department of Justice",
        kind: "spending_department",
        explanation: "Department funding details.",
        programs: [],
      },
    ];
    render(<CabinetOfficePage />);

    expect(screen.getByRole("button", { name: "Allocations" })).toBeTruthy();
    expect(screen.queryByText("DEPARTMENT FINANCE PANEL")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "Allocations" }));
    expect(await screen.findByText("DEPARTMENT FINANCE PANEL")).toBeTruthy();
    expect(screen.getByText(/Not every department has program allocations/)).toBeTruthy();
  });
});

describe("estate office outcome metrics", () => {
  beforeEach(() => {
    office.positionId = "attorney_general";
    office.nationalMetrics = {
      "publicSafety.incarcerationRate": 123.4,
      "publicSafety.recidivismRate": 32.1,
    };
    office.estateSummary = {
      count: 2,
      totalUpkeep: 5,
      envelope: 20_000_000,
      portfolioKey: "justice",
      bySite: {},
    };
  });

  it("shows national outcomes together with facilities and their costs", () => {
    render(<CabinetOfficePage />);

    expect(screen.getByText("Incarceration Rate")).toBeTruthy();
    expect(screen.getByText("123.4")).toBeTruthy();
    expect(screen.getByText("Recidivism Rate")).toBeTruthy();
    expect(screen.getByText("32.1%")).toBeTruthy();
    expect(screen.getByText("Facilities")).toBeTruthy();
    expect(screen.getByText("Annual upkeep")).toBeTruthy();
  });

  it("keeps outcome metrics visible before a portfolio has any facilities", () => {
    office.estateSummary = {
      count: 0,
      totalUpkeep: 0,
      envelope: 20_000_000,
      portfolioKey: "justice",
      bySite: {},
    };
    render(<CabinetOfficePage />);

    expect(screen.getByText("Incarceration Rate")).toBeTruthy();
    expect(screen.getByText("Recidivism Rate")).toBeTruthy();
    expect(screen.getByText("Facilities")).toBeTruthy();
  });

  it("withholds both outcomes and facilities from a restricted viewer", () => {
    office.canView = false;
    render(<CabinetOfficePage />);

    expect(screen.getByText("Office records restricted")).toBeTruthy();
    expect(screen.queryByText("Incarceration Rate")).toBeNull();
    expect(screen.queryByText("Recidivism Rate")).toBeNull();
    expect(screen.queryByText("Facilities")).toBeNull();
  });
});
