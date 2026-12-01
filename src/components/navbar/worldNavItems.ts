import { type CountryId } from "@/lib/constants/countriesCore";
import { cabinetOfficeUrl } from "@/lib/urls";
import { getCountryMapPath } from "@/lib/country/mapPaths";

export type WorldNavSection = "corporate" | "personal" | "leaderboard" | "main";

export interface WorldNavItem {
  id: string;
  label: string;
  /** Message id under the "nav" namespace; renderers resolve via t(labelKey). */
  labelKey: string;
  href: string;
  section: WorldNavSection;
  show: boolean;
  /** Highlight as primary/corporate link */
  primary?: boolean;
  /**
   * Renders indented under the item with this id, which must be the one
   * immediately before it. A child is a specific instance of its parent — the
   * German Question is one crisis, not a peer of the crisis board — so it reads
   * as a sub-entry rather than as another destination competing with it.
   *
   * Purely presentational: the child is an ordinary link with its own `show`,
   * and hiding the parent does not hide it.
   */
  parentId?: string;
  /** Count shown beside the label; hidden when zero or absent. */
  badge?: number;
}

export interface WorldNavOpts {
  countryId?: string;
  cabinetOffice?: { positionId: string; positionName: string; countryCode: string } | null;
  myCorporationId?: number | null;
  myCorporationHasGroup?: boolean;
  myUnionId?: string | null;
  unionsEnabled?: boolean;
  /**
   * A settlement crisis is LIVE — not merely that the subsystem is switched on.
   * The German Question is admin-started and can be closed again, so the flag
   * alone would leave a link to an empty board standing for as long as the
   * feature is enabled.
   */
  settlementCrisisLive?: boolean;
  /** Crises where the viewer has an action available now. */
  crisisActionCount?: number;
}

/**
 * Pure builder for World navigation links. Consumed by WorldDropdown, classic
 * mobile World section, and ExperimentalNavbar.
 */
export function buildWorldNavItems({
  countryId = "US",
  cabinetOffice = null,
  myCorporationId = null,
  myCorporationHasGroup = false,
  myUnionId = null,
  unionsEnabled = false,
  settlementCrisisLive = false,
  crisisActionCount = 0,
}: WorldNavOpts): WorldNavItem[] {
  const country = countryId.toLowerCase();

  return [
    {
      id: "cabinetOffice",
      label: "Cabinet Office",
      labelKey: "menus.nation.cabinetOffice",
      href: cabinetOffice
        ? cabinetOfficeUrl(cabinetOffice.countryCode, cabinetOffice.positionId)
        : "",
      section: "personal",
      show: cabinetOffice != null,
    },
    {
      id: "myCorporation",
      label: "My Corporation",
      labelKey: "menus.world.myCorporation",
      href: "/api/corporations/mine",
      section: "corporate",
      show: myCorporationId != null,
      primary: true,
    },
    {
      id: "subsidiaryGroup",
      label: "Subsidiary Group",
      labelKey: "menus.world.subsidiaryGroup",
      href: "/corporation/" + myCorporationId + "/group",
      section: "corporate",
      show: myCorporationId != null && myCorporationHasGroup,
      parentId: "myCorporation",
    },
    {
      id: "myUnion",
      label: "My Union",
      labelKey: "menus.profile.myUnion",
      href: `/unions/${myUnionId}`,
      section: "corporate",
      show: unionsEnabled && myUnionId != null,
      primary: true,
    },
    {
      id: "nations",
      // The world map lives on the Nations page; say so, since "Country Map"
      // below is the player's own country.
      label: "Nations & World Map",
      labelKey: "menus.world.nations",
      href: "/world",
      section: "main",
      show: true,
    },
    {
      id: "map",
      label: "Country Map",
      labelKey: "menus.world.map",
      href: getCountryMapPath(countryId as CountryId),
      section: "main",
      show: true,
    },
    {
      id: "crises",
      label: "Crises",
      labelKey: "menus.world.crises",
      href: "/world/crises",
      section: "main",
      show: true,
      badge: crisisActionCount,
    },
    {
      // Nested under Crises: it IS a crisis, not a sibling of the crisis board.
      // Shown only while one is actually live — the question is admin-started
      // and can be closed again, so gating on the subsystem flag alone would
      // leave a link to an empty board standing indefinitely.
      id: "germanQuestion",
      label: "The German Question",
      labelKey: "menus.world.germanQuestion",
      href: "/world/german-question",
      section: "main",
      show: settlementCrisisLive,
      parentId: "crises",
    },
    {
      id: "conflicts",
      label: "Conflicts",
      labelKey: "menus.world.conflicts",
      href: "/world/crises?view=conflicts",
      section: "main",
      show: true,
    },
    {
      id: "internationalOrgs",
      label: "International Orgs",
      labelKey: "menus.world.internationalOrgs",
      href: "/world/international-organizations",
      section: "main",
      show: true,
    },
    {
      id: "sectors",
      label: "Sectors",
      labelKey: "menus.world.sectors",
      href: "/sectors",
      section: "main",
      show: true,
    },
    {
      id: "unions",
      label: "Unions",
      labelKey: "menus.world.unions",
      href: "/unions",
      section: "main",
      show: unionsEnabled,
    },
    {
      id: "stockMarket",
      label: "The Market",
      labelKey: "menus.world.stockMarket",
      href: "/market",
      section: "main",
      show: true,
    },
    {
      id: "governmentContracts",
      label: "Government Contracts",
      labelKey: "menus.world.governmentContracts",
      href: "/country/" + country + "/government-contracts",
      section: "main",
      show: true,
    },
    {
      id: "forex",
      label: "Currency Exchange",
      labelKey: "menus.world.forex",
      href: "/forex/global",
      section: "main",
      show: true,
    },
    {
      id: "trade",
      label: "Trade",
      labelKey: "menus.world.trade",
      href: "/world/trade",
      section: "main",
      show: true,
    },
    {
      id: "news",
      label: "News",
      labelKey: "menus.world.news",
      href: `/news?country=${country}`,
      section: "main",
      show: true,
    },
    {
      id: "imf",
      label: "IMF",
      labelKey: "menus.world.imf",
      href: "/international/imf",
      section: "main",
      show: true,
    },
    {
      id: "banking",
      label: "Banking",
      labelKey: "menus.world.banking",
      href: "/banking",
      section: "main",
      show: true,
    },
  ];
}

export function visibleWorldNavItems(opts: WorldNavOpts): WorldNavItem[] {
  return buildWorldNavItems(opts).filter((i) => i.show);
}

// ── Mobile category grouping ────────────────────────────────────────────────
//
// `WORLD_NAV_GROUPS` is the ordered, data-driven source of group order and
// in-group item order for the mobile World drawer's collapsible categories.
// The desktop World dropdown renders `worldSubItems` directly and does not
// consume this grouping. To reorder traffic, edit the group entries or the
// `itemIds` arrays within a group.
export type WorldNavGroupId = "diplomacy" | "economy" | "other";

export interface WorldNavGroup {
  id: WorldNavGroupId;
  title: "Diplomacy" | "Economy" | "Other";
  /** Message id under the "nav" namespace for the group header. */
  titleKey: string;
  items: WorldNavItem[];
}

interface WorldNavGroupDef {
  id: WorldNavGroupId;
  title: WorldNavGroup["title"];
  titleKey: string;
  /** `WorldNavItem.id`s belonging to this group, in display order. */
  itemIds: string[];
}

// Group and item order follows measured traffic, as % of all site pageviews.
// Economy leads on Stock Market alone (2.82%, plus 0.82% country-scoped);
// everything in Diplomacy is under 0.4%.
const WORLD_NAV_GROUPS: WorldNavGroupDef[] = [
  {
    id: "economy",
    title: "Economy",
    titleKey: "menus.world.groups.economy",
    // IMF sits here rather than Diplomacy — it's the world's central-bank
    // equivalent, mirroring how the Nation section's Economy group carries
    // the country's own central bank.
    // Stock Market 2.82% > Sectors 0.40% > Currency Exchange 0.35% >
    // Trade 0.10%; Banking, IMF and Unions are below the measurement floor.
    // Banking replaces the nation-details central-bank link as the world entry.
    itemIds: [
      "stockMarket",
      "governmentContracts",
      "sectors",
      "forex",
      "trade",
      "banking",
      "imf",
      "unions",
    ],
  },
  {
    id: "diplomacy",
    title: "Diplomacy",
    titleKey: "menus.world.groups.diplomacy",
    // Nations 0.32% > International Orgs 0.08% > Crises 0.06%. Map keeps
    // second place because it is the entry point to the region cluster.
    itemIds: ["nations", "map", "internationalOrgs", "crises", "germanQuestion", "conflicts"],
  },
  { id: "other", title: "Other", titleKey: "menus.world.groups.other", itemIds: ["news"] },
];

/**
 * Groups visible World nav items into the mobile drawer's three collapsible
 * categories (Economy / Diplomacy / Other). Personal shortcuts
 * are intentionally excluded — they are pinned links surfaced separately
 * via {@link looseWorldNavItems} above the grouped categories (mirrors the
 * Nation section's loose Home Nation / My Party links above its groups).
 * Empty groups (e.g. Diplomacy with `conflicts` hidden) are dropped.
 */
export function buildWorldNavSections(items: WorldNavItem[]): WorldNavGroup[] {
  const byId = new Map(items.map((item) => [item.id, item]));
  return WORLD_NAV_GROUPS.map(({ id, title, titleKey, itemIds }) => ({
    id,
    title,
    titleKey,
    items: itemIds
      .map((itemId) => byId.get(itemId))
      .filter((item): item is WorldNavItem => item != null),
  })).filter((group) => group.items.length > 0);
}

/** Ungrouped, personal World items shown above the collapsible categories. */
export function looseWorldNavItems(items: WorldNavItem[]): WorldNavItem[] {
  return items.filter((item) => item.section === "corporate" || item.section === "personal");
}
