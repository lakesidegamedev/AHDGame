import { ObjectId } from "mongodb";
import { loadDockAlerts } from "@/lib/notifications/loadPageAlerts";
import { NextResponse } from "next/server";
import { getTranslations } from "next-intl/server";
import { getDb } from "@/lib/mongodb";
import { handleRouteError, unauthorized } from "@/lib/api/errors";
import { GET as getClientNav } from "@/app/api/client-nav/route";
import { COUNTRY_ORDER, type CountryId } from "@/lib/constants/countriesCore";
import { getCountryDisplayName } from "@/lib/country/countryDisplayNames";
import { loadCountryNameOverrides } from "@/lib/country/countryIdentity";
import { getEnabledCountryIds } from "@/lib/countryAccess";
import { getGameStatePreset } from "@/lib/db/collections/gameState";
import { getReferendumCollection } from "@/lib/db/collections/referendum";
import { DEFAULT_SEED_PRESET } from "@/lib/constants/seedPreset";
import type { Election } from "@/lib/db/types/election";
import { desktopNavigationLayout } from "@/lib/navigation/desktopNavigationLayout";
import {
  applySavedOrder,
  navCustomization as parseNavCustomization,
  navGroupKey,
} from "@/lib/navigation/navCustomization";
import { mobileDockPayload, type MobileDockPayload } from "@/lib/navigation/mobileDockPayload";
import { isIosStoreAppUserAgent } from "@/lib/displayMode";
import {
  buildDesktopMenus,
  stateLegislatureLabelFor,
  type DesktopMenuKey,
  type NavTranslator,
} from "@/components/navbar/dockMenus";
import type { DesktopNavMenu } from "@/components/navbar/desktopNavModel";
import { buildMobileDock } from "@/components/navbar/mobileDockBuilder";
import { buildNationalDetailsSections } from "@/components/navbar/nationDetailsSections";
import { viewerIsSingleplayerOwner, visibleStaffNavItems } from "@/components/navbar/staffNavItems";
import { electionsCollection } from "@/lib/db/repositories/elections";

const NO_STORE = { "Cache-Control": "no-store" };
const MENU_KEYS: DesktopMenuKey[] = ["state", "nation", "world", "help", "staff"];

interface DockNav {
  user: {
    id: string;
    singleplayer?: boolean;
    isAdmin?: boolean;
    isModerator?: boolean;
    isJuniorDev?: boolean;
    username?: string;
    desktopNavigationLayout?: unknown;
    navCustomization?: unknown;
  } | null;
  hasCharacter: boolean;
  characterCountryId: string | null;
  characterName: string | null;
  unreadCount: number;
  myCorporationId: number | null;
  myCorporationHasGroup: boolean;
  myUnionId: string | null;
  homeState: { id: string; name: string; countryId: string } | null;
  currentParty: { id: string; name: string; countryId: string } | null;
  activeElection: { id: string; seatId?: string; label: string } | null;
  cabinetOffice: { positionId: string; positionName: string; countryCode: string } | null;
  justiceOffice: { countryCode: string; seatNumber: number } | null;
  centralBankOffice?: {
    countryCode: string;
    role: "chair" | "governor";
    href: string;
  } | null;
  governorOffice: { stateId: string; stateName: string; countryCode: string } | null;
  isImperialMode: boolean;
  wikiDisabled: boolean;
  settlementCrisisLive: boolean;
  unionsEnabled: boolean;
  pendingCharterCount: number;
}

// GET /api/mobile-dock[?country=XX] : the phone dock (tabs and sheets) for the signed-in player, for the native app to draw.
// Auth: signed-in session (the same one /api/client-nav reads)
// Errors: 401 when signed out
export async function GET(request: Request) {
  try {
    // One source for who the player is and what they hold, shared with the web navbar.
    const navResponse = await getClientNav();
    if (!navResponse.ok) {
      navResponse.headers.set("Cache-Control", "no-store");
      return navResponse;
    }
    const nav = (await navResponse.json()) as DockNav;
    if (!nav.user) {
      return NextResponse.json(unauthorized().toJson(), { status: 401, headers: NO_STORE });
    }
    if (!nav.hasCharacter) {
      return NextResponse.json({ version: 1, tabs: [], sheets: {} }, { headers: NO_STORE });
    }

    const db = await getDb();
    const [enabledCountries, preset, nameOverrides, t, { alerts, pendingVotes }] =
      await Promise.all([
        getEnabledCountryIds().catch(() => COUNTRY_ORDER),
        getGameStatePreset(db).catch(() => null),
        loadCountryNameOverrides(db).catch(() => ({})),
        getTranslations("nav"),
        loadDockAlerts(db, new ObjectId(nav.user.id)),
      ]);
    const nt = t as unknown as NavTranslator;
    const activePreset = preset ?? DEFAULT_SEED_PRESET;
    const countryName = (id: CountryId) =>
      (nameOverrides as Partial<Record<CountryId, string>>)[id] ??
      getCountryDisplayName(id, activePreset);

    const userCountry = (nav.characterCountryId ?? nav.homeState?.countryId ?? "US") as CountryId;
    const asked = new URL(request.url).searchParams.get("country")?.toUpperCase();
    const pageCountry = (
      asked && (enabledCountries as string[]).includes(asked) ? asked : userCountry
    ) as CountryId;

    const [presidentElection, referendumCount] = await Promise.all([
      electionsCollection(db)
        .findOne(
          {
            electionType: "president",
            state: pageCountry,
            status: { $in: ["active", "upcoming"] },
          },
          { projection: { _id: 1, seatId: 1 } }
        )
        .catch(() => null),
      getReferendumCollection(db)
        .countDocuments({ countryId: pageCountry, status: "campaigning" })
        .catch(() => 0),
    ]);

    const isStaff = !!(nav.user.isAdmin || nav.user.isModerator || nav.user.isJuniorDev);
    const nationalDetailSections = buildNationalDetailsSections(pageCountry, {
      homeState: nav.homeState,
      activePresidentElection: presidentElection
        ? { id: presidentElection._id.toString(), seatId: presidentElection.seatId ?? undefined }
        : null,
      charters:
        nav.pendingCharterCount > 0
          ? {
              href: "/charters",
              label: nt("menus.nation.chartersMultiple", { count: nav.pendingCharterCount }),
            }
          : null,
      hasActiveReferendumCampaign: referendumCount > 0,
      unionsEnabled: nav.unionsEnabled,
    });
    const homeState = nav.homeState ?? undefined;
    const menus = buildDesktopMenus({
      t: nt,
      build: () => true,
      showProfile: true,
      pageCountry,
      userCountry,
      countryName,
      homeState,
      currentParty: nav.currentParty ?? undefined,
      activeElection: nav.activeElection ?? undefined,
      cabinetOffice: nav.cabinetOffice ?? undefined,
      justiceOffice: nav.justiceOffice ?? undefined,
      centralBankOffice: nav.centralBankOffice ?? undefined,
      governorOffice: nav.governorOffice ?? undefined,
      myCorporationId: nav.myCorporationId,
      myCorporationHasGroup: nav.myCorporationHasGroup,
      myUnionId: nav.myUnionId,
      unionsEnabled: nav.unionsEnabled,
      settlementCrisisLive: nav.settlementCrisisLive,
      nationalDetailSections,
      stateLegislatureLabel: stateLegislatureLabelFor(nt, homeState),
      staffSubItems: isStaff
        ? visibleStaffNavItems({
            isAdmin: !!nav.user.isAdmin,
            isModerator: !!nav.user.isModerator,
            isJuniorDev: !!nav.user.isJuniorDev,
            isSingleplayerOwner: viewerIsSingleplayerOwner(nav.user),
          })
        : [],
      showWiki: isStaff || !nav.wikiDisabled,
    });

    // The saved group order applies to the grouped-cards layout only, as on the web.
    const custom = parseNavCustomization(nav.user.navCustomization);
    const customizable = desktopNavigationLayout(nav.user.desktopNavigationLayout) === "cards";
    const ordered: Partial<Record<DesktopMenuKey, DesktopNavMenu>> = {};
    for (const key of MENU_KEYS) {
      const menu = menus[key];
      if (!menu) continue;
      ordered[key] = customizable
        ? {
            ...menu,
            groups: menu.groups.map((group) => ({
              ...group,
              items: applySavedOrder(group.items, custom.order[navGroupKey(key, group.id)]),
            })),
          }
        : menu;
    }

    const spec = buildMobileDock({
      t: nt,
      pathname: "",
      pageCountry,
      countryName,
      homeState,
      myCorporationId: nav.myCorporationId,
      isImperialMode: nav.isImperialMode,
      singleplayer: nav.user.singleplayer === true,
      unreadCount: nav.unreadCount,
      pendingVotes,
      profileDisplayName: nav.characterName ?? nav.user.username ?? "",
      switchableCountries: enabledCountries,
      menus: ordered,
    });
    const payload = mobileDockPayload(spec, alerts);
    const isIosApp = isIosStoreAppUserAgent(request.headers.get("user-agent") ?? "");
    return NextResponse.json(isIosApp ? stripExternalPurchaseLinks(payload) : payload, {
      headers: NO_STORE,
    });
  } catch (error) {
    return handleRouteError(error);
  }
}

function isExternalPurchaseHref(href: string): boolean {
  const lower = href.toLowerCase();
  if (lower.includes("patreon.com")) return true;
  if (lower.includes("lakesidegames.net/supporters")) return true;
  return false;
}

/**
 * App Store Guideline 3.1.1: never ship external supporter purchase links inside the iOS dock.
 */
function stripExternalPurchaseLinks(payload: MobileDockPayload): MobileDockPayload {
  const sheets: MobileDockPayload["sheets"] = {};
  for (const [key, sheet] of Object.entries(payload.sheets)) {
    if (!sheet) continue;
    const sections = sheet.sections
      .map((section) => ({
        ...section,
        links: section.links.filter(
          (link) => link.id !== "patreon" && !isExternalPurchaseHref(link.href)
        ),
      }))
      .filter((section) => section.links.length > 0);
    sheets[key as keyof MobileDockPayload["sheets"]] = { ...sheet, sections };
  }
  return { ...payload, sheets };
}
