"use client";

/**
 * Mobile slide-down menu panel for {@link ExperimentalNavbar} — inline search,
 * core nav items with collapsible sub-sections (state/nation/world), the
 * nation-view switcher, help/staff sections, and the profile card. Pure
 * presentation: all open/close state lives in the navbar and is passed down.
 */

import { NavThemePicker } from "./NavThemePicker";
import { buildCampaignNavItems, isCampaignNavActive } from "./campaignNav";
import { unreadBadgeLabel } from "@/lib/inbox/badgeLabel";
import React from "react";
import { useTranslations } from "next-intl";
import Link from "@/components/navbar/NavigationLink";
import Image from "next/image";
import { UniversalSearch } from "@/components/UniversalSearch";
import { Avatar } from "@/components/Avatar";
import { CountryFlag } from "@/components/CountryFlag";
import { type CountryId } from "@/lib/constants/countriesCore";
import { useCountryDisplayName } from "@/contexts/RegisteredCountriesContext";
import {
  countryUrl,
  partyUrl,
  regionUrl,
  regionPartyUrl,
  regionLegislatureUrl,
  regionElectionsUrl,
  cabinetOfficeUrl,
  scotusJusticeOfficeUrl,
} from "@/lib/urls";
import {
  HELP_DISCORD_URL,
  HELP_PATREON_URL,
  HELP_SUPPORTER_WALL_URL,
  HELP_SUPPORT_EMAIL,
} from "@/components/HelpDropdown";
import { MobileNationalDetails } from "@/components/navbar/MobileNationalDetails";
import { CollapsibleNavSection } from "@/components/navbar/CollapsibleNavSection";
import {
  buildWorldNavSections,
  looseWorldNavItems,
  type WorldNavItem,
} from "@/components/navbar/worldNavItems";
import type { ProfileNavItem } from "@/components/navbar/profileNavItems";
import type { StaffNavItem } from "@/components/navbar/staffNavItems";
import { MOBILE_MENU_PANEL_CLASS } from "@/components/navbar/dropdownStyles";
import { bypassNextImageOptimization } from "@/lib/images/bypassImageOptimization";
import { captureProductEvent } from "@/lib/analytics/capture";
import { Chevron, NavIcon, isNavActive } from "./experimentalNavPrimitives";
import { WorldNavBadge } from "./WorldNavBadge";
import type {
  AdminCharacter,
  CharacterProfile,
  CharterNavEntry,
  ExperimentalNavItem,
  ImperialCharacterNav,
  MobileSubKey,
  NavLinkRef,
} from "./experimentalNavTypes";
import { campaignManagerHref } from "@/lib/campaignManager/links";
import {
  centralBankOfficeLabelKey,
  type CentralBankOfficeNavEntry,
} from "@/lib/navigation/centralBankOfficeNavEntry";
import { countryHasFeature } from "@/lib/countries/rules/countryFeatures";
import { isSingleRegionHomeState } from "@/components/navbar/mobileDockBuilder";

export interface ExperimentalMobileMenuProps {
  navigationVariant?: "a" | "b";
  profileOnly?: boolean;
  dockNavigation?: boolean;
  navItems: ExperimentalNavItem[];
  pathname: string;
  mobileSubOpen: Partial<Record<MobileSubKey, boolean>>;
  toggleMobileSub: (key: MobileSubKey) => void;
  /** Closes the mobile menu (parent's `setMobileMenuOpen(false)`). */
  onClose: () => void;
  user?: NavLinkRef;
  showProfile: boolean;
  characterProfile?: CharacterProfile;
  profileDisplayName: string;
  unreadCount: number;
  isImperialMode: boolean;
  adminCharacters?: AdminCharacter[];
  canCreateSecondProfile?: boolean;
  imperialCharacter?: ImperialCharacterNav;
  switchingCharacter: boolean;
  switchingImperial: boolean;
  handleSwitchCharacter: (characterId: string) => Promise<void>;
  handleSwitchImperial: (type: "character" | "imperial") => Promise<void>;
  currentParty?: { id: string; name: string; countryId: string };
  homeState?: { id: string; name: string; countryId: string };
  activeElection?: { id: string; seatId?: string; label: string };
  cabinetOffice?: { positionId: string; positionName: string; countryCode: string };
  justiceOffice?: { countryCode: string; seatNumber: number };
  centralBankOffice?: CentralBankOfficeNavEntry;
  governorOffice?: { stateId: string; stateName: string; countryCode: string };
  stateLegislatureLabel: string;
  pageCountry: string;
  userCountry: string;
  switchableCountries: CountryId[];
  worldSubItems: WorldNavItem[];
  profileOrgItems: ProfileNavItem[];
  staffSubItems: StaffNavItem[];
  charterEntry: CharterNavEntry | null;
  hasActiveReferendumCampaign: boolean;
  /** Player-run unions feature flag; gates the Economy group's Unions link. */
  unionsEnabled?: boolean;
  showWiki: boolean;
  onOpenFeedback?: () => void;
  feedbackCapturing: boolean;
  playerSurveyAvailable?: boolean;
  handleSignOut: () => void;
}

export function ExperimentalMobileMenu({
  navigationVariant = "a",
  profileOnly = false,
  dockNavigation = false,
  navItems,
  pathname,
  mobileSubOpen,
  toggleMobileSub,
  onClose,
  user,
  showProfile,
  characterProfile,
  profileDisplayName,
  unreadCount,
  isImperialMode,
  adminCharacters,
  canCreateSecondProfile = false,
  imperialCharacter,
  switchingCharacter,
  switchingImperial,
  handleSwitchCharacter,
  handleSwitchImperial,
  currentParty,
  homeState,
  activeElection,
  cabinetOffice,
  justiceOffice,
  centralBankOffice,
  governorOffice,
  stateLegislatureLabel,
  pageCountry,
  userCountry,
  switchableCountries,
  worldSubItems,
  profileOrgItems,
  staffSubItems,
  charterEntry,
  hasActiveReferendumCampaign,
  unionsEnabled = false,
  showWiki,
  onOpenFeedback,
  feedbackCapturing,
  playerSurveyAvailable = false,
  handleSignOut,
}: ExperimentalMobileMenuProps) {
  const t = useTranslations("nav");
  const countryName = useCountryDisplayName();
  const trackDestination = (event: React.MouseEvent<HTMLDivElement>) => {
    if (!(event.target instanceof Element) || !event.target.closest("a[href]")) return;
    void captureProductEvent("navigation_item_selected", {
      variant: navigationVariant === "b" ? "test" : "control",
      surface: profileOnly ? "profile" : "menu",
    });
  };
  if (profileOnly && user) {
    const links = [
      { href: "/profile", label: t("common.profile"), icon: "Profile" },
      ...(!dockNavigation
        ? [
            {
              href: "/notifications",
              label: `${t("common.notifications")}${unreadCount ? ` (${unreadBadgeLabel(unreadCount)})` : ""}`,
              icon: "News",
            },
          ]
        : []),
      { href: "/portfolio", label: t("dock.portfolio"), icon: "Nation" },
      { href: "/portfolio?tab=currency", label: t("common.wallet"), icon: "Nation" },
      { href: "/settings", label: t("common.settings"), icon: "Staff" },
    ];
    return (
      <div
        id="experimental-mobile-menu"
        onClickCapture={trackDestination}
        className="max-h-[min(36rem,calc(100dvh-5rem))] overflow-y-auto bg-card lg:hidden"
      >
        <div className="relative h-20 overflow-hidden">
          {characterProfile?.profileHeaderImageUrl ? (
            <Image
              src={characterProfile.profileHeaderImageUrl}
              alt=""
              fill
              sizes="304px"
              className="object-cover"
              unoptimized={bypassNextImageOptimization(characterProfile.profileHeaderImageUrl)}
            />
          ) : (
            <div className="absolute inset-0 bg-gradient-to-br from-primary/25 via-card-elevated to-secondary/20" />
          )}
          <div className="absolute inset-0 bg-gradient-to-t from-card to-transparent" />
        </div>
        <div className="relative flex items-end gap-3 px-3 pb-3">
          <div
            className={`-mt-5 shrink-0 ${
              characterProfile?.borderKey ? "" : "rounded-lg border-[3px] border-card bg-card"
            }`}
          >
            <Avatar
              url={characterProfile?.avatarUrl}
              name={profileDisplayName}
              size="h-12 w-12"
              borderKey={characterProfile?.borderKey}
              tintColor={characterProfile?.tintColor}
            />
          </div>
          <div className="min-w-0 pb-0.5">
            <Link
              href="/profile"
              onClick={onClose}
              className="block truncate text-body font-semibold underline-offset-4 hover:underline"
            >
              {profileDisplayName}
            </Link>
            <div className="truncate text-body-sm text-muted">@{user.username}</div>
          </div>
        </div>
        <div className="border-t border-card-border p-1.5">
          {links.map((link) => (
            <Link
              key={link.href}
              href={link.href}
              onClick={onClose}
              className="flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-body text-foreground hover:bg-white/5"
            >
              <NavIcon name={link.icon} />
              {link.label}
            </Link>
          ))}
          {profileOrgItems.map((item) => (
            <Link
              key={item.id}
              href={item.href}
              onClick={onClose}
              className="flex items-center gap-2.5 rounded-lg px-2.5 py-2 text-body text-primary hover:bg-white/5"
            >
              <NavIcon name="Nation" />
              {t(item.labelKey)}
            </Link>
          ))}
        </div>
        {((adminCharacters && adminCharacters.length > 1) ||
          imperialCharacter ||
          user?.isAdmin ||
          canCreateSecondProfile) && (
          <MobileCharacterSwitcher
            canCreateCharacter={Boolean(user?.isAdmin || canCreateSecondProfile)}
            adminCharacters={adminCharacters}
            imperialCharacter={imperialCharacter}
            isImperialMode={isImperialMode}
            switchingCharacter={switchingCharacter}
            switchingImperial={switchingImperial}
            onClose={onClose}
            handleSwitchCharacter={handleSwitchCharacter}
            handleSwitchImperial={handleSwitchImperial}
          />
        )}
        {!user.singleplayer && (
          <button
            type="button"
            onClick={handleSignOut}
            className="w-full border-t border-card-border px-4 py-3 text-left text-body text-muted"
          >
            {t("common.signOut")}
          </button>
        )}
        <NavThemePicker />
        <MobileVersionLink onClose={onClose} />
      </div>
    );
  }
  return (
    <div
      id="experimental-mobile-menu"
      onClickCapture={trackDestination}
      className={
        navigationVariant === "b"
          ? "min-h-0 flex flex-1 flex-col overflow-y-auto overscroll-contain px-3.5 py-3.5 lg:hidden"
          : `border-t border-card-border/60 bg-card/70 px-3.5 py-3.5 backdrop-blur-xl lg:hidden ${MOBILE_MENU_PANEL_CLASS}`
      }
    >
      {/* Search — inline; no autofocus so opening the menu doesn't pop the
          keyboard / scroll-zoom into the field on mobile (focuses on tap). */}
      <div className="mb-3.5">
        <UniversalSearch onNavigate={onClose} />
      </div>

      {dockNavigation && <NavThemePicker />}

      {/* Profile card — top of the drawer so it's the first thing you hit. */}
      {navigationVariant === "a" && showProfile && user && !dockNavigation && (
        <div className="mb-3.5 overflow-hidden rounded-xl border border-card-border bg-card">
          <div className="relative">
            <div className="relative h-20 overflow-hidden">
              {characterProfile?.profileHeaderImageUrl ? (
                <Image
                  src={characterProfile.profileHeaderImageUrl}
                  alt=""
                  fill
                  className="object-cover object-center"
                  sizes="320px"
                  unoptimized={bypassNextImageOptimization(characterProfile.profileHeaderImageUrl)}
                />
              ) : (
                <div className="absolute inset-0 bg-gradient-to-br from-primary/25 via-card-elevated to-secondary/20" />
              )}
              <div className="absolute inset-0 bg-gradient-to-t from-card via-card/55 to-transparent" />
            </div>
            <div className="absolute left-3.5 top-20 z-10 -translate-y-1/2">
              <div
                className={`${
                  characterProfile?.borderKey
                    ? ""
                    : "rounded-lg border-[3px] border-card bg-card shadow-panel"
                }`}
              >
                <Avatar
                  url={characterProfile?.avatarUrl}
                  name={profileDisplayName}
                  size="h-10 w-10"
                  borderKey={characterProfile?.borderKey}
                  tintColor={characterProfile?.tintColor}
                />
              </div>
            </div>
            <div className="flex items-center gap-3 px-3.5 pb-3.5 pt-9">
              <div className="min-w-0 flex-1 pl-12">
                <Link
                  href="/profile"
                  onClick={onClose}
                  className="block truncate text-body font-semibold text-foreground underline-offset-4 hover:underline"
                >
                  {profileDisplayName}
                </Link>
                <div className="mt-0.5 flex flex-wrap items-center gap-x-3 gap-y-1">
                  <Link
                    href="/profile"
                    onClick={onClose}
                    className="text-body-sm text-muted transition-colors hover:text-foreground"
                  >
                    {t("common.profile")}
                  </Link>
                  <Link
                    href="/notifications"
                    onClick={onClose}
                    className="text-body-sm text-muted transition-colors hover:text-foreground"
                  >
                    {t("common.notifications")}
                    {unreadCount > 0 ? ` (${unreadBadgeLabel(unreadCount)})` : ""}
                  </Link>
                  <Link
                    href="/settings"
                    onClick={onClose}
                    className="text-body-sm text-muted transition-colors hover:text-foreground"
                  >
                    {t("common.settings")}
                  </Link>
                  <Link
                    href="/portfolio?tab=currency"
                    onClick={onClose}
                    className="text-body-sm text-muted transition-colors hover:text-foreground"
                  >
                    {t("common.wallet")}
                  </Link>
                  {profileOrgItems.map((item) => (
                    <Link
                      key={item.id}
                      href={item.href}
                      onClick={onClose}
                      className="text-body-sm text-primary transition-colors hover:text-foreground"
                    >
                      {t(item.labelKey)}
                    </Link>
                  ))}
                </div>
              </div>
              {!user.singleplayer && (
                <button
                  type="button"
                  onClick={handleSignOut}
                  aria-label={t("userMenu.signOutAria")}
                  className="ml-auto flex h-9 w-9 shrink-0 items-center justify-center rounded-lg border border-card-border bg-background text-muted transition-colors hover:text-foreground"
                >
                  <svg
                    className="h-[17px] w-[17px]"
                    viewBox="0 0 24 24"
                    fill="none"
                    stroke="currentColor"
                    strokeWidth={2}
                    strokeLinecap="round"
                    strokeLinejoin="round"
                  >
                    <path d="M17 16l4-4m0 0l-4-4m4 4H7m6 4v1a3 3 0 01-3 3H6a3 3 0 01-3-3V7a3 3 0 013-3h4a3 3 0 013 3v1" />
                  </svg>
                </button>
              )}
            </div>
          </div>
          {((adminCharacters && adminCharacters.length > 1) ||
            imperialCharacter ||
            user?.isAdmin ||
            canCreateSecondProfile) && (
            <MobileCharacterSwitcher
              canCreateCharacter={Boolean(user?.isAdmin || canCreateSecondProfile)}
              adminCharacters={adminCharacters}
              imperialCharacter={imperialCharacter}
              isImperialMode={isImperialMode}
              switchingCharacter={switchingCharacter}
              switchingImperial={switchingImperial}
              onClose={onClose}
              handleSwitchCharacter={handleSwitchCharacter}
              handleSwitchImperial={handleSwitchImperial}
            />
          )}
          <NavThemePicker />
          <MobileVersionLink onClose={onClose} />
        </div>
      )}

      {navigationVariant === "b" && (
        <div className="mb-2 px-1 text-body-sm font-medium text-muted">
          {t("common.mainNavigation")}
        </div>
      )}
      {/* Core nav items */}
      <div
        className={
          navigationVariant === "b"
            ? "flex flex-col gap-0.5 border-b border-card-border pb-3"
            : "flex flex-col gap-0.5"
        }
      >
        {navItems.map((item) => {
          if (
            dockNavigation &&
            (item.key === "campaign" || item.key === "state" || item.key === "nation")
          ) {
            return null;
          }
          const active =
            item.key === "campaign"
              ? isCampaignNavActive(pathname)
              : isNavActive(pathname, item.href);
          const subKey = item.key as MobileSubKey | undefined;
          if (subKey) {
            const isSubOpen = !!mobileSubOpen[subKey];
            return (
              <div key={item.label}>
                <button
                  type="button"
                  onClick={() => toggleMobileSub(subKey)}
                  aria-expanded={isSubOpen}
                  className={`flex w-full items-center gap-2 rounded-[10px] px-3 py-2.5 text-left text-body transition-colors hover:bg-white/5 ${
                    active || isSubOpen ? "bg-card font-semibold text-foreground" : "text-fg-2"
                  }`}
                >
                  <NavIcon name={item.icon} className="h-[18px] w-[18px]" />
                  {item.label}
                  <Chevron open={isSubOpen} className="ml-auto h-4 w-4 text-muted" />
                </button>
                {isSubOpen && (
                  <div className="ml-3 mt-0.5 space-y-0.5 border-l border-card-border/60 pl-3">
                    {subKey === "campaign" &&
                      buildCampaignNavItems(t).map((link) => (
                        <Link
                          key={link.id}
                          href={link.href}
                          onClick={onClose}
                          aria-current={isNavActive(pathname, link.href) ? "page" : undefined}
                          className="flex items-center rounded-lg px-3 py-2 text-body text-muted transition-colors hover:bg-white/5"
                        >
                          {link.label}
                        </Link>
                      ))}
                    {subKey === "state" && homeState && !isSingleRegionHomeState(homeState) && (
                      <>
                        <Link
                          href={regionUrl(homeState.countryId, homeState.id)}
                          onClick={onClose}
                          className="flex items-center rounded-lg px-3 py-2 text-body text-muted transition-colors hover:bg-white/5"
                        >
                          {t("state.overview")}
                        </Link>
                        {currentParty && (
                          <Link
                            href={regionPartyUrl(
                              homeState.countryId,
                              homeState.id,
                              currentParty.id
                            )}
                            onClick={onClose}
                            className="flex items-center rounded-lg px-3 py-2 text-body text-muted transition-colors hover:bg-white/5"
                          >
                            {homeState.name} · {currentParty.name}
                          </Link>
                        )}
                        <Link
                          href={`${regionUrl(homeState.countryId, homeState.id)}?tab=economy`}
                          onClick={onClose}
                          className="flex items-center rounded-lg px-3 py-2 text-body text-muted transition-colors hover:bg-white/5"
                        >
                          {t("state.economy")}
                        </Link>
                        <Link
                          href={regionElectionsUrl(homeState.countryId, homeState.id)}
                          onClick={onClose}
                          className="flex items-center rounded-lg px-3 py-2 text-body text-muted transition-colors hover:bg-white/5"
                        >
                          {t("state.elections")}
                        </Link>
                        <Link
                          href={regionLegislatureUrl(homeState.countryId, homeState.id)}
                          onClick={onClose}
                          className="flex items-center rounded-lg px-3 py-2 text-body text-muted transition-colors hover:bg-white/5"
                        >
                          {stateLegislatureLabel}
                        </Link>
                        {governorOffice && governorOffice.stateId === homeState.id && (
                          <Link
                            href={`${regionUrl(homeState.countryId.toLowerCase(), homeState.id.toLowerCase())}/office`}
                            onClick={onClose}
                            className="flex items-center rounded-lg px-3 py-2 text-body text-muted transition-colors hover:bg-white/5"
                          >
                            {t("state.governorOffice")}
                          </Link>
                        )}
                        {cabinetOffice && (
                          <Link
                            href={`/country/${cabinetOffice.countryCode}/executive/cabinet/${cabinetOffice.positionId}/office`}
                            onClick={onClose}
                            className="flex items-center justify-between rounded-lg px-3 py-2 text-body text-muted transition-colors hover:bg-white/5"
                          >
                            <span>{t("menus.nation.cabinetOffice")}</span>
                            <span className="ml-2 max-w-[120px] truncate text-body-sm text-muted">
                              {cabinetOffice.positionName}
                            </span>
                          </Link>
                        )}
                        {activeElection ? (
                          <Link
                            href={campaignManagerHref({ race: activeElection.id })}
                            onClick={onClose}
                            className="flex items-center justify-between rounded-lg px-3 py-2 text-body text-muted transition-colors hover:bg-white/5"
                          >
                            <span>{t("state.myElection")}</span>
                            <span className="ml-2 max-w-[120px] truncate text-body-sm text-primary">
                              {activeElection.label}
                            </span>
                          </Link>
                        ) : (
                          <div className="flex items-center rounded-lg px-3 py-2 text-body text-muted opacity-50">
                            {t("state.myElectionNone")}
                          </div>
                        )}
                      </>
                    )}
                    {subKey === "world" && (
                      <>
                        {/* Pinned/personal link, ungrouped — mirrors the loose
                            Home Nation / My Party links above the Nation
                            groups below. */}
                        {looseWorldNavItems(worldSubItems).map((sub) => (
                          <Link
                            key={sub.id}
                            href={sub.href}
                            onClick={onClose}
                            className={`flex items-center rounded-lg px-3 py-2 text-body transition-colors hover:bg-white/5 ${
                              sub.primary ? "text-primary" : "text-muted"
                            }`}
                          >
                            {sub.labelKey ? t(sub.labelKey) : sub.label}
                          </Link>
                        ))}
                        {buildWorldNavSections(worldSubItems).map((group) => (
                          <CollapsibleNavSection
                            key={group.id}
                            title={t(group.titleKey)}
                            collapsible
                            defaultOpen={false}
                            className="mt-2"
                            labelClassName="px-3 pb-1 text-body-sm font-medium uppercase tracking-wider text-muted/70"
                          >
                            {group.items.map((item) => (
                              <Link
                                key={item.id}
                                href={item.href}
                                onClick={onClose}
                                className={`flex items-center rounded-lg py-2 text-body text-muted transition-colors hover:bg-white/5 ${
                                  item.parentId != null
                                    ? "ml-4 border-l border-card-border pl-3 pr-3"
                                    : "px-3"
                                }`}
                              >
                                {item.labelKey ? t(item.labelKey) : item.label}
                                <WorldNavBadge count={item.badge} />
                              </Link>
                            ))}
                          </CollapsibleNavSection>
                        ))}
                      </>
                    )}
                    {subKey === "nation" && (
                      <>
                        <Link
                          href={countryUrl(userCountry as CountryId)}
                          onClick={onClose}
                          className="flex items-center rounded-lg px-3 py-2 text-body text-muted transition-colors hover:bg-white/5"
                        >
                          {t("menus.nation.homeNation")}
                        </Link>
                        {cabinetOffice && (
                          <Link
                            href={cabinetOfficeUrl(
                              cabinetOffice.countryCode,
                              cabinetOffice.positionId
                            )}
                            onClick={onClose}
                            className="flex items-center rounded-lg px-3 py-2 text-body text-muted transition-colors hover:bg-white/5"
                          >
                            {t("menus.nation.cabinetOffice")}
                          </Link>
                        )}
                        {justiceOffice && (
                          <Link
                            href={scotusJusticeOfficeUrl(justiceOffice.countryCode)}
                            onClick={onClose}
                            className="flex items-center rounded-lg px-3 py-2 text-body text-muted transition-colors hover:bg-white/5"
                          >
                            {t("menus.nation.justiceOffice")}
                          </Link>
                        )}
                        {centralBankOffice && (
                          <Link
                            href={centralBankOffice.href}
                            onClick={onClose}
                            className="flex items-center rounded-lg px-3 py-2 text-body text-muted transition-colors hover:bg-white/5"
                          >
                            {t(centralBankOfficeLabelKey(centralBankOffice))}
                          </Link>
                        )}
                        {currentParty && (
                          <Link
                            href={partyUrl(currentParty.countryId ?? pageCountry, currentParty.id)}
                            onClick={onClose}
                            className="flex items-center rounded-lg px-3 py-2 text-body text-muted transition-colors hover:bg-white/5"
                          >
                            {t("menus.nation.myParty")} · {currentParty.name}
                          </Link>
                        )}
                        {countryHasFeature("usUi", userCountry) && (
                          <Link
                            href="/political-operations"
                            onClick={onClose}
                            className="flex items-center rounded-lg px-3 py-2 text-body text-muted transition-colors hover:bg-white/5"
                          >
                            {t("menus.nation.myPoliticalOperations")}
                          </Link>
                        )}
                        {homeState && isSingleRegionHomeState(homeState) && (
                          <>
                            <div className="px-3 pt-2 pb-1 text-body-sm font-medium text-muted">
                              Local
                            </div>
                            <Link
                              href={`${regionUrl(homeState.countryId, homeState.id)}?tab=economy`}
                              onClick={onClose}
                              className="flex items-center rounded-lg px-3 py-2 text-body text-muted transition-colors hover:bg-white/5"
                            >
                              Local Market / Sectors
                            </Link>
                            {currentParty && (
                              <Link
                                href={regionPartyUrl(
                                  homeState.countryId,
                                  homeState.id,
                                  currentParty.id
                                )}
                                onClick={onClose}
                                className="flex items-center rounded-lg px-3 py-2 text-body text-muted transition-colors hover:bg-white/5"
                              >
                                Local Party Chapter · {currentParty.name}
                              </Link>
                            )}
                          </>
                        )}
                        <MobileNationalDetails
                          countryId={pageCountry as CountryId}
                          homeState={homeState}
                          charters={charterEntry}
                          hasActiveReferendumCampaign={hasActiveReferendumCampaign}
                          unionsEnabled={unionsEnabled}
                          onNavigate={onClose}
                        />
                      </>
                    )}
                  </div>
                )}
              </div>
            );
          }
          return (
            <Link
              key={item.label}
              href={item.href}
              onClick={onClose}
              aria-current={active ? "page" : undefined}
              className={`flex items-center gap-2 rounded-[10px] px-3 py-2.5 text-body transition-colors hover:bg-white/5 ${
                active ? "bg-card font-semibold text-foreground" : "text-fg-2"
              }`}
            >
              <NavIcon name={item.icon} className="h-[18px] w-[18px]" />
              {item.label}
            </Link>
          );
        })}
      </div>

      <div className="my-3 h-px bg-card-border" />

      {/* Nation-view switcher — collapsible list of registered nations */}
      <button
        type="button"
        onClick={() => toggleMobileSub("country")}
        aria-expanded={!!mobileSubOpen.country}
        className="flex w-full items-center gap-3 rounded-[10px] px-3.5 py-3 text-body font-medium text-fg-2 transition-colors hover:bg-white/5"
      >
        <CountryFlag country={pageCountry} size="md" />
        <span>{countryName(pageCountry as CountryId)}</span>
        <Chevron open={!!mobileSubOpen.country} className="ml-auto h-4 w-4 text-muted" />
      </button>
      {mobileSubOpen.country && (
        <div className="ml-3 mt-0.5 space-y-0.5 border-l border-card-border/60 pl-3">
          {switchableCountries.map((c) => {
            const isCurrent = c === pageCountry;
            const isHome = c === userCountry;
            return (
              <Link
                key={c}
                href={countryUrl(c)}
                onClick={onClose}
                aria-current={isCurrent ? "true" : undefined}
                className={`flex items-center gap-2.5 rounded-lg px-3 py-2 text-body transition-colors hover:bg-white/5 ${
                  isCurrent ? "font-medium text-foreground" : "text-muted"
                }`}
              >
                <CountryFlag country={c} size="sm" />
                <span>{countryName(c)}</span>
                <span className="ml-auto flex items-center gap-1.5">
                  {isHome && (
                    <span className="text-body-sm font-medium text-muted">
                      {t("countrySwitcher.homeBadge")}
                    </span>
                  )}
                  {isCurrent && (
                    <svg
                      className="h-[15px] w-[15px] text-primary"
                      viewBox="0 0 24 24"
                      fill="none"
                      stroke="currentColor"
                      strokeWidth={2.6}
                      strokeLinecap="round"
                      strokeLinejoin="round"
                    >
                      <path d="M5 13l4 4L19 7" />
                    </svg>
                  )}
                </span>
              </Link>
            );
          })}
        </div>
      )}

      {!user?.singleplayer && (
        <Link
          href="/contests"
          onClick={onClose}
          aria-current={isNavActive(pathname, "/contests") ? "page" : undefined}
          className={`flex w-full items-center gap-3 rounded-[10px] px-3.5 py-3 text-body font-medium transition-colors hover:bg-white/5 ${
            isNavActive(pathname, "/contests") ? "bg-card text-foreground" : "text-fg-2"
          }`}
        >
          <NavIcon name="Contests" className="h-[18px] w-[18px]" />
          {t("common.contests")}
        </Link>
      )}

      {/* Help section */}
      <button
        type="button"
        onClick={() => toggleMobileSub("help")}
        className="flex w-full items-center justify-between rounded-[10px] px-3.5 py-3 text-body font-medium text-fg-2 transition-colors hover:bg-white/5"
        aria-expanded={!!mobileSubOpen.help}
      >
        <div className="flex items-center gap-3">
          <NavIcon name="Help" className="h-[18px] w-[18px]" />
          {t("help.helpResources")}
        </div>
        <Chevron open={!!mobileSubOpen.help} className="h-4 w-4 text-muted" />
      </button>
      {mobileSubOpen.help && (
        <div className="ml-3 mt-0.5 space-y-0.5 border-l border-card-border/60 pl-3">
          <Link
            href={showWiki ? "https://wiki.ahousedividedgame.com" : "/guides"}
            onClick={onClose}
            className="flex items-center rounded-lg px-3 py-2 text-body text-muted transition-colors hover:bg-white/5"
          >
            {showWiki ? t("help.wikiGuides") : t("help.guides")}
          </Link>
          {playerSurveyAvailable && (
            <Link
              href="/survey"
              onClick={onClose}
              className="flex items-center rounded-lg px-3 py-2 text-body text-muted transition-colors hover:bg-white/5"
            >
              {t("help.playerSurvey")}
            </Link>
          )}
          <Link
            href="/about"
            onClick={onClose}
            className="flex items-center rounded-lg px-3 py-2 text-body text-muted transition-colors hover:bg-white/5"
          >
            {t("help.about")}
          </Link>
          <Link
            href="/feedback"
            onClick={onClose}
            className="flex items-center rounded-lg px-3 py-2 text-body text-muted transition-colors hover:bg-white/5"
          >
            {t("help.suggestions")}
          </Link>
          {onOpenFeedback && (
            <button
              type="button"
              onClick={() => {
                onClose();
                onOpenFeedback();
              }}
              disabled={feedbackCapturing}
              className="flex w-full items-center rounded-lg px-3 py-2 text-left text-body text-muted transition-colors hover:bg-white/5 disabled:cursor-wait disabled:opacity-70"
            >
              {feedbackCapturing ? t("common.capturingScreenshot") : t("common.quickSuggest")}
            </button>
          )}
          <a
            href={HELP_DISCORD_URL}
            target="_blank"
            rel="noopener noreferrer"
            onClick={onClose}
            className="flex items-center rounded-lg px-3 py-2 text-body text-muted transition-colors hover:bg-white/5"
          >
            Discord
          </a>
          <a
            href={HELP_PATREON_URL}
            target="_blank"
            rel="noopener noreferrer"
            onClick={onClose}
            className="store-purchase-cta flex items-center rounded-lg px-3 py-2 text-body text-muted transition-colors hover:bg-white/5"
          >
            {t("help.patreon")}
          </a>
          <a
            href={HELP_SUPPORTER_WALL_URL}
            target="_blank"
            rel="noopener noreferrer"
            onClick={onClose}
            className="store-purchase-cta flex items-center rounded-lg px-3 py-2 text-body text-muted transition-colors hover:bg-white/5"
          >
            {t("help.supporterWall")}
          </a>
          <a
            href={HELP_SUPPORT_EMAIL}
            onClick={onClose}
            className="flex items-center rounded-lg px-3 py-2 text-body text-muted transition-colors hover:bg-white/5"
          >
            {t("help.emailSupport")}
          </a>
          <div className="my-1 border-t border-card-border/60" />
          <Link
            href="/privacy"
            onClick={onClose}
            className="flex items-center rounded-lg px-3 py-2 text-body text-muted transition-colors hover:bg-white/5"
          >
            {t("help.privacy")}
          </Link>
          <Link
            href="/terms"
            onClick={onClose}
            className="flex items-center rounded-lg px-3 py-2 text-body text-muted transition-colors hover:bg-white/5"
          >
            {t("help.terms")}
          </Link>
        </div>
      )}

      {/* Staff section — canonical staff tools for admin/mod */}
      {staffSubItems.length > 0 && (
        <>
          <button
            type="button"
            onClick={() => toggleMobileSub("staff")}
            className="flex w-full items-center justify-between rounded-[10px] px-3.5 py-3 text-body font-medium text-fg-2 transition-colors hover:bg-white/5"
            aria-expanded={!!mobileSubOpen.staff}
          >
            <span>{t("common.staff")}</span>
            <Chevron open={!!mobileSubOpen.staff} className="h-4 w-4 text-muted" />
          </button>
          {mobileSubOpen.staff && (
            <div className="ml-3 mt-0.5 space-y-0.5 border-l border-card-border/60 pl-3">
              {staffSubItems.map((item) =>
                item.external ? (
                  <a
                    key={item.label}
                    href={item.href}
                    target="_blank"
                    rel="noopener noreferrer"
                    onClick={onClose}
                    className="flex items-center rounded-lg px-3 py-2 text-body text-muted transition-colors hover:bg-white/5"
                  >
                    {t(item.labelKey)}
                  </a>
                ) : (
                  <Link
                    key={item.label}
                    href={item.href}
                    onClick={onClose}
                    className="flex items-center rounded-lg px-3 py-2 text-body text-muted transition-colors hover:bg-white/5"
                  >
                    {t(item.labelKey)}
                  </Link>
                )
              )}
            </div>
          )}
        </>
      )}

      {!user && (
        <div className="mt-3 flex flex-col gap-2">
          <Link
            href="/login"
            onClick={onClose}
            className="flex items-center justify-center rounded-lg border border-card-border bg-card py-2.5 text-body font-medium text-foreground"
          >
            {t("common.signIn")}
          </Link>
          <Link
            href="/register"
            onClick={onClose}
            className="flex items-center justify-center rounded-lg bg-primary py-2.5 text-body font-semibold text-primary-foreground"
          >
            {t("common.register")}
          </Link>
        </div>
      )}
      {navigationVariant === "b" && <MobileVersionLink onClose={onClose} />}
    </div>
  );
}

function MobileVersionLink({ onClose }: { onClose: () => void }) {
  return (
    <Link
      href="/changelog"
      onClick={onClose}
      className="mt-auto flex shrink-0 items-center justify-center border-t border-card-border px-4 py-2 text-center text-body-sm text-muted transition-colors hover:text-foreground"
    >
      v{process.env.NEXT_PUBLIC_APP_VERSION ?? "dev"} ·{" "}
      {process.env.NEXT_PUBLIC_GIT_COMMIT ?? "dev"}
    </Link>
  );
}

interface MobileCharacterSwitcherProps {
  canCreateCharacter?: boolean;
  adminCharacters?: AdminCharacter[];
  imperialCharacter?: ImperialCharacterNav;
  isImperialMode: boolean;
  switchingCharacter: boolean;
  switchingImperial: boolean;
  onClose: () => void;
  handleSwitchCharacter: (characterId: string) => Promise<void>;
  handleSwitchImperial: (type: "character" | "imperial") => Promise<void>;
}

export function MobileCharacterSwitcher({
  canCreateCharacter = false,
  adminCharacters,
  imperialCharacter,
  isImperialMode,
  switchingCharacter,
  switchingImperial,
  onClose,
  handleSwitchCharacter,
  handleSwitchImperial,
}: MobileCharacterSwitcherProps) {
  const t = useTranslations("nav");
  return (
    <div className="border-t border-card-border px-2 py-2">
      <div className="px-2 pb-1 text-body-sm font-medium text-muted">
        {t("userMenu.characters")}
      </div>
      {adminCharacters?.map((char) =>
        char.isActive && !isImperialMode ? (
          <Link
            key={char.id}
            href="/profile"
            onClick={onClose}
            className="flex items-center justify-between rounded-lg px-2 py-2 text-body text-foreground transition-colors hover:bg-white/5"
          >
            <span>{char.name}</span>
            <span className="text-body-sm font-medium text-primary">{t("common.active")}</span>
          </Link>
        ) : (
          <button
            key={char.id}
            type="button"
            onClick={() => {
              onClose();
              void (isImperialMode
                ? handleSwitchImperial("character")
                : handleSwitchCharacter(char.id));
            }}
            disabled={isImperialMode ? switchingImperial : switchingCharacter}
            className="flex w-full items-center justify-between rounded-lg px-2 py-2 text-left text-body text-muted transition-colors hover:bg-white/5 disabled:opacity-50"
          >
            <span>{char.name}</span>
            <span className="text-body-sm text-muted/60">{char.countryId}</span>
          </button>
        )
      )}
      {imperialCharacter && (
        <div className="mt-1 border-t border-card-border/40 pt-1">
          {isImperialMode ? (
            <Link
              href={`/imperial/${imperialCharacter.id}`}
              onClick={onClose}
              className="flex items-center justify-between rounded-lg px-2 py-2 text-body text-foreground transition-colors hover:bg-white/5"
            >
              <span>{imperialCharacter.name}</span>
              <span className="text-body-sm font-medium text-primary">{t("common.active")}</span>
            </Link>
          ) : (
            <button
              type="button"
              onClick={() => {
                onClose();
                void handleSwitchImperial("imperial");
              }}
              disabled={switchingImperial}
              className="flex w-full items-center justify-between rounded-lg px-2 py-2 text-left text-body text-muted transition-colors hover:bg-white/5 disabled:opacity-50"
            >
              <span>{imperialCharacter.name}</span>
              <span className="text-body-sm text-warning/80">{t("common.imperial")}</span>
            </button>
          )}
        </div>
      )}
      {canCreateCharacter && (
        <Link
          href="/create-character"
          onClick={onClose}
          className="mt-1 flex items-center rounded-lg px-2 py-2 text-body font-medium text-primary transition-colors hover:bg-white/5"
        >
          {t("userMenu.newCharacter")}
        </Link>
      )}
    </div>
  );
}
