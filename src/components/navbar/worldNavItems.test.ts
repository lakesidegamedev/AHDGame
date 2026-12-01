import { describe, expect, it } from "vitest";
import {
  buildWorldNavItems,
  buildWorldNavSections,
  looseWorldNavItems,
  visibleWorldNavItems,
} from "./worldNavItems";

describe("buildWorldNavItems", () => {
  it("keeps world routes without duplicating the Contests Hall of Fame", () => {
    const items = visibleWorldNavItems({ countryId: "US" });
    const labels = items.map((i) => i.label);
    expect(labels).not.toContain("Hall of Fame");
    expect(labels).toContain("Trade");
    expect(labels).toContain("Nations & World Map");
  });

  it("always shows conflicts and gates unions behind its feature flag", () => {
    const off = visibleWorldNavItems({ unionsEnabled: false });
    expect(off.map((i) => i.id)).toContain("conflicts");
    expect(off.map((i) => i.id)).not.toContain("unions");

    const on = visibleWorldNavItems({ unionsEnabled: true });
    expect(on.map((i) => i.id)).toContain("conflicts");
    expect(on.map((i) => i.id)).toContain("unions");
  });

  it("badges Crises with the viewer's available action count", () => {
    const crises = (n?: number) =>
      visibleWorldNavItems({ crisisActionCount: n }).find((i) => i.id === "crises");
    expect(crises(3)?.badge).toBe(3);
    expect(crises()?.badge).toBe(0);
  });

  it("shows the cabinet holder's office in its own country", () => {
    expect(
      visibleWorldNavItems({ countryId: "US" }).find((item) => item.id === "cabinetOffice")
    ).toBeUndefined();
    const items = visibleWorldNavItems({
      countryId: "US",
      cabinetOffice: { countryCode: "UK", positionId: "chancellor", positionName: "Chancellor" },
    });
    expect(items.find((item) => item.id === "cabinetOffice")?.href).toBe(
      "/country/uk/executive/cabinet/chancellor/office"
    );
    expect(looseWorldNavItems(items).map((item) => item.id)).toContain("cabinetOffice");
    expect(
      buildWorldNavSections(items).flatMap((group) => group.items.map((item) => item.id))
    ).not.toContain("cabinetOffice");
  });

  it("shows corporation link only when CEO", () => {
    const without = visibleWorldNavItems({ myCorporationId: null });
    expect(without.map((i) => i.id)).not.toContain("myCorporation");

    const withCorp = visibleWorldNavItems({ myCorporationId: 42 });
    const corp = withCorp.find((i) => i.id === "myCorporation");
    expect(corp?.href).toBe("/api/corporations/mine");
    expect(corp?.primary).toBe(true);
  });

  it.each([undefined, false])(
    "hides the Group link without confirmed membership (%s)",
    (membership) => {
      const items = visibleWorldNavItems({
        myCorporationId: 42,
        myCorporationHasGroup: membership,
      });
      expect(items.map((i) => i.id)).toContain("myCorporation");
      expect(items.map((i) => i.id)).not.toContain("subsidiaryGroup");
    }
  );
  it("shows the Group link for a confirmed member, but never without a corporation", () => {
    expect(
      visibleWorldNavItems({ myCorporationId: 42, myCorporationHasGroup: true }).find(
        (i) => i.id === "subsidiaryGroup"
      )?.href
    ).toBe("/corporation/42/group");
    expect(visibleWorldNavItems({ myCorporationHasGroup: true }).map((i) => i.id)).not.toContain(
      "subsidiaryGroup"
    );
  });

  it("shows the player's union shortcut only while unions are enabled", () => {
    const off = visibleWorldNavItems({ myUnionId: "u1", unionsEnabled: false });
    expect(off.map((i) => i.id)).not.toContain("myUnion");

    const on = visibleWorldNavItems({ myUnionId: "u1", unionsEnabled: true });
    expect(on.find((i) => i.id === "myUnion")?.href).toBe("/unions/u1");
  });

  it("scopes news link to country", () => {
    const uk = buildWorldNavItems({ countryId: "UK" }).find((i) => i.id === "news");
    expect(uk?.href).toBe("/news?country=uk");
  });

  it("includes country-scoped map link", () => {
    const us = buildWorldNavItems({ countryId: "US" }).find((i) => i.id === "map");
    expect(us?.label).toBe("Country Map");
    expect(us?.href).toContain("/country/us");
  });

  it("names the world map destination on the Nations item", () => {
    const nations = buildWorldNavItems({ countryId: "US" }).find((i) => i.id === "nations");
    expect(nations?.label).toBe("Nations & World Map");
    expect(nations?.href).toBe("/world");
  });
});

describe("buildWorldNavSections / looseWorldNavItems", () => {
  it("puts personal organization shortcuts in the loose list, not any group", () => {
    const items = visibleWorldNavItems({
      myCorporationId: 42,
      myCorporationHasGroup: true,
      myUnionId: "u1",
      unionsEnabled: true,
    });
    const loose = looseWorldNavItems(items);
    expect(loose.map((i) => i.id)).toEqual(["myCorporation", "subsidiaryGroup", "myUnion"]);

    const groups = buildWorldNavSections(items);
    expect(groups.some((g) => g.items.some((i) => i.id === "myCorporation"))).toBe(false);
    expect(groups.some((g) => g.items.some((i) => i.id === "myUnion"))).toBe(false);
  });

  it("groups every non-loose visible item under exactly one category", () => {
    const items = visibleWorldNavItems({
      myCorporationId: 1,
      unionsEnabled: true,
    });
    const grouped = buildWorldNavSections(items).flatMap((g) => g.items.map((i) => i.id));
    const loose = looseWorldNavItems(items).map((i) => i.id);
    const accountedFor = new Set([...grouped, ...loose]);

    for (const item of items) {
      expect(accountedFor.has(item.id)).toBe(true);
    }
    // No duplicates across groups.
    expect(grouped.length).toBe(new Set(grouped).size);
  });

  it("drops a group entirely when all its items are hidden", () => {
    // Diplomacy's only feature-gated item is `conflicts`; with it off the
    // group still has other members, so assert on a case that actually
    // empties out: filter items down to just a corporate-only list.
    const groups = buildWorldNavSections([
      {
        id: "myCorporation",
        label: "My Corporation",
        labelKey: "menus.world.myCorporation",
        href: "/api/corporations/mine",
        section: "corporate",
        show: true,
      },
    ]);
    expect(groups).toEqual([]);
  });

  // Order is traffic-derived: Economy leads on Stock Market (2.82% of all
  // pageviews). See WORLD_NAV_GROUPS for the full breakdown.
  it("keeps group order stable: Economy, Diplomacy, Other", () => {
    const items = visibleWorldNavItems({ unionsEnabled: true });
    const titles = buildWorldNavSections(items).map((g) => g.title);
    expect(titles).toEqual(["Economy", "Diplomacy", "Other"]);
  });

  it("includes Banking in the Economy group", () => {
    const items = visibleWorldNavItems({ countryId: "US" });
    expect(items.map((i) => i.id)).toContain("banking");
    const economy = buildWorldNavSections(items).find((g) => g.id === "economy");
    expect(economy?.items.map((i) => i.id)).toContain("banking");
    expect(items.find((i) => i.id === "banking")?.href).toBe("/banking");
  });
});

describe("the German Question link", () => {
  it("is hidden while no crisis is live", () => {
    // Not gated on the subsystem flag: the question is admin-started and can be
    // closed again, so the flag alone would leave a link to an empty board.
    const items = visibleWorldNavItems({ settlementCrisisLive: false });
    expect(items.some((i) => i.id === "germanQuestion")).toBe(false);
  });

  it("appears once a crisis is live", () => {
    // The page shipped with no navigation entry at all, so it was reachable
    // only by typing the URL. This is the guard against that recurring.
    const items = visibleWorldNavItems({ settlementCrisisLive: true });
    expect(items.find((i) => i.id === "germanQuestion")?.href).toBe("/world/german-question");
  });

  it("nests under Crises, immediately after it", () => {
    // It IS a crisis, not a sibling of the crisis board, and a child must
    // follow its parent for the indent to read as a relationship.
    const items = visibleWorldNavItems({ settlementCrisisLive: true });
    const at = items.findIndex((i) => i.id === "germanQuestion");
    expect(items[at]?.parentId).toBe("crises");
    expect(items[at - 1]?.id).toBe("crises");
  });

  it("nests in the mobile drawer too, not only the dropdown", () => {
    const items = visibleWorldNavItems({ settlementCrisisLive: true });
    const diplomacy = buildWorldNavSections(items).find((g) => g.id === "diplomacy");
    const ids = diplomacy?.items.map((i) => i.id) ?? [];
    expect(ids).toContain("germanQuestion");
    expect(ids.indexOf("germanQuestion")).toBe(ids.indexOf("crises") + 1);
  });

  it("keeps Crises reachable in its own right", () => {
    // Nesting is presentational. The parent is still a link to the crisis board.
    const items = visibleWorldNavItems({ settlementCrisisLive: true });
    expect(items.find((i) => i.id === "crises")?.href).toBe("/world/crises");
  });
});
