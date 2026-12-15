import { describe, expect, it } from "vitest";
import { createTranslator } from "next-intl";
import { buildDesktopMenus, type NavTranslator } from "./dockMenus";
import { menuDestinations } from "./desktopNavModel";
import { buildNationalDetailsSections } from "./nationDetailsSections";
import { buildStaffNavItems } from "./staffNavItems";
import { buildWorldNavItems, buildWorldNavSections } from "./worldNavItems";
import { buildProfileNavItems } from "./profileNavItems";
import enCatalog from "../../../messages/en/nav.json";
import deCatalog from "../../../messages/de/nav.json";

function resolveMessage(catalog: unknown, key: string): unknown {
  return key
    .split(".")
    .reduce<unknown>(
      (node, part) => (node as Record<string, unknown> | undefined)?.[part],
      (catalog as { nav: unknown }).nav
    );
}

describe("nav link inventory parity", () => {
  it("world builder includes desktop WorldDropdown core routes", () => {
    const hrefs = buildWorldNavItems({
      countryId: "US",
      myCorporationId: 1,
      myUnionId: "u1",
      unionsEnabled: true,
      settlementCrisisLive: true,
    })
      .filter((i) => i.show)
      .map((i) => i.href);

    expect(hrefs).not.toContain("/world/legacy");
    expect(hrefs).toContain("/world/trade");
    expect(hrefs).toContain("/world/crises?view=conflicts");
    expect(hrefs).toContain("/unions");
    expect(hrefs).toContain("/unions/u1");
    expect(hrefs).toContain("/api/corporations/mine");
    expect(hrefs).toContain("/world/german-question");
  });

  it("staff builder matches canonical staff routes", () => {
    // Unfiltered: Ops Dashboard visibility depends on NEXT_PUBLIC_OPS_DASHBOARD_URL,
    // covered in staffNavItems.test.ts. The inventory only guards the route list.
    const labels = buildStaffNavItems({ isAdmin: true, isModerator: true }).map((i) => i.label);

    expect(labels).toContain("Control Panel");
    expect(labels).toContain("Ops Dashboard");
  });

  it.each([
    ["US", "/country/us/legislature"],
    ["UK", "/country/uk/legislature"],
  ] as const)("the %s Nation menu links to its legislature", (country, href) => {
    const items = buildNationalDetailsSections(country).flatMap((section) => section.items);
    expect(items.find((item) => item.id === "legislature")?.href).toBe(href);
  });

  it("national details sections cover government and economy routes", () => {
    const hrefs = buildNationalDetailsSections("US")
      .flatMap((s) => s.items)
      .map((i) => i.href);

    expect(hrefs.some((h) => h.includes("legislature") || h.includes("congress"))).toBe(true);
    expect(hrefs.some((h) => h.includes("economy") || h.includes("budget"))).toBe(true);
  });

  it.each([
    ["en", enCatalog],
    ["de", deCatalog],
  ] as const)(
    "the US Nation menu exposes election and political tools in %s",
    (locale, messages) => {
      const translator = createTranslator({
        locale,
        messages,
        namespace: "nav",
        onError: (error) => {
          throw error;
        },
      });
      const t: NavTranslator = Object.assign(
        (key: string, values?: Record<string, string | number>) =>
          translator(key as Parameters<typeof translator>[0], values),
        { has: (key: string) => translator.has(key as Parameters<typeof translator.has>[0]) }
      );
      const { nation } = buildDesktopMenus({
        t,
        build: (key) => key === "nation",
        showProfile: true,
        pageCountry: "US",
        userCountry: "US",
        countryName: () => "United States",
        nationalDetailSections: buildNationalDetailsSections("US"),
        stateLegislatureLabel: "",
        staffSubItems: [],
        showWiki: false,
      });
      expect(nation).toBeDefined();
      expect(menuDestinations(nation!)).toEqual(
        expect.arrayContaining([
          "/country/us/legislature",
          "/country/us/elections",
          "/country/us/politicians",
          "/political-operations",
        ])
      );
      expect(nation?.shortcuts).toEqual(
        expect.arrayContaining([
          expect.objectContaining({
            href: "/political-operations",
            label: t("menus.nation.myPoliticalOperations"),
          }),
        ])
      );
    }
  );

  it("every builder labelKey/titleKey resolves in the en and de catalogs", () => {
    const worldItems = buildWorldNavItems({
      countryId: "US",
      myCorporationId: 1,
      unionsEnabled: true,
    });
    const nationSections = buildNationalDetailsSections("US", {
      activePresidentElection: { id: "e1", seatId: "US-president" },
      hasActiveReferendumCampaign: true,
      unionsEnabled: true,
    });
    const keys = [
      ...worldItems.map((i) => i.labelKey),
      ...buildWorldNavSections(worldItems).map((g) => g.titleKey),
      ...buildStaffNavItems({ isAdmin: true, isModerator: true }).map((i) => i.labelKey),
      ...buildProfileNavItems({
        myCorporationId: 1,
        myUnionId: "u1",
        unionsEnabled: true,
      }).map((i) => i.labelKey),
      ...nationSections.flatMap((s) => [
        s.titleKey,
        ...s.items.map((i) => i.labelKey).filter((k): k is string => !!k),
      ]),
    ];
    expect(keys.length).toBeGreaterThan(30);
    for (const key of keys) {
      expect(typeof resolveMessage(enCatalog, key), `en missing ${key}`).toBe("string");
      expect(typeof resolveMessage(deCatalog, key), `de missing ${key}`).toBe("string");
    }
  });
});
