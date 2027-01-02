import { SharedGameLink } from "@/components/SharedGameLink";
import { MobileDockTheme } from "@/components/MobileDockTheme";
import { MobileLinkHandler } from "@/components/MobileLinkHandler";
import type { Metadata, Viewport } from "next";
import {
  isClientShellUserAgent,
  hasNativeStatusDockUserAgent,
  isInAppWebViewUserAgent,
  isIosStoreAppUserAgent,
  isStoreAppUserAgent,
  hasNativeTopBarUserAgent,
} from "@/lib/displayMode";
import {
  Fraunces,
  Geist,
  Geist_Mono,
  JetBrains_Mono,
  Lora,
  Permanent_Marker,
} from "next/font/google";
import { redirect } from "next/navigation";
import Script from "next/script";
import { cookies, headers } from "next/headers";
import { NextIntlClientProvider } from "next-intl";
import { getLocale, getMessages, getTranslations } from "next-intl/server";
import {
  ShellOverlaysBottom,
  ShellOverlaysTop,
  type ShellFlags,
} from "@/components/shell/ShellOverlays";
import { LightShellGuard } from "@/components/LightShellGuard";
import { shouldUseLightShell } from "@/lib/shell/lightShell";
import { FeedbackProvider } from "@/contexts/FeedbackContext";
import { ThemeProvider } from "@/contexts/ThemeContext";
import { BrowserPreferencesProvider } from "@/contexts/BrowserPreferencesContext";
import { ToastProvider } from "@/contexts/ToastContext";
import { CharacterStatsProvider } from "@/contexts/CharacterStatsContext";
import { AppInterfaceProvider } from "@/contexts/InterfaceContext";
import { CurrencyProvider } from "@/contexts/CurrencyContext";
import { RegisteredCountriesProvider } from "@/contexts/RegisteredCountriesContext";
import { getRegisteredCountryIds } from "@/lib/country/registeredCountries";
import { loadCountryNameOverrides } from "@/lib/country/countryIdentity";
import { buildCurrencyBaselineRates } from "@/lib/currency/baselineRates";
import { getEnabledCountryIdsFromDb } from "@/lib/countryAccess";
import { getDb } from "@/lib/mongodb";
import { getCachedWorldFlags, type WorldFlagsPayload } from "@/lib/world/loadWorldFlags";
import { getCachedPollBanner } from "@/lib/pollBannerCache";
import type { PollBannerSnapshot } from "@/lib/pollBanner";
import {
  filterGlobalAlertsForUser,
  getCachedActiveGlobalAlertsRaw,
  type GlobalAlertClientDto,
} from "@/lib/globalAlerts/loadActiveGlobalAlerts";
import { isChromeHiddenPath } from "@/lib/constants/layoutPaths";
import { COUNTRY_ORDER, type CountryId } from "@/lib/constants/countries";
import { isSingleplayer } from "@/lib/singleplayer";
import { CookieConsentBanner } from "@/components/CookieConsent";
import { COOKIE_CONSENT_KEY } from "@/lib/analytics/storageKeys";
import { BROWSER_PREFERENCES_STORAGE_KEY } from "@/lib/browserPreferences";
import { GA_MEASUREMENT_ID, shouldRenderGoogleAnalytics } from "@/lib/googleAnalytics";
import { buildGoogleAnalyticsBootstrapScript } from "@/lib/googleAnalyticsBootstrap";
import { DeferredAnalytics } from "@/components/DeferredAnalytics";
import { CDN_LOGO_URL } from "@/lib/images/cdnStaticUrls";
import { SITE_BRAND, SITE_SUBTITLE, buildSiteDescription, getSiteUrl } from "@/lib/siteMetadata";
import { getSiteBrand } from "@/lib/branding";
import { nationKeywords } from "@/lib/marketing/marketedWorld";
import { getMarketedWorldSafe } from "@/lib/marketing/marketedWorldServer";
import { getAuthUser, verifyAuth } from "@/lib/auth";
import { AUTH_COOKIE_NAME } from "@/lib/authCookieName";
import {
  getCachedMaintenanceStatus,
  isMaintenanceBypassPath,
  type MaintenanceStatusSnapshot,
} from "@/lib/maintenanceStatus";
import {
  DEFERRED_CORP_CLIENT_NAMESPACES,
  omitClientNamespaces,
  pickClientNamespaces,
  SHELL_CLIENT_NAMESPACES,
} from "@/i18n/clientCatalog";
import { resolveNavbarPageCountry } from "@/lib/navigation/resolveNavbarPageCountry";
import "./globals.css";
import { DEFAULT_SEED_PRESET } from "@/lib/constants/seedPreset";

// Geist Sans is the only preloaded family: it renders above the fold on a
// cold anonymous load, including the landing page's LCP element. The mono
// families load lazily and would otherwise compete for the connection during
// first paint. `display: "swap"` plus next/font's size-adjust fallback avoids
// layout shift.
//
// Variable classes go on <html>, not <body>: the Tailwind theme declares
// --font-sans on :root as var(--font-geist-sans), and a custom property only
// resolves against variables on its own element or an ancestor.
const geistSans = Geist({
  variable: "--font-geist-sans",
  subsets: ["latin"],
  display: "swap",
});

const geistMono = Geist_Mono({
  variable: "--font-geist-mono",
  subsets: ["latin"],
  display: "swap",
  preload: false,
});

// Classic interface headings use the same editorial families that shipped
// before the October 3 redesign. Neither is preloaded because modern mode is
// the default and should not pay for fonts it never renders.
const lora = Lora({
  variable: "--font-lora",
  subsets: ["latin"],
  style: ["normal", "italic"],
  display: "swap",
  preload: false,
});

const fraunces = Fraunces({
  variable: "--font-fraunces",
  subsets: ["latin"],
  display: "swap",
  preload: false,
});

// Used by the 1953 CRT command theme (globals.css) and by the Blend campaign /
// election screens, which set every numeric and label in it. Neither is the
// default landing surface, so it stays out of the preload set.
const jetbrainsMono = JetBrains_Mono({
  variable: "--font-jetbrains-mono",
  subsets: ["latin"],
  display: "swap",
  preload: false,
});

// Used only by the RP-mode "A House/WORLD Divided" Option C brand mark.
const permanentMarker = Permanent_Marker({
  variable: "--font-marker",
  weight: "400",
  subsets: ["latin"],
  display: "swap",
  preload: false,
});

const siteUrl = getSiteUrl();
const defaultDocumentTitle = `${SITE_BRAND} | ${SITE_SUBTITLE}`;
// Optional self-hosted umami tag. Both vars must be set; see the script block
// at the end of the layout for why the host is not hardcoded.
const umamiSrc = process.env.NEXT_PUBLIC_UMAMI_SRC?.trim();
const umamiWebsiteId = process.env.NEXT_PUBLIC_UMAMI_WEBSITE_ID?.trim();

/**
 * Edge to edge on notched phones. Without `cover`, iOS insets the page below
 * the status bar and content scrolls through the strip above the sticky
 * navbar. The navbar, drawers, modals and bottom status bar pad themselves
 * with env(safe-area-inset-*), which only resolves to non-zero under `cover`.
 */
export const viewport: Viewport = {
  width: "device-width",
  initialScale: 1,
  viewportFit: "cover",
};

/**
 * Async so the description and SEO keywords reflect the countries currently
 * open to players. Source of truth is `lib/marketing/marketedWorldServer`,
 * served from a 5-minute in-process cache (no Mongo round-trip per request).
 */
export async function generateMetadata(): Promise<Metadata> {
  const world = await getMarketedWorldSafe();
  let siteBrand = SITE_BRAND;
  try {
    const db = await getDb();
    const worldFlags = await getCachedWorldFlags(db);
    siteBrand = getSiteBrand(worldFlags.regionMode);
  } catch {
    // Keep default brand on transient DB hiccup.
  }
  const documentTitle = `${siteBrand} | ${SITE_SUBTITLE}`;
  const description = buildSiteDescription(world);
  const keywords = [
    "political simulation game",
    "economic simulation",
    "multiplayer elections",
    "congress",
    "parliament",
    "campaigns",
    "corporations",
    "forex",
    ...nationKeywords(world.playable),
  ].join(", ");

  return {
    title: documentTitle,
    // Icons are automatically picked up from icon.png and apple-icon.png in app directory
    description,
    manifest: "/manifest.webmanifest",
    metadataBase: new URL(siteUrl),
    openGraph: {
      title: documentTitle,
      description,
      type: "website",
      siteName: siteBrand,
      url: siteUrl,
      locale: "en_US",
      images: [
        {
          url: CDN_LOGO_URL,
          width: 256,
          height: 256,
          alt: siteBrand,
        },
      ],
    },
    twitter: {
      card: "summary_large_image",
      title: documentTitle,
      description,
      images: [CDN_LOGO_URL],
    },
    keywords,
  };
}

const jsonLd = {
  "@context": "https://schema.org",
  "@type": "WebApplication",
  name: SITE_BRAND,
  applicationCategory: "Game",
  operatingSystem: "Web",
};

export default async function RootLayout({
  children,
}: Readonly<{
  children: React.ReactNode;
}>) {
  const [cookieStore, requestHeaders, locale, intlMessages, t, world] = await Promise.all([
    cookies(),
    headers(),
    getLocale(),
    getMessages(),
    getTranslations("layout"),
    getMarketedWorldSafe(),
  ]);
  // Animated typing was for the 1991 iteration only; render the wordmark statically.
  const typedWordmark = false;
  const userAgent = requestHeaders.get("user-agent") ?? "";
  // Both the Capacitor app and the AHDClient mobile shell: no ad slots, no
  // consent prompts, no cookie banner inside an app webview.
  const isNativeApp = isInAppWebViewUserAgent(userAgent);
  const isClientShell = isClientShellUserAgent(userAgent);
  // The 2.10 phone app shows status in its own dock; keep one bar on screen.
  const nativeStatusDock = hasNativeStatusDockUserAgent(userAgent);
  const nativeTopBar = hasNativeTopBarUserAgent(userAgent);
  const isStoreApp = isStoreAppUserAgent(userAgent);
  const isIosStoreApp = isIosStoreAppUserAgent(userAgent);
  const host = requestHeaders.get("host");
  const pathname = requestHeaders.get("x-pathname") ?? "/";
  // Only a cookie's presence is checked, not its validity: this is the hint that
  // lets the status bar start its per-user request with the first paint instead
  // of one `/api/client-nav` round trip later. An expired token costs one
  // request that can only 401, which the shared status request then treats as a
  // sign-out. A singleplayer build has no session cookie and no account, and
  // keeps its local character without this hint.
  const hasSessionCookie = Boolean(cookieStore.get(AUTH_COOKIE_NAME)?.value);
  const rawDisplayMode = cookieStore.get("ahd-display-mode")?.value;
  const displayMode: "focused" | "classic" | undefined =
    rawDisplayMode === "focused" || rawDisplayMode === "classic" ? rawDisplayMode : undefined;
  const interfaceMode =
    cookieStore.get("ahd-interface-mode")?.value === "classic" ? "classic" : "modern";

  const isWikiSubdomain =
    host === "wiki.ahousedividedgame.com" || (host?.startsWith("wiki.") ?? false);
  // Server component, so this is a plain call. Throws on a deployment
  // that sets SINGLEPLAYER, by design: see @/lib/singleplayer.
  const singleplayer = isSingleplayer();
  const lightShell = shouldUseLightShell({
    // Only a path the proxy actually reported: a missing header must never
    // select the light shell.
    pathname: requestHeaders.get("x-pathname") ?? "",
    hasSessionCookie,
    singleplayer,
    isWikiSubdomain,
    isNativeApp,
    isClientShell,
    isStoreApp,
  });

  // Runtime country sets hydrated into the client tree via RegisteredCountriesProvider:
  //  - `registered` (COUNTRY_ORDER ∪ activated latent countries, e.g. a seceded SCO/WAL) for
  //    admin tooling, which manages every country that exists.
  //  - `enabled` (the player-live subset) for the player-facing nation switcher, so a
  //    registered-but-not-yet-enabled country stays hidden until activation flips it on.
  // The root layout must never crash on a DB hiccup - fall back to the static base.
  let registeredCountries: CountryId[] = COUNTRY_ORDER;
  let enabledCountries: CountryId[] = COUNTRY_ORDER;
  let activePreset = DEFAULT_SEED_PRESET;
  let initialWorldFlags: WorldFlagsPayload | undefined;
  let initialPollBanner: PollBannerSnapshot | null | undefined;
  let initialGlobalAlerts: GlobalAlertClientDto[] | undefined;
  // Runtime renames, so client surfaces stop naming a country by its compiled
  // seed name after something has renamed it.
  let countryNameOverrides: Partial<Record<CountryId, string>> = {};
  const shouldFetchPollBanner = !isWikiSubdomain && !isChromeHiddenPath(pathname);
  const shouldFetchGlobalAlerts = !lightShell && !isWikiSubdomain && hasSessionCookie;
  try {
    const db = await getDb();
    const [registered, enabled, worldFlags, nameOverrides, pollBanner, rawAlertsResult] =
      await Promise.all([
        getRegisteredCountryIds(db),
        getEnabledCountryIdsFromDb(db),
        getCachedWorldFlags(db),
        loadCountryNameOverrides(db),
        shouldFetchPollBanner
          ? getCachedPollBanner().catch(() => null)
          : Promise.resolve(undefined),
        shouldFetchGlobalAlerts
          ? Promise.all([
              getAuthUser().catch(() => null),
              getCachedActiveGlobalAlertsRaw(db).catch(() => null),
            ])
          : Promise.resolve(null),
      ]);
    registeredCountries = registered;
    enabledCountries = enabled;
    initialWorldFlags = worldFlags;
    activePreset = worldFlags.preset ?? DEFAULT_SEED_PRESET;
    countryNameOverrides = nameOverrides;
    if (shouldFetchPollBanner) initialPollBanner = pollBanner;
    if (rawAlertsResult) {
      const [authUser, rawAlerts] = rawAlertsResult;
      if (authUser && rawAlerts) {
        initialGlobalAlerts = filterGlobalAlertsForUser(rawAlerts, authUser.userId);
      }
    }
  } catch {
    // keep the COUNTRY_ORDER + DEFAULT_SEED_PRESET + no-override fallback
  }

  let initialMaintenanceStatus: MaintenanceStatusSnapshot = {
    mode: "off",
    enabled: false,
    reason: "",
    expectedEnd: "",
  };
  if (!singleplayer && !isMaintenanceBypassPath(pathname)) {
    // Fail-open if the maintenance lookup throws. The proxy is the primary
    // gate; this layout-level check is defense in depth, so a transient DB
    // blip here should render the page rather than 500 the whole layout.
    //
    // Only "full" redirects every page - "partial" leaves pages reachable.
    try {
      initialMaintenanceStatus = await getCachedMaintenanceStatus();
    } catch (err) {
      console.warn("[layout] maintenance lookup failed; rendering page", err);
    }
    if (initialMaintenanceStatus.mode === "full") {
      // verifyAuth now propagates non-JOSE errors so transient throws don't
      // silently log users out elsewhere. Here we fail closed - any failure
      // to confirm admin during maintenance mode redirects to /maintenance.
      let authPayload: Awaited<ReturnType<typeof verifyAuth>> = null;
      try {
        authPayload = await verifyAuth();
      } catch (err) {
        console.warn("[layout] verifyAuth threw during maintenance check", err);
      }
      if (authPayload?.isAdmin !== true) {
        redirect("/maintenance");
      }
    }
  } else if (!singleplayer && !isWikiSubdomain) {
    try {
      initialMaintenanceStatus = await getCachedMaintenanceStatus();
    } catch {
      // keep the default off snapshot on transient DB errors
    }
  }

  // Fallback display rates for currencies outside the forex set. Built here on
  // the server so the client does not need the whole country config to price an
  // economy-anchored label.
  const currencyBaselineRates = buildCurrencyBaselineRates(activePreset);

  const initialPageCountry = await resolveNavbarPageCountry({
    pathname,
    search: requestHeaders.get("x-search"),
  });
  // Root layout does not re-render on client navigation. Signed-in players
  // receive the non-corporation catalog once here while nested layouts provide
  // `corporations`; signed-out visits keep the lean shell subset.
  const clientMessages = hasSessionCookie
    ? omitClientNamespaces(intlMessages, DEFERRED_CORP_CLIENT_NAMESPACES)
    : pickClientNamespaces(intlMessages, SHELL_CLIENT_NAMESPACES);
  // Loaded only when the shell is full, so the anonymous landing and sign-in
  // bundles do not carry the signed-in overlays.
  const shellFull = lightShell ? null : await import("@/components/shell/ShellOverlaysFull");
  const shellFlags: ShellFlags = {
    light: lightShell,
    pathname,
    isWikiSubdomain,
    singleplayer,
    isNativeApp,
    isClientShell,
    isStoreApp,
    nativeStatusDock,
    nativeTopBar,
    displayMode,
    initialPageCountry,
    typedWordmark,
    initialMaintenanceStatus,
    initialPollBanner,
    initialGlobalAlerts,
  };

  const renderGoogleAnalytics =
    !singleplayer &&
    !isNativeApp &&
    shouldRenderGoogleAnalytics(pathname, { storeApp: isStoreApp });

  // The pre-paint consent script adds a browser-only attribute to this element.
  return (
    <html
      suppressHydrationWarning
      lang={locale}
      data-store-app={isStoreApp ? "true" : undefined}
      data-native-topbar={nativeTopBar ? "true" : undefined}
      data-store-os={isStoreApp ? (isIosStoreApp ? "ios" : "android") : undefined}
      data-interface={interfaceMode}
      className={`${geistSans.variable} ${geistMono.variable} ${lora.variable} ${fraunces.variable} ${jetbrainsMono.variable} ${permanentMarker.variable}`}
    >
      <body className="antialiased">
        <script
          id="ld-json"
          type="application/ld+json"
          dangerouslySetInnerHTML={{
            __html: JSON.stringify({
              ...jsonLd,
              name: getSiteBrand(initialWorldFlags?.regionMode),
              description: buildSiteDescription(world),
            }).replace(/</g, "\\u003c"),
          }}
        />
        <Script
          id="display-mode"
          strategy="beforeInteractive"
          dangerouslySetInnerHTML={{
            __html: `window.__AHD_DISPLAY_MODE=${JSON.stringify(displayMode ?? null).replace(/</g, "\\u003c")};`,
          }}
        />
        {/* Applied before first paint so a returning player never sees the
            consent banner flash, and a first-time visitor gets it as part of
            FCP instead of a post-hydration mount. See CookieConsentBanner. */}
        <Script
          id="cookie-consent-mode"
          strategy="beforeInteractive"
          dangerouslySetInnerHTML={{
            __html: `try{var c=localStorage.getItem(${JSON.stringify(COOKIE_CONSENT_KEY)});if(c==="accepted"||c==="rejected"){document.documentElement.dataset.cookieConsent=c;}}catch(e){}`,
          }}
        />
        {/* Applied before first paint so low-RAM devices and opt-ins skip
            heavy blurs and continuous animations on the very first frame. */}
        <Script
          id="low-ram-mode"
          strategy="beforeInteractive"
          dangerouslySetInnerHTML={{
            __html: `try{var p=JSON.parse(localStorage.getItem(${JSON.stringify(BROWSER_PREFERENCES_STORAGE_KEY)})||"{}");var m=p&&p.lowRamMode;var n=navigator;var c=n&&n.connection;var low=m==="on"||(m!=="off"&&((typeof n.deviceMemory==="number"&&n.deviceMemory<=2)||(c&&c.saveData===true)));if(low){document.documentElement.dataset.lowRam="true";}}catch(e){}`,
          }}
        />
        <a
          href="#main-content"
          className="absolute -top-24 left-4 z-[200] rounded-lg bg-primary px-4 py-2 text-body font-medium text-primary-foreground outline-none transition-[top] duration-150 focus:top-4 focus:ring-2 focus:ring-primary focus:ring-offset-2 focus:ring-offset-background"
        >
          {t("skipToMainContent")}
        </a>
        <NextIntlClientProvider locale={locale} messages={clientMessages}>
          {isStoreApp && <MobileLinkHandler />}
          {isStoreApp && <MobileDockTheme />}
          <RegisteredCountriesProvider
            value={{
              registered: registeredCountries,
              enabled: enabledCountries,
              preset: activePreset,
              nameOverrides: countryNameOverrides,
              regionMode: initialWorldFlags?.regionMode ?? "full",
            }}
          >
            <AppInterfaceProvider initialMode={interfaceMode} initialHasSession={hasSessionCookie}>
              <CurrencyProvider
                baselineRates={currencyBaselineRates}
                initialWorldFlags={initialWorldFlags}
                enableLiveWorldFlags={!lightShell}
              >
                <ThemeProvider>
                  <BrowserPreferencesProvider>
                    <FeedbackProvider>
                      <ToastProvider>
                        <CharacterStatsProvider>
                          {isStoreApp && <SharedGameLink hasSession={hasSessionCookie} />}
                          <ShellOverlaysTop {...shellFlags} full={shellFull} />
                          {lightShell && <LightShellGuard />}
                          {/* overflow-x-CLIP, not -hidden: hidden makes this element the
                            scroll container for every `position: sticky` descendant
                            (admin status bar / sidebars / table headers), which both
                            displaces them by their `top` offset at rest and prevents
                            them from ever sticking to the viewport. clip gives the same
                            horizontal clipping without creating a scroll container. */}
                          {/* min-h-svh keeps the footer and ad strip below the fold
                            while a route is loading. Without it the page area
                            collapsed to its skeleton on every navigation, the
                            footer rose into view, then was shoved back down when
                            the content landed. */}
                          <main
                            id="main-content"
                            className={
                              nativeStatusDock
                                ? "min-h-svh min-w-0 overflow-x-clip pb-[calc(1rem+var(--native-dock-height,0px))]"
                                : "min-h-svh min-w-0 overflow-x-clip pb-[max(3.5rem,var(--status-bar-height,0px),var(--mobile-dock-height,0px))]"
                            }
                            tabIndex={-1}
                          >
                            {!singleplayer && !isNativeApp && (
                              <DeferredAnalytics
                                enablePostHog={!isWikiSubdomain}
                                enableGoogleAnalytics={!isStoreApp}
                              />
                            )}
                            {children}
                          </main>
                          <ShellOverlaysBottom {...shellFlags} full={shellFull} />
                          {/* Singleplayer loads no analytics (see below), so there is
                              nothing to consent to. */}
                          {!isNativeApp && !singleplayer && <CookieConsentBanner />}
                          {/* A singleplayer build runs on the player's machine with no
                              account and nothing to measure, so none of the telemetry
                              or ad tags below have a job there. Page views are covered
                              by the self-hosted umami tag below. */}
                          {!singleplayer && (
                            <>
                              {renderGoogleAnalytics ? (
                                <>
                                  <Script
                                    id="google-analytics"
                                    strategy="lazyOnload"
                                    dangerouslySetInnerHTML={{
                                      __html:
                                        buildGoogleAnalyticsBootstrapScript(GA_MEASUREMENT_ID),
                                    }}
                                  />
                                  <Script
                                    src={`https://www.googletagmanager.com/gtag/js?id=${GA_MEASUREMENT_ID}`}
                                    strategy="lazyOnload"
                                  />
                                </>
                              ) : null}
                              {/* Optional self-hosted umami tag. The host is
                                  configured rather than hardcoded: the old
                                  analytics.lakesidegames.net instance stopped
                                  resolving, and the hardcoded tag shipped a
                                  failed request plus a console error (a Best
                                  Practices failure) on every page. Set both
                                  NEXT_PUBLIC_UMAMI_SRC and
                                  NEXT_PUBLIC_UMAMI_WEBSITE_ID to enable it. */}
                              {umamiSrc && umamiWebsiteId ? (
                                <Script
                                  id="umami-analytics"
                                  src={umamiSrc}
                                  data-website-id={umamiWebsiteId}
                                  strategy="afterInteractive"
                                />
                              ) : null}
                            </>
                          )}
                        </CharacterStatsProvider>
                      </ToastProvider>
                    </FeedbackProvider>
                  </BrowserPreferencesProvider>
                </ThemeProvider>
              </CurrencyProvider>
            </AppInterfaceProvider>
          </RegisteredCountriesProvider>
        </NextIntlClientProvider>
      </body>
    </html>
  );
}
