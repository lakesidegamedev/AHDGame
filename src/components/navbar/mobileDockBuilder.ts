/**
 * The phone dock as plain data: tabs, sheets, which tab is lit. No React, so the
 * web dock (useMobileDockModel) and GET /api/mobile-dock share one source of truth
 * for the tabs, the sheet sections and the visibility rules.
 */
import { INBOX_ACTIONS_PATH } from "@/lib/inbox/limits";
import { type CountryId } from "@/lib/constants/countriesCore";
import { countryUrl, regionUrl } from "@/lib/urls";
import { RP_MACRO_REGIONS } from "@/lib/world/rp/rpModeManifest";
import type { DesktopNavLink, DesktopNavMenu } from "./desktopNavModel";
import { makeDesktopLink, type NavTranslator } from "./dockMenus";
import type { PixelNavIconName } from "./PixelNavIcon";
import { buildCampaignNavMenu, isCampaignNavActive } from "./campaignNav";

/**
 * True when a player's home state is the single `*_ALL` macro-region wrapping
 * an entire Realpolitik Mode country (so State and Country navigation merge
 * into one unified Country tab/menu). Multi-region countries and full-mode
 * worlds always return false.
 */
export function isSingleRegionHomeState(
  homeState?: { id: string; countryId: string } | null
): boolean {
  if (!homeState || typeof homeState.id !== "string") return false;
  if (!homeState.id.endsWith("_ALL")) return false;
  const upperCountry = homeState.countryId.toUpperCase();
  const regions = RP_MACRO_REGIONS[upperCountry];
  if (regions) {
    return regions.length === 1 && homeState.id === `${upperCountry}_ALL`;
  }
  return true;
}

export type DockSheetKey = "state" | "nation" | "campaign" | "more";

/** Every sheet, in the order a client lays them out. */
export const DOCK_SHEET_KEYS: readonly DockSheetKey[] = ["state", "nation", "campaign", "more"];

export type DockIconSpec =
  | { kind: "pixel"; name: PixelNavIconName }
  /** The nation tab shows the country's flag on the web; the API sends the flag pixel icon. */
  | { kind: "flag"; country: CountryId }
  /** The four-square More icon. */
  | { kind: "grid" };

export interface DockTabSpec {
  id: string;
  label: string;
  /** A label that fits a narrow native tab (the web dock shows `label`). */
  shortLabel?: string;
  icon: DockIconSpec;
  href?: string;
  sheet?: DockSheetKey;
  /** Lit for the current pathname. Always false when no pathname is given. */
  active: boolean;
  /** Path prefixes that light this tab, for clients that track the URL themselves. */
  activePrefixes: string[];
}

export interface DockSectionSpec {
  id: string;
  /** Section heading; omitted when the sheet holds one section. */
  title?: string;
  menu: DesktopNavMenu;
  shortcutsLabel: string;
}

export interface DockSheetSpec {
  title: string;
  /** Nations the player can switch to. Present only when there is more than one. */
  switchCountries?: { country: CountryId; label: string; href: string; current: boolean }[];
  switchLabel: string;
  sections: DockSectionSpec[];
}

export interface MobileDockCharacter {
  id: string;
  name: string;
  countryId: string;
  detail?: string;
  isActive: boolean;
}

export interface MobileDockProfilesSpec {
  canCreateSecondProfile: boolean;
  characters: MobileDockCharacter[];
}

export interface MobileDockSpec {
  tabs: DockTabSpec[];
  sheets: Partial<Record<DockSheetKey, DockSheetSpec>>;
  profiles?: MobileDockProfilesSpec;
}

/** The More tab's four-square icon as an 11x11 bitmap. */
export const DOCK_MORE_ICON_GRID: readonly string[] = [
  "00000000000",
  "01111011110",
  "01111011110",
  "01111011110",
  "01111011110",
  "00000000000",
  "01111011110",
  "01111011110",
  "01111011110",
  "01111011110",
  "00000000000",
];

type MenuKey = "state" | "nation" | "world" | "help" | "staff";

export interface MobileDockInput {
  t: NavTranslator;
  /** Current path; leave empty when the caller tracks the URL itself. */
  pathname: string;
  pageCountry: CountryId;
  countryName: (id: CountryId) => string;
  homeState?: { id: string; name: string; countryId: string };
  myCorporationId?: number | null;
  isImperialMode: boolean;
  singleplayer: boolean;
  unreadCount: number;
  pendingVotes?: number;
  profileDisplayName: string;
  switchableCountries: CountryId[];
  /** Characters on this account when multi-profile switching or creation is available. */
  characters?: MobileDockCharacter[];
  canCreateSecondProfile?: boolean;
  /** Web dock: switch to another character with a POST on tap. */
  onSwitchCharacter?: (characterId: string) => void;
  /** The navbar's menus, already in the player's saved order. */
  menus: Partial<Record<MenuKey, DesktopNavMenu>>;
}

function pathActive(pathname: string, href: string): boolean {
  const base = href.split("?")[0]!;
  return !!pathname && (pathname === base || pathname.startsWith(base + "/"));
}

/**
 * Tabs follow phone traffic: company (or the market without one), home state,
 * nation, Campaign (Actions and the Campaign Manager), then More. Every
 * destination the standard phone menu offers stays reachable from a sheet.
 */
function overviewInGroups(menu: DesktopNavMenu): boolean {
  const href = menu.overview.href;
  if (!href) return false;
  return menu.groups.some((group) => group.items.some((item) => item.href === href));
}

/**
 * Remove duplicate links within a dock menu and any links already shown in a
 * primary tab or a more specific sheet. Preserves group order and drops empty
 * groups.
 */
function dedupeDockMenu(menu: DesktopNavMenu, dropHrefs?: ReadonlySet<string>): DesktopNavMenu {
  const seen = new Set<string>(dropHrefs);
  if (menu.overview.href && !overviewInGroups(menu)) {
    seen.add(menu.overview.href);
  }
  const keep = (items: DesktopNavLink[]) =>
    items.filter((item) => {
      if (!item.href) return true;
      if (seen.has(item.href)) return false;
      seen.add(item.href);
      return true;
    });
  return {
    ...menu,
    shortcuts: keep(menu.shortcuts),
    groups: menu.groups
      .map((group) => ({ ...group, items: keep(group.items) }))
      .filter((group) => group.items.length > 0),
  };
}

function menuHrefsById(menu: DesktopNavMenu | undefined, ids: ReadonlySet<string>): string[] {
  if (!menu) return [];
  const all = [menu.overview, ...menu.shortcuts, ...menu.groups.flatMap((group) => group.items)];
  return all.flatMap((item) => (item.href && ids.has(item.id) ? [item.href] : []));
}

export function buildMobileDock({
  t,
  pathname,
  pageCountry,
  countryName,
  homeState,
  myCorporationId,
  isImperialMode,
  singleplayer,
  unreadCount: _unreadCount,
  pendingVotes = 0,
  profileDisplayName: _profileDisplayName,
  switchableCountries,
  characters,
  canCreateSecondProfile = false,
  onSwitchCharacter,
  menus,
}: MobileDockInput): MobileDockSpec {
  const link = makeDesktopLink(t);
  const singleRegionCountry = isSingleRegionHomeState(homeState);
  const stateHref = homeState ? regionUrl(homeState.countryId, homeState.id) : null;
  const onState = !!stateHref && pathActive(pathname, stateHref);
  const companyHref = myCorporationId != null ? "/api/corporations/mine" : null;
  const nationName = countryName(pageCountry);
  const nationHref = countryUrl(pageCountry);

  const tabs: DockTabSpec[] = [
    companyHref
      ? {
          id: "company",
          label: t("dock.company"),
          icon: { kind: "pixel", name: "briefcase" },
          href: companyHref,
          active: pathActive(pathname, `/corporation/${myCorporationId}`),
          activePrefixes: [`/corporation/${myCorporationId}`],
        }
      : {
          id: "market",
          label: t("dock.market"),
          icon: { kind: "pixel", name: "chart" },
          href: "/market",
          active: pathActive(pathname, "/market") || pathActive(pathname, "/stockmarket"),
          activePrefixes: ["/market", "/stockmarket"],
        },
  ];
  if (homeState && menus.state && !singleRegionCountry) {
    tabs.push({
      id: "state",
      label: homeState.name,
      icon: { kind: "pixel", name: "map" },
      sheet: "state",
      active: onState,
      activePrefixes: [stateHref!.split("?")[0]!],
    });
  }
  tabs.push({
    id: "nation",
    label: nationName,
    shortLabel: t("dock.nation"),
    icon: { kind: "flag", country: pageCountry },
    sheet: "nation",
    active: singleRegionCountry
      ? onState || pathActive(pathname, nationHref) || pathActive(pathname, "/pacs")
      : !onState && (pathActive(pathname, nationHref) || pathActive(pathname, "/pacs")),
    activePrefixes:
      singleRegionCountry && stateHref
        ? [nationHref.split("?")[0]!, stateHref.split("?")[0]!, "/pacs"]
        : [nationHref.split("?")[0]!, "/pacs"],
  });
  // The Campaign tab keeps the Actions slot (and id) and opens a sheet with
  // Actions and the Campaign Manager.
  if (!isImperialMode)
    tabs.push({
      id: "actions",
      label: t("campaignMenu.actions"),
      icon: { kind: "pixel", name: "bolt" },
      sheet: "campaign",
      active: !!pathname && isCampaignNavActive(pathname),
      activePrefixes: ["/actions", "/campaign-manager"],
    });
  tabs.push({
    id: "profile",
    label: t("dock.profile"),
    icon: { kind: "pixel", name: "people" },
    href: "/profile",
    active: !!pathname && (pathActive(pathname, "/profile") || pathActive(pathname, "/portfolio")),
    activePrefixes: ["/profile", "/portfolio"],
  });
  tabs.push({
    id: "more",
    label: t("dock.more"),
    icon: { kind: "grid" },
    sheet: "more",
    active: false,
    activePrefixes: [],
  });

  const switchLabel = t("dock.switchCountry");
  const shortcutsLabel = t("desktop.shortcuts");
  const sheets: Partial<Record<DockSheetKey, DockSheetSpec>> = {};
  const nationDropForState = new Set(menuHrefsById(menus.nation, new Set(["cabinetOffice"])));
  const worldDrop = new Set<string>([
    ...(companyHref ? [companyHref] : ["/market"]),
    ...menuHrefsById(menus.nation, new Set(["cabinetOffice", "map"])),
  ]);
  if (!isImperialMode)
    sheets.campaign = {
      title: t("campaignMenu.actions"),
      switchLabel,
      sections: [{ id: "campaign", menu: buildCampaignNavMenu(t), shortcutsLabel }],
    };
  if (homeState && menus.state && !singleRegionCountry)
    sheets.state = {
      title: homeState.name,
      switchLabel,
      sections: [
        { id: "state", menu: dedupeDockMenu(menus.state, nationDropForState), shortcutsLabel },
      ],
    };
  if (menus.nation) {
    const localLinksForSingleRegion: DesktopNavLink[] = [];
    if (singleRegionCountry && homeState && stateHref) {
      const stateMenuLinks = menus.state
        ? [
            ...menus.state.groups.flatMap((group) => group.items),
            ...menus.state.shortcuts,
          ]
        : [];
      const seenLocalHrefs = new Set<string>();
      for (const item of stateMenuLinks) {
        if (!item.href) continue;
        if (item.id === "stateElections" || item.id === "elections") continue;
        if (item.href.includes("sub=elections")) continue;
        if (item.id === "overview" || item.id === "legislature") continue;
        if (seenLocalHrefs.has(item.href)) continue;
        seenLocalHrefs.add(item.href);
        if (
          item.id === "stateParty" ||
          item.id === "economy" ||
          item.id === "governorOffice" ||
          item.id === "myElection" ||
          item.href.includes("/party/") ||
          item.href.includes("tab=economy")
        ) {
          localLinksForSingleRegion.push(
            item.id === "economy"
              ? { ...item, label: "Local Market / Sectors" }
              : item
          );
        }
      }
      const economyHref = `${stateHref}?tab=economy`;
      if (!seenLocalHrefs.has(economyHref)) {
        localLinksForSingleRegion.unshift(
          link("localEconomy", "Local Market / Sectors", economyHref)
        );
      }
    }
    const nationMenu = dedupeDockMenu(menus.nation);
    const mergedNationMenu: DesktopNavMenu =
      localLinksForSingleRegion.length > 0
        ? {
            ...nationMenu,
            groups: [
              ...nationMenu.groups,
              {
                id: "local",
                label: "Local",
                items: localLinksForSingleRegion,
              },
            ],
          }
        : nationMenu;
    sheets.nation = {
      title: nationName,
      switchLabel,
      switchCountries:
        switchableCountries.length > 1
          ? switchableCountries.map((country) => ({
              country,
              label: countryName(country),
              href: countryUrl(country),
              current: country === pageCountry,
            }))
          : undefined,
      sections: [{ id: "nation", menu: mergedNationMenu, shortcutsLabel }],
    };
  }

  // Profile, Notifications, Portfolio, Wallet and Settings live in the top
  // utility bar (bell + avatar menu) on both mobile web and the phone app.
  // Keep only non-duplicated extras here.
  const extrasLinks: DesktopNavLink[] = [
    ...(pendingVotes > 0 && !isImperialMode
      ? [
          link(
            "pendingVotes",
            t("pageAlerts.pendingVotes", { count: pendingVotes }),
            INBOX_ACTIONS_PATH,
            { icon: "bell" }
          ),
        ]
      : []),
    ...(!singleplayer
      ? [link("contests", t("common.contests"), "/contests", { icon: "star" })]
      : []),
    link("whatsNew", t("dock.whatsNew"), "/changelog", { icon: "sparkle" }),
  ];
  const profileList = characters ?? [];
  const showProfilesSection = !singleplayer && (profileList.length > 1 || canCreateSecondProfile);
  const profileSectionLinks: DesktopNavLink[] = showProfilesSection
    ? [
        ...profileList.flatMap((char): DesktopNavLink[] => {
          if (char.isActive && !isImperialMode) {
            return [
              link(
                `active-char:${char.id}`,
                `${char.name} (${char.countryId}) · ${t("common.active")}`,
                "/profile",
                { icon: "people" }
              ),
            ];
          }
          // Switching is a POST on tap, never an href: a GET link (or a
          // Next.js prefetch of it) changed character without a tap.
          if (!onSwitchCharacter) return [];
          return [
            link(`switch-char:${char.id}`, `${char.name} (${char.countryId})`, undefined, {
              icon: "flag",
              onSelect: () => onSwitchCharacter(char.id),
            }),
          ];
        }),
        ...(canCreateSecondProfile
          ? [
              link("create-second-profile", "+ Create second profile", "/create-character", {
                icon: "people",
              }),
            ]
          : []),
      ]
    : [];

  sheets.more = {
    title: t("dock.everything"),
    switchLabel,
    sections: [
      {
        id: "extras",
        title: t("dock.more"),
        shortcutsLabel,
        menu: {
          title: t("dock.more"),
          overview: extrasLinks[0]!,
          shortcuts: [],
          groups: [{ id: "extras", label: t("dock.more"), items: extrasLinks }],
        },
      },
      ...(profileSectionLinks.length > 0
        ? [
            {
              id: "characters",
              title: t("userMenu.characters"),
              shortcutsLabel,
              menu: {
                title: t("userMenu.characters"),
                overview: profileSectionLinks[0]!,
                shortcuts: [],
                groups: [
                  {
                    id: "characters",
                    label: t("userMenu.characters"),
                    items: profileSectionLinks,
                  },
                ],
              },
            },
          ]
        : []),
      ...(["world", "help", "staff"] as const).flatMap((key) => {
        const menu = menus[key];
        if (!menu) return [];
        const cleaned = dedupeDockMenu(menu, key === "world" ? worldDrop : undefined);
        return [{ id: key, title: cleaned.title, menu: cleaned, shortcutsLabel }];
      }),
    ],
  };
  return {
    tabs,
    sheets,
    ...(showProfilesSection
      ? {
          profiles: {
            canCreateSecondProfile,
            characters: profileList,
          },
        }
      : {}),
  };
}
