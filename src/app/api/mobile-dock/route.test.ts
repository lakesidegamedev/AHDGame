import { beforeEach, describe, expect, it, vi } from "vitest";
import { createTranslator } from "next-intl";
import en from "../../../../messages/en/nav.json";

const mocks = vi.hoisted(() => ({
  clientNav: vi.fn(),
  alerts: vi.fn(),
  president: vi.fn(),
  referendums: vi.fn(),
}));

vi.mock("@/lib/notifications/loadPageAlerts", () => ({ loadDockAlerts: mocks.alerts }));
vi.mock("@/app/api/client-nav/route", () => ({ GET: mocks.clientNav }));
vi.mock("next-intl/server", () => ({
  getTranslations: async (namespace: string) =>
    createTranslator({ locale: "en", messages: en, namespace } as never),
}));
vi.mock("@/lib/mongodb", () => ({
  getDb: async () => ({ collection: () => ({ findOne: mocks.president }) }),
}));
vi.mock("@/lib/countryAccess", () => ({ getEnabledCountryIds: async () => ["US", "UK"] }));
vi.mock("@/lib/db/collections/gameState", () => ({ getGameStatePreset: async () => null }));
vi.mock("@/lib/country/countryIdentity", () => ({ loadCountryNameOverrides: async () => ({}) }));
vi.mock("@/lib/db/collections/referendum", () => ({
  getReferendumCollection: () => ({ countDocuments: mocks.referendums }),
}));

import { GET } from "./route";

const navBody = {
  user: {
    id: "000000000000000000000001",
    username: "viewer",
    isAdmin: false,
    isModerator: false,
    singleplayer: false,
  },
  hasCharacter: true,
  characterCountryId: "US",
  characterName: "Pat Doe",
  unreadCount: 12,
  myCorporationId: 7,
  myCorporationHasGroup: false,
  myUnionId: null,
  homeState: { id: "NY", name: "New York", countryId: "US" },
  currentParty: null,
  activeElection: null,
  cabinetOffice: null,
  justiceOffice: null,
  centralBankOffice: null,
  governorOffice: null,
  isImperialMode: false,
  wikiDisabled: false,
  settlementCrisisLive: false,
  unionsEnabled: false,
  pendingCharterCount: 0,
};

const request = (query = "") => new Request(`http://localhost/api/mobile-dock${query}`);

beforeEach(() => {
  vi.clearAllMocks();
  mocks.alerts.mockResolvedValue({ alerts: [], pendingVotes: 0 });
  mocks.president.mockResolvedValue(null);
  mocks.referendums.mockResolvedValue(0);
  mocks.clientNav.mockResolvedValue(Response.json(navBody));
});

describe("GET /api/mobile-dock", () => {
  it("answers 401 with no-store when signed out", async () => {
    mocks.clientNav.mockResolvedValue(
      Response.json({ ...navBody, user: null, hasCharacter: false })
    );
    const response = await GET(request());
    expect(response.status).toBe(401);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("returns the five tabs and four sheets, never cached", async () => {
    const response = await GET(request());
    expect(response.status).toBe(200);
    expect(response.headers.get("cache-control")).toBe("no-store");
    const body = await response.json();
    expect(body.version).toBe(1);
    expect(JSON.stringify(body.sheets.more)).not.toContain("pendingVotes");
    expect(body.tabs.map((tab: { id: string }) => tab.id)).toEqual([
      "company",
      "state",
      "nation",
      "actions",
      "profile",
      "more",
    ]);
    expect(body.tabs[0]).toMatchObject({
      label: "Company",
      href: "/api/corporations/mine",
      activePrefixes: ["/corporation/7"],
    });
    expect(body.tabs[1]).toMatchObject({ label: "New York", sheet: "state" });
    expect(body.tabs[2]).toMatchObject({
      label: "United States",
      shortLabel: "Nation",
      sheet: "nation",
    });
    expect(body.tabs[3]).toMatchObject({
      label: "Actions",
      sheet: "campaign",
      activePrefixes: ["/actions", "/campaign-manager"],
    });
    expect(body.tabs[4]).toMatchObject({
      id: "profile",
      label: "Profile",
      href: "/profile",
      activePrefixes: ["/profile", "/portfolio"],
    });
    expect(body.tabs[5]).toMatchObject({ id: "more", sheet: "more" });
    expect(Object.keys(body.sheets).sort()).toEqual(["campaign", "more", "nation", "state"]);
    const campaignLinks = body.sheets.campaign.sections.flatMap(
      (section: { links: { href: string; icon: { name: string } }[] }) =>
        section.links.map((l) => [l.href, l.icon.name])
    );
    expect(campaignLinks).toEqual([
      ["/actions", "bolt"],
      ["/campaign-manager", "vote"],
    ]);
    for (const tab of body.tabs) {
      expect(tab.icon.grid).toHaveLength(11);
      expect(tab.href === undefined).toBe(tab.sheet !== undefined);
    }
  });

  it("keeps extras, world and help in More without duplicating top-bar account links or tabs", async () => {
    const body = await (await GET(request())).json();
    const more = body.sheets.more;
    expect(more.sections[0].title).toBe("More");
    const links = more.sections.flatMap((s: { links: { id: string; href: string }[] }) => s.links);
    expect(links.map((l: { id: string }) => l.id)).toEqual(
      expect.arrayContaining(["contests", "whatsNew", "guides"])
    );
    for (const id of ["notifications", "profile", "portfolio", "wallet", "settings"]) {
      expect(links.some((l: { id: string }) => l.id === id)).toBe(false);
    }
    expect(links.some((l: { href: string }) => l.href === "/api/corporations/mine")).toBe(false);
    // No staff section for a regular player.
    expect(more.sections.some((s: { id: string }) => s.id.startsWith("staff"))).toBe(false);
  });

  it("shows page counts on native tabs and sheet rows", async () => {
    mocks.alerts.mockResolvedValue({
      pendingVotes: 2,
      alerts: [{ page: "/corporation/7" }, { page: "/actions" }, { page: "/actions" }],
    });
    const body = await (await GET(request())).json();
    expect(body.sheets.more.sections.flatMap((s: { links: unknown[] }) => s.links)).toContainEqual(
      expect.objectContaining({
        id: "pendingVotes",
        label: "2 votes to review",
        href: "/notifications?segment=action",
      })
    );
    expect(body.tabs[0].label).toBe("Company (1)");
    expect(body.tabs[3].label).toBe("Actions (2)");
    const rows = body.sheets.campaign.sections.flatMap((s: { links: unknown[] }) => s.links);
    expect(rows).toContainEqual(
      expect.objectContaining({ href: "/actions", label: expect.stringMatching(/\(2\)$/) })
    );
  });

  it("offers a country switcher and follows ?country=", async () => {
    const body = await (await GET(request("?country=uk"))).json();
    expect(body.tabs[2]).toMatchObject({ label: "United Kingdom", sheet: "nation" });
    const switcher = body.sheets.nation.sections[0];
    expect(switcher.id).toBe("switch-country");
    expect(switcher.links.map((l: { href: string }) => l.href)).toEqual([
      "/country/us",
      "/country/uk",
    ]);
  });

  it("uses the home-region elections link only in the matching country", async () => {
    const links = async (query = "") => {
      mocks.clientNav.mockResolvedValue(Response.json(navBody));
      const body = await (await GET(request(query))).json();
      return body.sheets.nation.sections.flatMap((section: { links: { href: string }[] }) =>
        section.links.map((link) => link.href)
      );
    };
    expect(await links()).toContain("/country/us/elections?state=NY");
    expect(await links("?country=uk")).toContain("/country/uk/elections");
  });

  it("ignores a country that is not enabled", async () => {
    const body = await (await GET(request("?country=ZZ"))).json();
    expect(body.tabs[2].label).toBe("United States");
  });

  it("returns no tabs for a signed-in player with no character", async () => {
    mocks.clientNav.mockResolvedValue(Response.json({ ...navBody, hasCharacter: false }));
    const body = await (await GET(request())).json();
    expect(body).toEqual({ version: 1, tabs: [], sheets: {} });
  });

  it("swaps company for market without a company and drops Actions in imperial mode", async () => {
    mocks.clientNav.mockResolvedValue(
      Response.json({ ...navBody, myCorporationId: null, isImperialMode: true })
    );
    const body = await (await GET(request())).json();
    expect(body.tabs.map((tab: { id: string }) => tab.id)).toEqual([
      "market",
      "state",
      "nation",
      "profile",
      "more",
    ]);
  });

  it("adds the staff section for staff", async () => {
    mocks.clientNav.mockResolvedValue(
      Response.json({ ...navBody, user: { ...navBody.user, isAdmin: true } })
    );
    const body = await (await GET(request())).json();
    expect(body.sheets.more.sections.some((s: { id: string }) => s.id.startsWith("staff"))).toBe(
      true
    );
  });

  it("applies the saved group order for every grouped-cards player, opted in or not", async () => {
    type Section = { id: string; links: { id: string }[] };
    const sheetSections = (body: { sheets: Record<string, { sections: Section[] }> }) =>
      body.sheets.nation.sections;
    const plain = await (await GET(request())).json();
    // Sheet sections are keyed menu:group, the same key the saved order uses.
    const section = sheetSections(plain).find(
      (s: Section) => s.id.startsWith("nation:") && s.links.length > 2
    )!;
    const ids = section.links.map((link) => link.id);
    const reversed = [...ids].reverse();
    const withOrder = (user: Record<string, unknown>) =>
      Response.json({
        ...navBody,
        user: {
          ...navBody.user,
          ...user,
          navCustomization: { pinned: [], order: { [section.id]: reversed } },
        },
      });
    const linkIds = async () => {
      const body = await (await GET(request())).json();
      return sheetSections(body)
        .find((s: Section) => s.id === section.id)!
        .links.map((link: { id: string }) => link.id);
    };

    // No layout saved and experimental features off: grouped cards by default.
    mocks.clientNav.mockResolvedValue(withOrder({ experimentalFeatures: false }));
    expect(await linkIds()).toEqual(reversed);

    // A player who picked the standard menus keeps the default order.
    mocks.clientNav.mockResolvedValue(
      withOrder({ experimentalFeatures: false, desktopNavigationLayout: "standard" })
    );
    expect(await linkIds()).toEqual(ids);
  });

  it("strips external Patreon purchase links for iOS store app user agents", async () => {
    const iosReq = new Request("http://localhost/api/mobile-dock", {
      headers: {
        "user-agent":
          "Mozilla/5.0 (iPhone; CPU iPhone OS 18_0 like Mac OS X) Mobile/15E148 AHDClient-Mobile/2.13.2 AHDClientNativeStatus/1",
      },
    });
    const body = await (await GET(iosReq)).json();
    const allLinks = Object.values(
      body.sheets as Record<string, { sections: { links: { id: string; href: string }[] }[] }>
    )
      .flatMap((sheet) => sheet.sections)
      .flatMap((section) => section.links);
    expect(allLinks.some((link) => link.id === "patreon")).toBe(false);
    const parsed = allLinks.map((link) => new URL(link.href, "https://www.ahousedividedgame.com"));
    expect(
      parsed.some((url) => url.hostname === "patreon.com" || url.hostname.endsWith(".patreon.com"))
    ).toBe(false);
    expect(
      parsed.some(
        (url) =>
          (url.hostname === "lakesidegames.net" || url.hostname.endsWith(".lakesidegames.net")) &&
          url.pathname.replace(/\/+$/, "") === "/supporters"
      )
    ).toBe(false);
  });

  it("passes a client-nav failure through, uncached", async () => {
    mocks.clientNav.mockResolvedValue(Response.json({ error: "boom" }, { status: 500 }));
    const response = await GET(request());
    expect(response.status).toBe(500);
    expect(response.headers.get("cache-control")).toBe("no-store");
  });

  it("exposes character switch and second-profile links in More and structured profiles when enabled", async () => {
    mocks.clientNav.mockResolvedValue(
      Response.json({
        ...navBody,
        canCreateSecondProfile: true,
        adminCharacters: [
          {
            id: "660000000000000000000001",
            name: "Pat Doe",
            countryId: "US",
            detail: "Senator",
            isActive: true,
          },
        ],
      })
    );
    const oneCharBody = await (await GET(request())).json();
    expect(oneCharBody.profiles).toEqual({
      canCreateSecondProfile: true,
      switchPath: "/api/auth/active-character",
      characters: [
        {
          id: "660000000000000000000001",
          name: "Pat Doe",
          countryId: "US",
          detail: "Senator",
          isActive: true,
        },
      ],
    });
    const moreLinks = oneCharBody.sheets.more.sections.flatMap(
      (s: { links: { id: string; href: string }[] }) => s.links
    );
    expect(moreLinks).toContainEqual(
      expect.objectContaining({ id: "create-second-profile", href: "/create-character" })
    );

    mocks.clientNav.mockResolvedValue(
      Response.json({
        ...navBody,
        canCreateSecondProfile: false,
        adminCharacters: [
          {
            id: "660000000000000000000001",
            name: "Pat Doe",
            countryId: "US",
            isActive: true,
          },
          {
            id: "660000000000000000000002",
            name: "Pat UK",
            countryId: "UK",
            isActive: false,
          },
        ],
      })
    );
    const twoCharBody = await (await GET(request())).json();
    expect(twoCharBody.profiles.canCreateSecondProfile).toBe(false);
    expect(twoCharBody.profiles.characters).toHaveLength(2);
    const twoMoreLinks = twoCharBody.sheets.more.sections.flatMap(
      (s: { links: { id: string; href: string }[] }) => s.links
    );
    expect(twoCharBody.profiles.switchPath).toBe("/api/auth/active-character");
    expect(twoCharBody.profiles.characters.map((c: { id: string }) => c.id)).toEqual([
      "660000000000000000000001",
      "660000000000000000000002",
    ]);
    expect(twoMoreLinks.some((l: { id: string }) => l.id.startsWith("switch-char:"))).toBe(false);
  });
});
