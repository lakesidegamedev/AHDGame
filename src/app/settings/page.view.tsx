"use client";
import type { ReactNode } from "react";
import type { SettingsPageContentViewContext } from "./page";

import Link from "next/link";

import { ChevronLeft, Search, X } from "lucide-react";
import { ProfilePictureUpload } from "@/components/ProfilePictureUpload";
import { ProfileHeaderImageUpload } from "@/components/ProfileHeaderImageUpload";
import { ProfileBorderPicker } from "@/components/settings/ProfileBorderPicker";

import { MessageBanner } from "./components/shared";

import { RecommendationsBlurb } from "./components/RecommendationsBlurb";
import {
  ADVANCED_SECTION_IDS,
  CONTROL_PANEL_BUCKETS,
  bucketQuickSettingsMatch,
  sectionMatchesQuery,
} from "./components/controlPanelConfig";

export function renderSettingsPageContentView(context: SettingsPageContentViewContext): ReactNode {
  const {
    BucketIcon,
    availableSections,
    bucketSearchText,
    effectiveCharacter,
    handleSwitchCharacterType,
    hasImperialCharacter,
    hasSearchResults,
    hasVisibleCharacterSettings,
    isImperial,
    isLoading,
    normalizedSearch,
    oauthBanner,
    rawUser,
    recommendations,
    renderBucketQuickSettings,
    renderSectionCards,
    router,
    searchQuery,
    sectionSearchText,
    selectSection,
    setCharacter,
    setOauthBannerDismissed,
    setSearchQuery,
    t,
    userData,
  } = context;

  return (
    <div className="min-h-screen bg-background" data-replay-block>
      <div className="mx-auto max-w-5xl px-4 py-8 md:px-6 md:py-10">
        {oauthBanner && (
          <div className="mb-6">
            <MessageBanner
              ok={oauthBanner.ok}
              text={t(oauthBanner.key)}
              onDismiss={() => {
                setOauthBannerDismissed(true);
                router.replace("/settings", { scroll: false });
              }}
            />
          </div>
        )}

        {(rawUser as { worldAccess?: { gateEnabled?: boolean } } | null)?.worldAccess
          ?.gateEnabled && (
          <div className="mb-6 flex flex-wrap items-center justify-between gap-3 rounded-xl border border-primary/30 bg-primary/10 px-5 py-4">
            <div>
              <p className="text-body font-semibold text-foreground">
                Realpolitik Mode invite code
              </p>
              <p className="text-body-sm text-muted">
                View your access status and share your personal invite link with another player.
              </p>
            </div>
            <Link
              href="/access"
              className="inline-flex h-9 items-center rounded-lg bg-primary px-4 text-body-sm font-semibold text-primary-foreground transition-colors hover:bg-primary-dark"
            >
              Your invite code →
            </Link>
          </div>
        )}

        {isLoading ? (
          <div className="flex min-h-[50vh] items-center justify-center">
            <div className="flex flex-col items-center gap-3">
              <div className="h-7 w-7 animate-spin rounded-full border-2 border-primary border-t-transparent" />
              <p className="text-body-sm text-muted">{t("common.loading")}</p>
            </div>
          </div>
        ) : (
          <>
            {/* Clean, calm header with inline search */}
            <header className="mb-8 border-b border-card-border pb-6">
              <div className="flex flex-col gap-4 sm:flex-row sm:items-end sm:justify-between">
                <div className="min-w-0">
                  <h1 className="text-display font-semibold tracking-tight text-foreground">
                    {t("page.title")}
                  </h1>
                  <p className="mt-1 text-body text-muted">{t("page.subtitle")}</p>
                </div>
                <label className="relative block w-full shrink-0 sm:w-64">
                  <Search
                    className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-muted"
                    aria-hidden="true"
                  />
                  <input
                    type="search"
                    value={searchQuery}
                    onChange={(event) => setSearchQuery(event.currentTarget.value)}
                    placeholder={t("page.searchPlaceholder")}
                    aria-label={t("page.searchAria")}
                    className="h-9 w-full rounded-lg border border-card-border bg-card pl-9 pr-9 text-body-sm text-foreground outline-none transition-colors placeholder:text-muted focus:border-primary"
                  />
                  {searchQuery && (
                    <button
                      type="button"
                      onClick={() => setSearchQuery("")}
                      aria-label={t("page.clearSearchAria")}
                      className="absolute right-1.5 top-1/2 grid h-6 w-6 -translate-y-1/2 place-items-center rounded text-muted transition-colors hover:text-foreground"
                    >
                      <X className="h-3.5 w-3.5" />
                    </button>
                  )}
                </label>
              </div>
            </header>

            <div className="grid gap-8 lg:grid-cols-[192px_minmax(0,1fr)] lg:gap-12">
              {/* Quiet sidebar nav (horizontal scroll tabs on mobile) */}
              <nav
                aria-label={t("page.categoriesAria")}
                className="flex gap-1 overflow-x-auto border-b border-card-border lg:sticky lg:top-8 lg:block lg:self-start lg:overflow-visible lg:border-b-0"
              >
                {CONTROL_PANEL_BUCKETS.map((bucket) => (
                  <a
                    key={bucket.id}
                    href={`#settings-${bucket.id}`}
                    onClick={() => setSearchQuery("")}
                    className="flex shrink-0 items-center gap-2.5 whitespace-nowrap border-b-2 border-transparent px-3 py-2 text-body-sm font-medium text-muted transition-colors hover:border-card-border hover:text-foreground lg:mb-0.5 lg:w-full lg:rounded-md lg:border-b-0 lg:px-2.5 lg:py-2 lg:hover:bg-card-elevated/60"
                  >
                    <span className="shrink-0 text-muted">
                      <BucketIcon id={bucket.id} />
                    </span>
                    <span>{t(bucket.labelKey)}</span>
                  </a>
                ))}
              </nav>

              <div className="min-w-0 space-y-12">
                {!hasSearchResults && (
                  <div className="rounded-xl border border-dashed border-card-border bg-card px-6 py-12 text-center">
                    <Search className="mx-auto h-5 w-5 text-muted" />
                    <h2 className="mt-3 text-body font-semibold text-foreground">
                      {t("page.noResultsTitle")}
                    </h2>
                    <p className="mt-1 text-body-sm text-muted">{t("page.noResultsHint")}</p>
                    <button
                      type="button"
                      onClick={() => setSearchQuery("")}
                      className="mt-4 rounded-lg bg-primary px-3.5 py-1.5 text-body-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
                    >
                      {t("page.clearSearch")}
                    </button>
                  </div>
                )}

                {CONTROL_PANEL_BUCKETS.map((bucket) => {
                  const matchingSections = availableSections.filter(
                    (section) =>
                      bucket.sectionIds.includes(section.id) &&
                      sectionMatchesQuery(section, normalizedSearch, sectionSearchText(section))
                  );
                  const quickMatches = bucketQuickSettingsMatch(
                    bucket,
                    normalizedSearch,
                    bucketSearchText(bucket)
                  );
                  if (matchingSections.length === 0 && !quickMatches) return null;

                  const primarySections = matchingSections.filter(
                    (section) => !ADVANCED_SECTION_IDS.has(section.id)
                  );
                  const advancedSections = matchingSections.filter((section) =>
                    ADVANCED_SECTION_IDS.has(section.id)
                  );
                  const showProfileMedia =
                    bucket.id === "game" &&
                    !!effectiveCharacter &&
                    (!normalizedSearch ||
                      "profile avatar photo header image border frame recommendations".includes(
                        normalizedSearch
                      ));

                  return (
                    <section
                      key={bucket.id}
                      id={`settings-${bucket.id}`}
                      className="scroll-mt-8 space-y-4"
                    >
                      <div className="border-b border-card-border pb-3">
                        <h2 className="text-body-lg font-semibold tracking-tight text-foreground">
                          {t(bucket.labelKey)}
                        </h2>
                        <p className="mt-0.5 text-body-sm text-muted">{t(bucket.summaryKey)}</p>
                      </div>

                      {quickMatches && renderBucketQuickSettings(bucket.id)}

                      {showProfileMedia && (
                        <div className="divide-y divide-card-border overflow-hidden rounded-xl border border-card-border bg-card">
                          <div className="flex flex-col gap-2 px-5 py-4 sm:flex-row sm:items-center sm:justify-between">
                            <div>
                              <p className="text-body font-medium text-foreground">
                                {t("page.publicProfileMedia")}
                              </p>
                              <p className="mt-0.5 text-body-sm text-muted">
                                {t("page.publicProfileMediaHint")}
                              </p>
                            </div>
                            {recommendations.length > 0 && (
                              <RecommendationsBlurb
                                recommendations={recommendations}
                                onSelectSection={selectSection}
                              />
                            )}
                          </div>
                          <div className="grid items-start gap-6 px-5 py-5 sm:grid-cols-[112px_minmax(0,1fr)]">
                            <div>
                              <ProfilePictureUpload
                                size="compact"
                                currentUrl={effectiveCharacter.avatarUrl}
                                characterName={effectiveCharacter.name}
                                patreonTier={rawUser?.patreonTier ?? null}
                                patreonExpiresAt={rawUser?.patreonExpiresAt ?? null}
                                onSuccess={(url) =>
                                  setCharacter((current) =>
                                    current ? { ...current, avatarUrl: url } : null
                                  )
                                }
                              />
                              <p className="mt-2 text-center text-body-sm text-muted">
                                {t("page.portrait")}
                              </p>
                            </div>
                            <div className="min-w-0">
                              <ProfileHeaderImageUpload
                                variant="compact"
                                currentUrl={effectiveCharacter.profileHeaderImageUrl}
                                characterName={effectiveCharacter.name}
                                onSuccess={(url) =>
                                  setCharacter((current) =>
                                    current ? { ...current, profileHeaderImageUrl: url } : null
                                  )
                                }
                              />
                              <p className="mt-2 text-body-sm text-muted">
                                {t("page.profileHeader")}
                              </p>
                            </div>
                          </div>
                          {(!normalizedSearch || "border frame".includes(normalizedSearch)) && (
                            <div className="px-5 py-4">
                              <ProfileBorderPicker
                                previewUrl={effectiveCharacter.avatarUrl}
                                previewName={effectiveCharacter.name}
                              />
                            </div>
                          )}
                        </div>
                      )}

                      {bucket.id === "game" &&
                        !hasVisibleCharacterSettings &&
                        (!normalizedSearch ||
                          "character create new".includes(normalizedSearch)) && (
                          <div className="rounded-xl border border-dashed border-card-border bg-card px-5 py-8 text-center">
                            <p className="text-body-sm text-muted">{t("page.noCharacter")}</p>
                            <div className="mt-4 flex flex-wrap justify-center gap-2">
                              <Link
                                href="/create-character"
                                className="inline-flex h-9 items-center rounded-lg bg-primary px-4 text-body-sm font-medium text-primary-foreground transition-colors hover:bg-primary/90"
                              >
                                {t("page.createCharacter")}
                              </Link>
                              {userData?.isAdmin && (
                                <Link
                                  href="/create-imperial-character"
                                  className="inline-flex h-9 items-center rounded-lg border border-card-border bg-background px-4 text-body-sm font-medium text-foreground transition-colors hover:bg-card-elevated"
                                >
                                  {t("page.createImperialCharacter")}
                                </Link>
                              )}
                            </div>
                          </div>
                        )}

                      {primarySections.length > 0 && renderSectionCards(primarySections)}

                      {advancedSections.length > 0 && (
                        <div className="space-y-2 pt-2">
                          <p className="text-body-sm font-medium text-muted">
                            {t("page.advancedTitle")}
                          </p>
                          {renderSectionCards(advancedSections)}
                        </div>
                      )}

                      {bucket.id === "game" &&
                        hasVisibleCharacterSettings &&
                        !normalizedSearch &&
                        (hasImperialCharacter || userData?.isAdmin) && (
                          <div className="flex flex-wrap items-center gap-3 pt-1">
                            {hasImperialCharacter && (
                              <button
                                type="button"
                                onClick={handleSwitchCharacterType}
                                className="h-9 rounded-lg border border-card-border bg-card px-3.5 text-body-sm font-medium text-foreground transition-colors hover:bg-card-elevated"
                              >
                                {isImperial
                                  ? t("page.switchToRegular")
                                  : t("page.switchToImperial")}
                              </button>
                            )}
                            {userData?.isAdmin && (
                              <>
                                <Link
                                  href="/create-character"
                                  className="text-body-sm font-medium text-primary hover:underline"
                                >
                                  {t("page.createAnotherCharacter")}
                                </Link>
                                <Link
                                  href="/create-imperial-character"
                                  className="text-body-sm font-medium text-muted hover:text-foreground hover:underline"
                                >
                                  {t("page.createImperialCharacterPlus")}
                                </Link>
                              </>
                            )}
                          </div>
                        )}
                    </section>
                  );
                })}
              </div>
            </div>

            <footer className="mt-14 border-t border-card-border pt-6">
              <Link
                href="/dashboard"
                className="inline-flex items-center gap-1.5 text-body-sm text-muted transition-colors hover:text-foreground"
              >
                <ChevronLeft className="h-4 w-4" aria-hidden />
                {t("page.backToDashboard")}
              </Link>
            </footer>
          </>
        )}
      </div>
    </div>
  );
}
