"use client";

import { Suspense, useReducer, useEffect, useCallback, useMemo, useRef, useState } from "react";
import { useTranslations } from "next-intl";
import Image from "next/image";
import { SHELL_LOGO_URL } from "@/lib/images/cdnStaticUrls";
import { usePathname, useRouter } from "next/navigation";
import type { CountryId } from "@/lib/constants/countriesCore";
import { useToast } from "@/contexts/ToastContext";
import { buildStatusStats, useCharacterStats } from "@/contexts/CharacterStatsContext";
import { useAuthMe, useHasSession } from "@/contexts/AuthDataContext";
import { useStatusBarLayout } from "./statusbar/useStatusBarLayout";
import { useInterface } from "@/contexts/InterfaceContext";
import { buildClientStatusUrl, fetchClientStatusJson } from "@/lib/statusBar/clientStatusRequest";
import dynamic from "next/dynamic";

const Navbar = dynamic(() => import("./Navbar").then((m) => m.Navbar));
const ExperimentalNavbar = dynamic(() =>
  import("./ExperimentalNavbar").then((m) => m.ExperimentalNavbar)
);
import { Wordmark } from "./Wordmark";
import { PageAlerts } from "./navbar/PageAlerts";
import { NavbarTopFlair } from "./NavbarTopFlair";
const FeedbackModal = dynamic(
  () => import("./FeedbackModal").then((module) => module.FeedbackModal),
  { ssr: false }
);
import { isChromeHiddenPath, isLightweightLayoutPath } from "@/lib/constants/layoutPaths";
import { useSurveyProbeReady } from "@/hooks/useSurveyProbeReady";
import { desktopNavigationLayout } from "@/lib/navigation/desktopNavigationLayout";
import { mobileNavigationLayout } from "@/lib/navigation/mobileNavigationLayout";
import { navigationVariantForAssignment } from "@/lib/analytics/navigationVariant";
import { CONSENT_EVENT, CONSENT_RESET_EVENT, getStoredConsent } from "@/components/CookieConsent";

const SurveyAvailabilityProbe = dynamic(
  () =>
    import("@/components/survey/SurveyAvailabilityProbe").then((m) => m.SurveyAvailabilityProbe),
  { ssr: false }
);

const ALLOWED_WITHOUT_CHARACTER = [
  "/settings",
  "/create-character",
  "/profile",
  "/help",
  "/contests",
  "/guides",
  "/feedback",
  "/admin",
  "/control",
  // A logged-in, characterless user who clicks "Just want to explore first?"
  // on /register should land on the world map, not get force-redirected to
  // /settings by the effect below.
  "/world",
];

interface AdminCharacter {
  id: string;
  name: string;
  countryId: string;
  party: string | null;
  detail?: string;
  isActive: boolean;
}

interface ImperialCharacterNav {
  id: string;
  name: string;
  countryId: string;
  royalHouse: string;
}

interface NavbarWrapperState {
  feedbackOpen: boolean;
  screenshotDataUrl: string | null;
  capturingFeedback: boolean;
  screenshotCaptureFailed: boolean;
  user: {
    username: string;
    isAdmin?: boolean;
    isModerator?: boolean;
    isJuniorDev?: boolean;
    singleplayer?: boolean;
    canSeeCampaignManager?: boolean;
    patreonTier?: string | null;
    isPatronActive?: boolean;
    sandboxTesterAccess?: boolean;
  } | null;
  hasCharacter: boolean;
  homeState: { id: string; name: string; countryId: string } | null;
  currentParty: { id: string; name: string; countryId: string } | null;
  activeElection: { id: string; seatId?: string; label: string } | null;
  cabinetOffice: { positionId: string; positionName: string; countryCode: string } | null;
  justiceOffice: { countryCode: string; seatNumber: number } | null;
  centralBankOffice: {
    countryCode: string;
    role: "chair" | "governor";
    href: string;
  } | null;
  governorOffice: { stateId: string; stateName: string; countryCode: string } | null;
  activePresidentElectionId: string | null;
  activePresidentElectionSeatId: string | null;
  unreadCount: number;
  myCorporationId: number | null;
  myCorporationHasGroup: boolean;
  myUnionId: string | null;
  isLoading: boolean;
  adminCharacters: AdminCharacter[] | null;
  canCreateSecondProfile: boolean;
  imperialCharacter: ImperialCharacterNav | null;
  isImperialMode: boolean;
  wikiDisabled: boolean;
  unionsEnabled: boolean;
  settlementCrisisLive: boolean;
}

type NavbarWrapperAction =
  | {
      type: "SET_USER_DATA";
      user: NavbarWrapperState["user"];
      hasCharacter: boolean;
      unreadCount: number;
      myCorporationId: number | null;
      myCorporationHasGroup: boolean;
      myUnionId: string | null;
      homeState: NavbarWrapperState["homeState"];
      currentParty: NavbarWrapperState["currentParty"];
      adminCharacters: NavbarWrapperState["adminCharacters"];
      canCreateSecondProfile: boolean;
      imperialCharacter: NavbarWrapperState["imperialCharacter"];
      isImperialMode: boolean;
    }
  | { type: "SET_ACTIVE_ELECTION"; activeElection: NavbarWrapperState["activeElection"] }
  | { type: "SET_CABINET_OFFICE"; cabinetOffice: NavbarWrapperState["cabinetOffice"] }
  | { type: "SET_JUSTICE_OFFICE"; justiceOffice: NavbarWrapperState["justiceOffice"] }
  | {
      type: "SET_CENTRAL_BANK_OFFICE";
      centralBankOffice: NavbarWrapperState["centralBankOffice"];
    }
  | { type: "SET_GOVERNOR_OFFICE"; governorOffice: NavbarWrapperState["governorOffice"] }
  | { type: "SET_ACTIVE_PRESIDENT_ELECTION_ID"; id: string | null; seatId: string | null }
  | { type: "SET_WIKI_DISABLED"; wikiDisabled: boolean }
  | { type: "SET_SETTLEMENT_CRISIS_LIVE"; settlementCrisisLive: boolean }
  | { type: "SET_UNIONS_ENABLED"; unionsEnabled: boolean }
  | { type: "CLEAR_ALL" }
  | { type: "SET_LOADING"; isLoading: boolean }
  | { type: "OPEN_FEEDBACK"; screenshotDataUrl: string | null; screenshotCaptureFailed: boolean }
  | { type: "CLOSE_FEEDBACK" }
  | { type: "SET_CAPTURING_FEEDBACK"; capturingFeedback: boolean }
  | { type: "SKIP_SCREENSHOT_OPEN_FEEDBACK" };

const initialState: NavbarWrapperState = {
  feedbackOpen: false,
  screenshotDataUrl: null,
  capturingFeedback: false,
  screenshotCaptureFailed: false,
  user: null,
  hasCharacter: false,
  homeState: null,
  currentParty: null,
  activeElection: null,
  cabinetOffice: null,
  justiceOffice: null,
  centralBankOffice: null,
  governorOffice: null,
  activePresidentElectionId: null,
  activePresidentElectionSeatId: null,
  unreadCount: 0,
  myCorporationId: null,
  myCorporationHasGroup: false,
  myUnionId: null,
  isLoading: true,
  adminCharacters: null,
  canCreateSecondProfile: false,
  imperialCharacter: null,
  isImperialMode: false,
  wikiDisabled: false,
  unionsEnabled: false,
  settlementCrisisLive: false,
};

function navbarWrapperReducer(
  state: NavbarWrapperState,
  action: NavbarWrapperAction
): NavbarWrapperState {
  switch (action.type) {
    case "SET_USER_DATA":
      return {
        ...state,
        user: action.user,
        hasCharacter: action.hasCharacter,
        unreadCount: action.unreadCount,
        myCorporationId: action.myCorporationId,
        myCorporationHasGroup: action.myCorporationHasGroup,
        myUnionId: action.myUnionId,
        homeState: action.homeState,
        currentParty: action.currentParty,
        adminCharacters: action.adminCharacters,
        canCreateSecondProfile: action.canCreateSecondProfile,
        imperialCharacter: action.imperialCharacter,
        isImperialMode: action.isImperialMode,
      };
    case "SET_ACTIVE_ELECTION":
      return { ...state, activeElection: action.activeElection };
    case "SET_CABINET_OFFICE":
      return { ...state, cabinetOffice: action.cabinetOffice };
    case "SET_JUSTICE_OFFICE":
      return { ...state, justiceOffice: action.justiceOffice };
    case "SET_CENTRAL_BANK_OFFICE":
      return { ...state, centralBankOffice: action.centralBankOffice };
    case "SET_GOVERNOR_OFFICE":
      return { ...state, governorOffice: action.governorOffice };
    case "SET_ACTIVE_PRESIDENT_ELECTION_ID":
      return {
        ...state,
        activePresidentElectionId: action.id,
        activePresidentElectionSeatId: action.seatId,
      };
    case "SET_WIKI_DISABLED":
      return { ...state, wikiDisabled: action.wikiDisabled };
    case "SET_SETTLEMENT_CRISIS_LIVE":
      return { ...state, settlementCrisisLive: action.settlementCrisisLive };
    case "SET_UNIONS_ENABLED":
      return { ...state, unionsEnabled: action.unionsEnabled };
    case "CLEAR_ALL":
      return {
        ...state,
        user: null,
        hasCharacter: false,
        homeState: null,
        currentParty: null,
        activeElection: null,
        cabinetOffice: null,
        justiceOffice: null,
        centralBankOffice: null,
        governorOffice: null,
        activePresidentElectionId: null,
        activePresidentElectionSeatId: null,
        unreadCount: 0,
        myCorporationId: null,
        myCorporationHasGroup: false,
        myUnionId: null,
        adminCharacters: null,
        canCreateSecondProfile: false,
        imperialCharacter: null,
        isImperialMode: false,
      };
    case "SET_LOADING":
      return { ...state, isLoading: action.isLoading };
    case "OPEN_FEEDBACK":
      return {
        ...state,
        feedbackOpen: true,
        capturingFeedback: false,
        screenshotDataUrl: action.screenshotDataUrl,
        screenshotCaptureFailed: action.screenshotCaptureFailed,
      };
    case "CLOSE_FEEDBACK":
      return {
        ...state,
        feedbackOpen: false,
        screenshotDataUrl: null,
        screenshotCaptureFailed: false,
      };
    case "SET_CAPTURING_FEEDBACK":
      return {
        ...state,
        capturingFeedback: action.capturingFeedback,
        screenshotCaptureFailed: false,
      };
    case "SKIP_SCREENSHOT_OPEN_FEEDBACK":
      return {
        ...state,
        screenshotDataUrl: null,
        screenshotCaptureFailed: true,
        feedbackOpen: true,
      };
    default:
      return state;
  }
}

export function NavbarWrapper({
  displayMode,
  initialPageCountry,
  singleplayer = false,
  clientShell = false,
  phoneApp = false,
  nativeStatusDock = false,
  typedWordmark = false,
}: {
  singleplayer?: boolean;
  clientShell?: boolean;
  /** The AHDClient phone app, which draws its own bottom tab bar. */
  phoneApp?: boolean;
  /** True when the phone app attached its native bottom dock and status strip. */
  nativeStatusDock?: boolean;
  displayMode?: "focused" | "classic";
  initialPageCountry?: CountryId | null;
  /** Type the site name in on load, in mono (1991 worlds). */
  typedWordmark?: boolean;
}) {
  const { mode: interfaceMode } = useInterface();
  const t = useTranslations("nav");
  const pathname = usePathname();
  const useLightweightNav = !singleplayer && isLightweightLayoutPath(pathname);
  const isExcludedPath = isChromeHiddenPath(pathname);
  const router = useRouter();
  const { showToast } = useToast();
  const { stats: heldStats, setStats: setCharacterStats } = useCharacterStats();
  const { navData, loading: authBootstrapLoading } = useAuthMe();
  const experimentUserId = navData?.user?.id;
  const experimentEligible =
    !singleplayer &&
    !useLightweightNav &&
    !isExcludedPath &&
    !!navData?.hasCharacter &&
    interfaceMode === "modern";
  const demographicsToastShown = useRef(false);
  /** The bar layout the status payload was fetched for; null until it is fetched. */
  const statusLayoutFetchedRef = useRef<string | null>(null);
  const statusOwnerRef = useRef<string | null>(null);
  // The status request's URL carries the bar layout. Both consumers (this and
  // the status bar) take it from the same hook, so they ask for the same URL and
  // the shared request module collapses them into one.
  const { layout: statusLayout, layoutSynced: statusLayoutSynced } = useStatusBarLayout();
  const hasSession = useHasSession();
  const surveyProbeReady = useSurveyProbeReady(!singleplayer && hasSession);
  const [playerSurveyAvailable, setPlayerSurveyAvailable] = useState(false);
  const [state, dispatch] = useReducer(navbarWrapperReducer, initialState);
  const [navigationVariant, setNavigationVariant] = useState<"a" | "b">("a");

  useEffect(() => {
    const target = window as Window & { __ahdNavigate?: (href: string) => boolean };
    const navigate = (href: string) => {
      if (typeof href !== "string" || !href.startsWith("/") || href.startsWith("//")) return false;
      router.push(href);
      return true;
    };
    target.__ahdNavigate = navigate;
    return () => {
      if (target.__ahdNavigate === navigate) delete target.__ahdNavigate;
    };
  }, [router]);

  useEffect(() => {
    if (!experimentUserId || !experimentEligible) return;
    let cancelled = false;
    let unsubscribe: (() => void) | undefined;
    const mobileViewport = window.matchMedia("(max-width: 1023px)");
    const loadVariant = () => {
      if (!mobileViewport.matches || getStoredConsent() !== "accepted") {
        setNavigationVariant("a");
        unsubscribe?.();
        unsubscribe = undefined;
        return;
      }
      void import("@/lib/analytics/posthogClient")
        .then(({ getPostHogClient }) => getPostHogClient())
        .then((client) => {
          if (!client || cancelled || getStoredConsent() !== "accepted") return;
          client.identify(experimentUserId);
          unsubscribe?.();
          unsubscribe = client.onFeatureFlags(() => {
            if (!cancelled) {
              const assignment = client.getFeatureFlag("navigation-redesign");
              setNavigationVariant(navigationVariantForAssignment(assignment));
            }
          });
        });
    };
    loadVariant();
    mobileViewport.addEventListener("change", loadVariant);
    window.addEventListener(CONSENT_EVENT, loadVariant);
    window.addEventListener(CONSENT_RESET_EVENT, loadVariant);
    return () => {
      cancelled = true;
      unsubscribe?.();
      mobileViewport.removeEventListener("change", loadVariant);
      window.removeEventListener(CONSENT_EVENT, loadVariant);
      window.removeEventListener(CONSENT_RESET_EVENT, loadVariant);
    };
  }, [experimentUserId, experimentEligible]);

  const fetchStatusData = useCallback(
    async (layout: string | null | undefined, retryCount = 0) => {
      let shouldRetry = false;
      // Shared with StatusBar, which needs the same payload: one request and one
      // set of Mongo reads per page view instead of two.
      const result = await fetchClientStatusJson(buildClientStatusUrl(layout), {
        signal: AbortSignal.timeout(10_000),
        cache: "no-store",
      });

      if (!result.ok) {
        if ((result.status >= 500 || result.status === 0) && retryCount === 0) {
          shouldRetry = true;
        }
      } else {
        const data = result.data ?? {};

        if (data.status === "no-character") {
          setCharacterStats(null);
          return;
        }

        setCharacterStats(buildStatusStats(data));
      }

      if (shouldRetry) {
        setTimeout(() => {
          void fetchStatusData(layout, 1);
        }, 2_000);
      }
    },
    [setCharacterStats]
  );

  // The nav bootstrap and the status payload are separate requests. If another
  // session switched the active character between them, re-read the status so
  // the bar never shows one character's name over another's figures.
  const navCharacterId =
    (navData?.user?.character as { id?: string } | null | undefined)?.id ?? null;
  const reconciledPairRef = useRef<string | null>(null);
  useEffect(() => {
    if (!navCharacterId || !heldStats?.characterId) return;
    if (navCharacterId === heldStats.characterId) return;
    const pair = `${navCharacterId}:${heldStats.characterId}`;
    if (reconciledPairRef.current === pair) return;
    reconciledPairRef.current = pair;
    void fetchStatusData(statusLayout);
  }, [navCharacterId, heldStats?.characterId, statusLayout, fetchStatusData]);

  useEffect(() => {
    if (useLightweightNav || isExcludedPath) return;
    if (authBootstrapLoading) return;
    if (!navData) {
      // A failed bootstrap for a visitor who carries a session is not a sign-out:
      // keep the neutral skeleton rather than offering Sign in / Register.
      if (!hasSession) dispatch({ type: "SET_LOADING", isLoading: false });
      return;
    }

    dispatch({
      type: "SET_ACTIVE_PRESIDENT_ELECTION_ID",
      id: navData.activePresidentElectionId ?? null,
      seatId: navData.activePresidentElectionSeatId ?? null,
    });
    dispatch({ type: "SET_WIKI_DISABLED", wikiDisabled: navData.wikiDisabled ?? false });
    dispatch({
      type: "SET_SETTLEMENT_CRISIS_LIVE",
      settlementCrisisLive: navData.settlementCrisisLive ?? false,
    });
    dispatch({
      type: "SET_UNIONS_ENABLED",
      unionsEnabled: navData.unionsEnabled ?? false,
    });

    if (navData.user) {
      dispatch({
        type: "SET_USER_DATA",
        user: {
          username: navData.user.username,
          isAdmin: navData.user.isAdmin,
          isModerator: navData.user.isModerator,
          singleplayer: navData.user.singleplayer === true,
          canSeeCampaignManager: navData.user.canSeeCampaignManager,
          patreonTier: navData.user.patreonTier ?? null,
          isPatronActive: navData.user.isPatronActive ?? false,
          sandboxTesterAccess: navData.user.sandboxTesterAccess ?? false,
        },
        hasCharacter: navData.hasCharacter,
        unreadCount: navData.unreadCount ?? 0,
        myCorporationId: navData.myCorporationId ?? null,
        myCorporationHasGroup: navData.myCorporationHasGroup === true,
        myUnionId: navData.myUnionId ?? null,
        homeState: navData.homeState ?? null,
        currentParty: navData.currentParty ?? null,
        adminCharacters: (navData.adminCharacters as AdminCharacter[] | null) ?? null,
        canCreateSecondProfile: navData.canCreateSecondProfile === true,
        imperialCharacter: (navData.imperialCharacter as ImperialCharacterNav | null) ?? null,
        isImperialMode: navData.isImperialMode ?? false,
      });
      dispatch({ type: "SET_ACTIVE_ELECTION", activeElection: navData.activeElection ?? null });
      dispatch({ type: "SET_CABINET_OFFICE", cabinetOffice: navData.cabinetOffice ?? null });
      dispatch({ type: "SET_JUSTICE_OFFICE", justiceOffice: navData.justiceOffice ?? null });
      dispatch({
        type: "SET_CENTRAL_BANK_OFFICE",
        centralBankOffice: navData.centralBankOffice ?? null,
      });
      dispatch({
        type: "SET_GOVERNOR_OFFICE",
        governorOffice: (navData.governorOffice as NavbarWrapperState["governorOffice"]) ?? null,
      });

      if (navData.hasCharacter && navData.missingDemographics && !demographicsToastShown.current) {
        demographicsToastShown.current = true;
        setTimeout(() => {
          showToast(t("wrapper.demographicsToast"), "warning");
        }, 1500);
      }
    } else {
      dispatch({ type: "CLEAR_ALL" });
      setCharacterStats(null);
    }

    dispatch({ type: "SET_LOADING", isLoading: false });
  }, [
    authBootstrapLoading,
    hasSession,
    isExcludedPath,
    navData,
    setCharacterStats,
    showToast,
    t,
    useLightweightNav,
  ]);

  useEffect(() => {
    if (!singleplayer) return;
    const refresh = () => void fetchStatusData(statusLayout);
    window.addEventListener("ahd:turn-complete", refresh);
    return () => window.removeEventListener("ahd:turn-complete", refresh);
  }, [singleplayer, fetchStatusData, statusLayout]);

  // A different account owns different stats. Ignore the first resolution of the
  // bootstrap (no owner yet) so loading the page does not look like a switch and
  // refetch the payload the mount below already asked for.
  useEffect(() => {
    const owner = navData?.user?.id ?? null;
    if (owner === null) return;
    if (statusOwnerRef.current === null) {
      statusOwnerRef.current = owner;
      return;
    }
    if (statusOwnerRef.current === owner) return;
    statusOwnerRef.current = owner;
    statusLayoutFetchedRef.current = null;
  }, [navData?.user?.id]);

  useEffect(() => {
    if (useLightweightNav || isExcludedPath) return;
    // Character stats are per user; a visitor with no session cookie would only
    // get a 401. The cookie hint answers that at mount rather than after the auth
    // bootstrap, so the payload lands one round trip earlier. Singleplayer has no
    // account user and always has its local character.
    if (!hasSession && !singleplayer) return;
    // One render, not one round trip: the device layout has to be known before
    // the URL is built, and it is read after mount.
    if (!statusLayoutSynced) return;
    // One fetch per layout: a layout the account preference changes still needs
    // its own (narrower or wider) payload.
    if (statusLayoutFetchedRef.current === statusLayout) return;
    statusLayoutFetchedRef.current = statusLayout;
    void fetchStatusData(statusLayout);
  }, [
    fetchStatusData,
    hasSession,
    isExcludedPath,
    singleplayer,
    statusLayout,
    statusLayoutSynced,
    useLightweightNav,
  ]);

  useEffect(() => {
    if (useLightweightNav || isExcludedPath) return;
    if (state.isLoading) return;
    if (state.user && !state.hasCharacter) {
      const isAllowed = state.user.singleplayer
        ? pathname === "/settings" ||
          pathname.startsWith("/create-character") ||
          pathname.startsWith("/singleplayer")
        : ALLOWED_WITHOUT_CHARACTER.some((path) => pathname.startsWith(path));
      if (!isAllowed && pathname !== "/") {
        router.push(state.user.singleplayer ? "/create-character" : "/settings");
      }
    }
  }, [
    useLightweightNav,
    isExcludedPath,
    state.user,
    state.hasCharacter,
    state.isLoading,
    pathname,
    router,
  ]);

  const handleOpenFeedback = useCallback(async () => {
    if (state.capturingFeedback) return;

    dispatch({ type: "SET_CAPTURING_FEEDBACK", capturingFeedback: true });
    try {
      await new Promise<void>((resolve) => {
        requestAnimationFrame(() => {
          requestAnimationFrame(() => resolve());
        });
      });

      const { captureFeedbackScreenshot } =
        await import("@/lib/feedback/captureFeedbackScreenshot");
      const { dataUrl, captureFailed } = await captureFeedbackScreenshot();
      dispatch({
        type: "OPEN_FEEDBACK",
        screenshotDataUrl: dataUrl,
        screenshotCaptureFailed: captureFailed,
      });
    } catch {
      dispatch({ type: "OPEN_FEEDBACK", screenshotDataUrl: null, screenshotCaptureFailed: true });
    }
  }, [state.capturingFeedback]);

  const handleCloseFeedback = useCallback(() => {
    dispatch({ type: "CLOSE_FEEDBACK" });
  }, []);

  // Memoized so the memoized ExperimentalNavbar is not defeated by a fresh
  // object identity on every wrapper render.
  const activeCharacterProfile = useMemo(() => {
    if (!navData?.user) return undefined;
    const char = navData.isImperialMode
      ? (navData.user.imperialCharacter as {
          avatarUrl?: string | null;
          profileHeaderImageUrl?: string | null;
          borderKey?: string | null;
          tintColor?: string | null;
          name?: string;
        } | null)
      : (navData.user.character as {
          avatarUrl?: string | null;
          profileHeaderImageUrl?: string | null;
          borderKey?: string | null;
          tintColor?: string | null;
          name?: string;
        } | null);
    if (!char) return undefined;
    return {
      avatarUrl: char.avatarUrl ?? null,
      profileHeaderImageUrl: char.profileHeaderImageUrl ?? null,
      borderKey: char.borderKey ?? null,
      tintColor: char.tintColor ?? null,
      name: char.name ?? navData.characterName ?? navData.user.username,
    };
  }, [navData]);

  if (isExcludedPath) return null;

  const alertProps = {
    enabled: !!experimentUserId && !singleplayer && !useLightweightNav,
    pathname,
    corporationId: state.myCorporationId,
  };
  const alertIdentity = JSON.stringify([experimentUserId, navCharacterId]);
  if (displayMode === "focused") {
    return (
      <PageAlerts key={alertIdentity} {...alertProps}>
        {null}
      </PageAlerts>
    );
  }

  const navBootLoading = state.isLoading && !useLightweightNav;

  // The modern navbar is the default. InterfaceProvider switches the complete
  // presentation, including this chrome, from Settings → Appearance.
  // Lightweight layouts always use the classic chrome regardless of preference.
  const useExperimentalNav = !useLightweightNav && interfaceMode === "modern";

  const navPlaceholder = (
    <nav
      data-site-navbar
      className="sticky top-0 z-50 border-b pt-[env(safe-area-inset-top,0px)] border-card-border bg-card/50 backdrop-blur-md"
    >
      {/* Same height as the navbar that replaces it (modern: 56 px, 60 px
          from lg; classic: 56 px), so the page holds its position while
          the session or the selected navbar loads. */}
      <div
        className={`mx-auto flex max-w-7xl items-center justify-between px-4 sm:px-6 ${
          useExperimentalNav ? "h-14 lg:h-[60px]" : "h-14"
        }`}
      >
        <div className="flex items-center gap-2">
          <Image
            src={SHELL_LOGO_URL}
            priority
            unoptimized
            alt=""
            width={40}
            height={40}
            className="object-contain"
          />
          <Wordmark
            typed={typedWordmark}
            className={`text-heading font-semibold tracking-tight ${typedWordmark ? "font-mono" : ""}`}
          />
        </div>
        <div className="hidden md:block h-4 w-32 animate-pulse rounded bg-card-border" />
        <div className="md:hidden h-9 w-9 animate-pulse rounded-lg bg-card-border" />
      </div>
    </nav>
  );

  return (
    <PageAlerts key={alertIdentity} {...alertProps}>
      {surveyProbeReady && <SurveyAvailabilityProbe onChange={setPlayerSurveyAvailable} />}
      <NavbarTopFlair bootLoading={navBootLoading} showLabel={!phoneApp && !clientShell} />
      {state.isLoading && !useLightweightNav ? (
        navPlaceholder
      ) : (
        <Suspense fallback={navPlaceholder}>
          {useExperimentalNav ? (
            <ExperimentalNavbar
              navigationVariant={navigationVariant}
              desktopLayout={desktopNavigationLayout(navData?.user?.desktopNavigationLayout)}
              mobileLayout={mobileNavigationLayout(navData?.user?.mobileNavigationLayout)}
              navCustomization={navData?.user?.navCustomization}
              clientShell={clientShell}
              phoneApp={phoneApp}
              nativeStatusDock={nativeStatusDock}
              typedWordmark={typedWordmark}
              user={
                state.user ?? (singleplayer ? { username: "Admin", singleplayer: true } : undefined)
              }
              showProfile={state.hasCharacter}
              currentParty={state.currentParty ?? undefined}
              unreadCount={state.unreadCount}
              characterProfile={activeCharacterProfile}
              onOpenFeedback={handleOpenFeedback}
              feedbackCapturing={state.capturingFeedback}
              initialPageCountry={initialPageCountry}
              homeState={state.homeState ?? undefined}
              activeElection={state.activeElection ?? undefined}
              cabinetOffice={state.cabinetOffice ?? undefined}
              justiceOffice={state.justiceOffice ?? undefined}
              centralBankOffice={state.centralBankOffice ?? undefined}
              governorOffice={state.governorOffice ?? undefined}
              isImperialMode={state.isImperialMode}
              wikiDisabled={state.wikiDisabled}
              myCorporationId={state.myCorporationId ?? undefined}
              myCorporationHasGroup={state.myCorporationHasGroup}
              myUnionId={state.myUnionId ?? undefined}
              adminCharacters={state.adminCharacters ?? undefined}
              canCreateSecondProfile={state.canCreateSecondProfile}
              imperialCharacter={state.imperialCharacter ?? undefined}
              settlementCrisisLive={state.settlementCrisisLive}
              unionsEnabled={state.unionsEnabled}
              activePresidentElectionId={state.activePresidentElectionId ?? undefined}
              activePresidentElectionSeatId={state.activePresidentElectionSeatId ?? undefined}
              playerSurveyAvailable={playerSurveyAvailable}
            />
          ) : (
            <Navbar
              clientShell={clientShell}
              typedWordmark={typedWordmark}
              user={
                useLightweightNav
                  ? undefined
                  : (state.user ??
                    (singleplayer ? { username: "Admin", singleplayer: true } : undefined))
              }
              showProfile={useLightweightNav ? false : state.hasCharacter}
              homeState={useLightweightNav ? undefined : (state.homeState ?? undefined)}
              currentParty={useLightweightNav ? undefined : (state.currentParty ?? undefined)}
              activeElection={useLightweightNav ? undefined : (state.activeElection ?? undefined)}
              cabinetOffice={useLightweightNav ? undefined : (state.cabinetOffice ?? undefined)}
              justiceOffice={useLightweightNav ? undefined : (state.justiceOffice ?? undefined)}
              centralBankOffice={
                useLightweightNav ? undefined : (state.centralBankOffice ?? undefined)
              }
              governorOffice={useLightweightNav ? undefined : (state.governorOffice ?? undefined)}
              activePresidentElectionId={
                useLightweightNav ? undefined : (state.activePresidentElectionId ?? undefined)
              }
              activePresidentElectionSeatId={
                useLightweightNav ? undefined : (state.activePresidentElectionSeatId ?? undefined)
              }
              unreadCount={useLightweightNav ? 0 : state.unreadCount}
              onOpenFeedback={handleOpenFeedback}
              feedbackCapturing={state.capturingFeedback}
              adminCharacters={useLightweightNav ? undefined : (state.adminCharacters ?? undefined)}
              canCreateSecondProfile={!useLightweightNav && state.canCreateSecondProfile}
              myCorporationId={useLightweightNav ? undefined : (state.myCorporationId ?? undefined)}
              myCorporationHasGroup={!useLightweightNav && state.myCorporationHasGroup}
              myUnionId={useLightweightNav ? undefined : (state.myUnionId ?? undefined)}
              imperialCharacter={
                useLightweightNav ? undefined : (state.imperialCharacter ?? undefined)
              }
              isImperialMode={useLightweightNav ? false : state.isImperialMode}
              wikiDisabled={useLightweightNav ? false : state.wikiDisabled}
              unionsEnabled={useLightweightNav ? false : state.unionsEnabled}
              settlementCrisisLive={useLightweightNav ? false : state.settlementCrisisLive}
              initialPageCountry={initialPageCountry}
              playerSurveyAvailable={playerSurveyAvailable}
            />
          )}
          {state.feedbackOpen && (
            <FeedbackModal
              isOpen
              onClose={handleCloseFeedback}
              initialScreenshotDataUrl={state.screenshotDataUrl}
              autoCaptureFailed={state.screenshotCaptureFailed}
            />
          )}
        </Suspense>
      )}
    </PageAlerts>
  );
}
