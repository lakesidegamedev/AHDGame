/**
 * @vitest-environment happy-dom
 */
import { describe, it, expect, afterEach, vi } from "vitest";
import { fireEvent, render, screen, waitFor, within } from "@testing-library/react";
import { ToastProvider } from "@/contexts/ToastContext";
import WhiteHouseClient, { deskDeadlineLabel } from "./WhiteHouseClient";
import { formatRemainingTurns } from "@/lib/time/formatRemainingTurns";
import { getExecutiveIdentity } from "@/lib/constants/institutionIdentity";

// Fixed game clock at turn 100 so desk deadlines render deterministically.
vi.mock("@/contexts/useGameClock", () => ({
  useGameClock: () => ({
    formatRemainingTurns: (t: number | null | undefined) => formatRemainingTurns(t, 100),
    formatRemaining: () => ({ text: "No timer", urgency: "normal" }),
  }),
}));

// WhiteHouseClient renders NationalApprovalStat → ApprovalTooltip, which calls
// useRouter(); without the App Router context that throws and crashes the tree.
const tabParam = "";
vi.mock("next/navigation", () => ({
  useRouter: () => ({ push: vi.fn(), refresh: vi.fn(), back: vi.fn() }),
  // The shell seeds its initial tab from `?tab=`. No params here, so every test
  // below opens on the overview exactly as it did before.
  useSearchParams: () => new URLSearchParams(tabParam),
}));

const usChrome = {
  countryName: "United States",
  isUs: true,
  governmentType: "presidential" as const,
  executiveIdentity: getExecutiveIdentity("US"),
  executiveTermLimit: 2,
  legislatureName: "Congress",
  legislaturePath: "/country/us/legislature",
  upperChamberShort: "Senate",
};
const ngChrome = {
  countryName: "Nigeria",
  isUs: false,
  governmentType: "presidential" as const,
  executiveIdentity: getExecutiveIdentity("NG"),
  executiveTermLimit: 2,
  legislatureName: "National Assembly",
  legislaturePath: "/country/ng/legislature",
  upperChamberShort: "Senate",
};

// The shell's gating is what is under test here, not the panels inside the tab.
vi.mock("@/app/country/[code]/executive/components/ForeignAffairsTab", () => ({
  ForeignAffairsTab: ({ canAct }: { canAct: boolean }) => (
    <div data-testid="foreign-affairs-tab">canAct:{String(canAct)}</div>
  ),
}));

function jsonResponse(body: Record<string, unknown>, status = 200): Response {
  return new Response(JSON.stringify(body), {
    status,
    headers: { "content-type": "application/json" },
  });
}

function mockWhiteHouseFetch(
  whitehouse: Record<string, unknown>,
  bills: Array<Record<string, unknown>> = []
): void {
  global.fetch = vi.fn().mockImplementation((url: unknown) => {
    const u = String(url);
    if (u.includes("/api/whitehouse/bills")) return Promise.resolve(jsonResponse({ bills }));
    if (u.includes("/api/whitehouse/cabinet"))
      return Promise.resolve(jsonResponse({ positions: [] }));
    if (u.includes("/approval")) return Promise.resolve(jsonResponse({ governmentApproval: 50 }));
    if (u.includes("/api/admin/officials/appoint"))
      return Promise.resolve(jsonResponse({ characters: [] }));
    if (u.includes("/api/whitehouse")) return Promise.resolve(jsonResponse(whitehouse));
    return Promise.resolve(jsonResponse({}));
  }) as unknown as typeof fetch;
}

const president = {
  id: "p1",
  characterId: "c1",
  sequentialId: 1,
  characterName: "Jed Bartlet",
  party: "1",
  partyName: "Democratic",
  partyColor: "#0000ff",
  countryId: "US",
};

const adminData = {
  president,
  vicePresident: null,
  presidentOfficialId: "off-pres",
  vicePresidentOfficialId: "off-vp",
  isAdmin: true,
  isPresident: false,
  isVicePresident: false,
};

describe("WhiteHouseClient admin tab", () => {
  afterEach(() => vi.restoreAllMocks());

  it("keeps the Overview president card read-only and exposes appoint controls in the Admin tab", async () => {
    mockWhiteHouseFetch(adminData);
    render(
      <ToastProvider>
        <WhiteHouseClient chrome={usChrome} />
      </ToastProvider>
    );
    await waitFor(() => expect(screen.getByText("Jed Bartlet")).toBeTruthy());

    // Overview (default tab): no admin appoint/change buttons
    expect(screen.queryByRole("button", { name: "Change" })).toBeNull();

    // Admin tab present and reveals the appoint controls
    const adminTabBtn = screen.getByRole("button", { name: "Admin" });
    adminTabBtn.click();
    await waitFor(() => expect(screen.getByTestId("whitehouse-admin-tab")).toBeTruthy());
    const adminTab = screen.getByTestId("whitehouse-admin-tab");
    expect(within(adminTab).getByRole("button", { name: "Change" })).toBeTruthy(); // filled president
    expect(within(adminTab).getByRole("button", { name: "Appoint" })).toBeTruthy(); // vacant VP
  });

  it("links an NPP-held president to the NPP profile, not /character/", async () => {
    const nppPresident = {
      id: "n1",
      characterId: "",
      sequentialId: 42,
      characterName: "Dapo Olatunji",
      party: "6",
      partyName: "Social Democratic Party",
      partyColor: "#00aa00",
      countryId: "NG",
      isNPP: true,
    };
    mockWhiteHouseFetch({
      president: nppPresident,
      vicePresident: null,
      presidentOfficialId: "off-pres",
      vicePresidentOfficialId: null,
      isAdmin: false,
      isPresident: false,
      isVicePresident: false,
    });
    render(
      <ToastProvider>
        <WhiteHouseClient countryId="NG" chrome={ngChrome} />
      </ToastProvider>
    );
    await waitFor(() => expect(screen.getByText("Dapo Olatunji")).toBeTruthy());
    const link = screen.getByRole("link", { name: /Dapo Olatunji/ });
    expect(link.getAttribute("href")).toBe("/politicians/npp/42");
  });

  it("hides the Admin tab from non-admins", async () => {
    mockWhiteHouseFetch({ ...adminData, isAdmin: false, isPresident: true });
    render(
      <ToastProvider>
        <WhiteHouseClient chrome={usChrome} />
      </ToastProvider>
    );
    await waitFor(() => expect(screen.getByText("Jed Bartlet")).toBeTruthy());
    expect(screen.queryByRole("button", { name: "Admin" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Change" })).toBeNull();
  });
});

describe("WhiteHouseClient foreign affairs tab", () => {
  afterEach(() => vi.restoreAllMocks());

  /** Mount the White House with the given viewer flags. */
  function renderWith(flags: { isPresident: boolean; isAdmin: boolean }) {
    mockWhiteHouseFetch({
      president,
      vicePresident: null,
      presidentOfficialId: "off-pres",
      vicePresidentOfficialId: "off-vp",
      isVicePresident: false,
      ...flags,
    });
    return render(
      <ToastProvider>
        <WhiteHouseClient chrome={usChrome} />
      </ToastProvider>
    );
  }

  it("shows for the sitting president", async () => {
    renderWith({ isPresident: true, isAdmin: false });
    expect(await screen.findByRole("button", { name: "Foreign affairs" })).toBeTruthy();
  });

  it("shows for an admin", async () => {
    renderWith({ isPresident: false, isAdmin: true });
    expect(await screen.findByRole("button", { name: "Foreign affairs" })).toBeTruthy();
  });

  it("is hidden from a visitor", async () => {
    renderWith({ isPresident: false, isAdmin: false });
    await waitFor(() => expect(screen.getByText("Jed Bartlet")).toBeTruthy());
    expect(screen.queryByRole("button", { name: "Foreign affairs" })).toBeNull();
  });

  it("mounts the tab body when the president opens it", async () => {
    renderWith({ isPresident: true, isAdmin: false });
    (await screen.findByRole("button", { name: "Foreign affairs" })).click();
    await waitFor(() =>
      expect(screen.getByTestId("foreign-affairs-tab").textContent).toBe("canAct:true")
    );
  });
});

describe("WhiteHouseClient desk deadlines and explainers", () => {
  afterEach(() => vi.restoreAllMocks());

  it("shows each desk bill's deadline and what happens when it passes", async () => {
    mockWhiteHouseFetch({ ...adminData, isAdmin: false, isPresident: true }, [
      {
        id: "b1",
        title: "Highway Act",
        summary: "Roads.",
        sentToPresidentAt: null,
        presidentActionDeadline: null,
        presidentActionDeadlineOnTurn: 103,
      },
    ]);
    render(
      <ToastProvider>
        <WhiteHouseClient chrome={usChrome} />
      </ToastProvider>
    );
    await waitFor(() => expect(screen.getByText("Highway Act")).toBeTruthy());
    expect(screen.getByText(/Sign or veto within 3 turns/)).toBeTruthy();
    expect(
      screen.getByText(/becomes law without your signature when its deadline passes/)
    ).toBeTruthy();
    expect(screen.getByRole("link", { name: /presidential powers/ }).getAttribute("href")).toBe(
      "/wiki/reference-offices"
    );
    expect(screen.getByRole("link", { name: /how to run/ }).getAttribute("href")).toBe(
      "/guides/running-for-office"
    );
  });

  it("labels an expired desk deadline as becoming law unsigned", () => {
    expect(deskDeadlineLabel({ text: "Ended", urgency: "ended" })).toMatch(
      /becomes law without your signature/
    );
  });

  it("does not render Country announcement on the White House overview", async () => {
    mockWhiteHouseFetch({ ...adminData, isAdmin: false, isPresident: true });
    render(
      <ToastProvider>
        <WhiteHouseClient chrome={usChrome} />
      </ToastProvider>
    );
    await waitFor(() => expect(screen.getByText("Jed Bartlet")).toBeTruthy());
    expect(screen.queryByRole("region", { name: "Country announcement" })).toBeNull();
    expect(screen.queryByText("Country announcement")).toBeNull();
    const urls = vi.mocked(global.fetch).mock.calls.map(([u]) => String(u));
    expect(urls.some((u) => u.includes("/executive/announcements"))).toBe(false);
  });

  it("opens the veto message modal and submits vetoMessage when vetoing a desk bill", async () => {
    mockWhiteHouseFetch({ ...adminData, isAdmin: false, isPresident: true }, [
      {
        id: "b1",
        title: "Federal Budget Act",
        summary: "Annual budget.",
        sentToPresidentAt: null,
        presidentActionDeadline: null,
        presidentActionDeadlineOnTurn: 103,
      },
    ]);
    render(
      <ToastProvider>
        <WhiteHouseClient chrome={usChrome} />
      </ToastProvider>
    );
    await waitFor(() => expect(screen.getByText("Federal Budget Act")).toBeTruthy());

    fireEvent.click(screen.getByRole("button", { name: "Veto" }));

    const textarea = await screen.findByLabelText("Veto message");
    const submitBtn = screen.getByRole("button", { name: "Veto with message" });
    expect((submitBtn as HTMLButtonElement).disabled).toBe(true);

    fireEvent.change(textarea, {
      target: { value: "This budget increases the deficit too much." },
    });
    expect((submitBtn as HTMLButtonElement).disabled).toBe(false);

    fireEvent.click(submitBtn);

    await waitFor(() => {
      const actionCall = vi
        .mocked(global.fetch)
        .mock.calls.find(([u]) => String(u).includes("/api/whitehouse/bills/b1/action"));
      expect(actionCall).toBeTruthy();
      expect(JSON.parse(String(actionCall?.[1]?.body))).toEqual({
        decision: "veto",
        vetoMessage: "This budget increases the deficit too much.",
      });
    });
  });
});
