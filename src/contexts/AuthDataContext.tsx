"use client";

import {
  createContext,
  useContext,
  useState,
  useEffect,
  useCallback,
  useMemo,
  useRef,
} from "react";
import {
  playerContextFromAuthUser,
  setClientPlayerContext,
} from "@/lib/observability/clientPlayerContext";
import { noteRenderedCharacter, noteServerCharacter } from "@/lib/activeCharacterGuard";
import type { ReactNode } from "react";
import type { CountryId } from "@/lib/constants/countriesCore";
import type { Character } from "@/lib/db/types/character";
import type { SingleplayerMode } from "@/lib/db/types/gameState";
import type { ImperialCharacter } from "@/lib/db/types/imperialCharacter";
import type { User } from "@/lib/db/types/user";
import type { DesktopNavigationLayout } from "@/lib/navigation/desktopNavigationLayout";
import type { MobileNavigationLayout } from "@/lib/navigation/mobileNavigationLayout";
import type { NavCustomization } from "@/lib/navigation/navCustomization";
import type { WidgetLayout } from "@/lib/sidebarWidgets/widgetCatalog";
import type { WatchItem } from "@/lib/sidebarWidgets/watchlist";
import type { StaffRole } from "@/lib/staff/rules";

type NavCharacter = Pick<Character, "name" | "party" | "countryId"> &
  Partial<Pick<Character, "homeState" | "autoConvertEnabled">> & {
    id: string;
    homeStateName?: string | null;
    avatarUrl: string | null;
    profileHeaderImageUrl: string | null;
    borderKey: string | null;
    tintColor: string | null;
    displayCurrencyPreference: Character["displayCurrencyPreference"];
    needsStatAllocation: boolean;
    needsWealthTierRepick: boolean;
  };

type NavImperialCharacter = Pick<
  NavCharacter,
  "id" | "name" | "avatarUrl" | "profileHeaderImageUrl" | "borderKey" | "tintColor"
> &
  Pick<ImperialCharacter, "countryId" | "displayCurrencyPreference" | "coatOfArmsUrl">;

type AccountUserFields = Partial<
  Pick<
    User,
    | "email"
    | "theme"
    | "referralCount"
    | "discordId"
    | "discordUsername"
    | "discordAvatar"
    | "googleId"
    | "googleEmail"
    | "googleName"
    | "googleAvatar"
    | "appleId"
    | "appleEmail"
  >
> & {
  formerUsername?: string | null;
  hasPassword?: boolean;
  isImperial?: boolean;
  patreonExpiresAt?: string | null;
};

export interface AuthMeUser extends AccountUserFields {
  id: string;
  username: string;
  isAdmin: boolean;
  isModerator: boolean;
  isJuniorDev: boolean;
  staffRole: StaffRole | null;
  signupDate?: string;
  singleplayer: boolean;
  singleplayerMode: SingleplayerMode | null;
  hasCharacter?: boolean;
  activeCharacterCount?: number;
  forexEnabled: boolean;
  canSeeCampaignManager: boolean;
  patreonAdPreference: NonNullable<User["patreonAdPreference"]>;
  statusBarLayout: NonNullable<User["statusBarLayout"]> | null;
  corpOverviewMode: NonNullable<User["corpOverviewMode"]> | null;
  enableExperimentalUI: boolean;
  experimentalFeatures: boolean;
  desktopNavigationLayout: DesktopNavigationLayout;
  mobileNavigationLayout: MobileNavigationLayout;
  widgetLayout: WidgetLayout | null;
  widgetTrayOpen: boolean;
  widgetWatchlist: WatchItem[];
  askDrawerSide: "left" | "right";
  askDrawerHidden: boolean;
  navCustomization: NavCustomization;
  patreonTier: NonNullable<User["patreonTier"]> | null;
  isPatronActive: boolean;
  sandboxTesterAccess: boolean;
  character: NavCharacter | null;
  imperialCharacter: NavImperialCharacter | null;
}

export type AuthFetchError = "none" | "rate_limited" | "unavailable" | "network";

export interface ClientNavBootstrap {
  user: AuthMeUser | null;
  hasCharacter: boolean;
  characterCountryId: CountryId | null;
  characterName: string | null;
  unreadCount: number;
  unreadMailCount: number;
  myCorporationId: number | null;
  /** True only for a parent or member of a current formalized Group. */
  myCorporationHasGroup?: boolean;
  myCorporationType: string | null;
  myCorporationCountryId: string | null;
  /** Union the viewer leads, or else the one they organize in. Null if neither. */
  myUnionId: string | null;
  homeState: { id: string; name: string; countryId: string } | null;
  currentParty: { id: string; name: string; countryId: string } | null;
  activeElection: { id: string; seatId?: string; label: string } | null;
  cabinetOffice: { positionId: string; positionName: string; countryCode: string } | null;
  justiceOffice?: { countryCode: string; seatNumber: number } | null;
  centralBankOffice?: {
    countryCode: string;
    role: "chair" | "governor";
    href: string;
  } | null;
  governorOffice: { stateId: string; stateName: string; countryCode: string } | null;
  activePresidentElectionId: string | null;
  activePresidentElectionSeatId: string | null;
  missingDemographics: boolean;
  adminCharacters: unknown[] | null;
  canCreateSecondProfile?: boolean;
  imperialCharacter: Record<string, unknown> | null;
  isImperialMode: boolean;
  wikiDisabled: boolean;
  /** When true a settlement crisis is actually running — drives the
   *  conditional "The German Question" link nested under Crises. Not merely
   *  the subsystem flag: the question can be opened and closed at will. */
  settlementCrisisLive: boolean;
  /** When true, the labour system is at its "full" tier (player-run unions are
   *  live) — drives the conditional "Unions" link in the World dropdown. */
  unionsEnabled?: boolean;
  funds?: number | null;
  actions?: number | null;
  /**
   * Phase 6 — count of charters where any of the caller's characters
   * is a founder AND status is actionable (`pending-signatures` /
   * `founder-replacement`). Drives the conditional "My Party Charters"
   * entry in the Nation dropdown.
   */
  pendingCharterCount: number;
  /**
   * Newest unviewed Season Recap ("Wrapped") id for this user (any retirement
   * reason) — drives the post-reset/retirement recap gate. null when none
   * pending or the feature is off.
   */
  pendingSeasonRecapId?: string | null;
  /** Crises where the viewer has an action available now. Drives the Crises nav badge. */
  crisisActionCount?: number;
  /** True only when the viewer holds a blocking bank seat and has an open cabinet offer. */
  hasPendingNominationChoice?: boolean;
  /** True when the tutorial welcome flow or fresh-character coach needs to mount. */
  tutorialEligible?: boolean;
}

type AuthMeResult =
  | { kind: "ok"; payload: ClientNavBootstrap }
  | { kind: "transient"; reason: "rate_limit" | "server" | "network" };

interface AuthDataContextValue {
  /** The `user` object from /api/auth/me, or null when unauthenticated / loading. */
  user: AuthMeUser | null;
  /** True until the initial fetch resolves. */
  loading: boolean;
  /**
   * Set when /api/auth/me fails with 429, 5xx, or a network error.
   * Unlike a real sign-out (401), the previous `user` value is preserved when present
   * so UI does not flash to logged-out on transient failures.
   */
  authFetchError: AuthFetchError;
  /** Re-fetch auth state. Pass true after a manual "Retry" to show a brief loading state. */
  refetch: (isManualRetry?: boolean) => void;
  /** Shared /api/client-nav payload for global chrome consumers. */
  navData: ClientNavBootstrap | null;
  /**
   * Whether the browser is carrying a session, known before `/api/client-nav`
   * resolves. Chrome that fetches per-user data uses this so its first request
   * starts with the page instead of one bootstrap round trip behind it.
   */
  hasSession: boolean;
}

const TRANSIENT_RETRY_LIMIT = 3;
const TRANSIENT_RETRY_MS = 4_000;

const AuthDataContext = createContext<AuthDataContextValue | null>(null);

// Module-level dedup: when multiple components mount simultaneously and trigger
// a refetch, only one network request actually fires.
let inflightPromise: Promise<AuthMeResult> | null = null;

function fetchAuthMeOnce(): Promise<AuthMeResult> {
  if (inflightPromise) return inflightPromise;

  inflightPromise = fetch("/api/client-nav", {
    credentials: "same-origin",
    cache: "no-store",
  })
    .then(async (res): Promise<AuthMeResult> => {
      if (res.status === 429) {
        return { kind: "transient", reason: "rate_limit" };
      }
      if (res.status >= 500) {
        return { kind: "transient", reason: "server" };
      }
      if (!res.ok) {
        // Other client errors (403, 404 on misconfigured routes, etc.) — not a session drop.
        return { kind: "transient", reason: "server" };
      }
      const data = (await res.json()) as ClientNavBootstrap;
      return { kind: "ok", payload: data };
    })
    .catch((): AuthMeResult => ({ kind: "transient", reason: "network" }))
    .finally(() => {
      inflightPromise = null;
    });

  return inflightPromise;
}

function transientToErrorFlag(reason: "rate_limit" | "server" | "network"): AuthFetchError {
  if (reason === "rate_limit") return "rate_limited";
  if (reason === "network") return "network";
  return "unavailable";
}

export function AuthDataProvider({
  children,
  hasSessionHint = false,
}: {
  children: ReactNode;
  /**
   * Server hint: the request carried an auth cookie. Only a hint, since the
   * token may be expired, so consumers treat a 401 as a sign-out.
   */
  hasSessionHint?: boolean;
}) {
  const [user, setUser] = useState<AuthMeUser | null>(null);
  const [navData, setNavData] = useState<ClientNavBootstrap | null>(null);
  const [loading, setLoading] = useState(true);
  const [authFetchError, setAuthFetchError] = useState<AuthFetchError>("none");
  const mountedRef = useRef(true);
  const retriesRef = useRef(0);
  const retryTimerRef = useRef<number | undefined>(undefined);

  const load = useCallback((isManualRetry = false) => {
    if (isManualRetry) {
      retriesRef.current = 0;
      setAuthFetchError("none");
      setLoading(true);
    }

    function attempt() {
      fetchAuthMeOnce().then(settle);
    }
    function settle(result: AuthMeResult) {
      if (!mountedRef.current) return;

      if (result.kind === "transient") {
        setAuthFetchError(transientToErrorFlag(result.reason));
        // Keep whatever was last known and try again shortly; a blip must not
        // leave the chrome without a session.
        if (retriesRef.current < TRANSIENT_RETRY_LIMIT) {
          retriesRef.current += 1;
          retryTimerRef.current = window.setTimeout(attempt, TRANSIENT_RETRY_MS);
        }
      } else {
        retriesRef.current = 0;
        const navCharacter = result.payload.user?.character;
        noteRenderedCharacter(navCharacter?.id);
        noteServerCharacter(navCharacter?.id, navCharacter?.name);
        setNavData(result.payload);
        setUser(result.payload.user ?? null);
        setAuthFetchError("none");
      }
      setLoading(false);
    }
    attempt();
  }, []);

  useEffect(() => {
    mountedRef.current = true;
    const t = window.setTimeout(() => {
      load(false);
    }, 0);
    return () => {
      mountedRef.current = false;
      window.clearTimeout(t);
      window.clearTimeout(retryTimerRef.current);
    };
  }, [load]);

  const refetch = useCallback((isManualRetry?: boolean) => load(!!isManualRetry), [load]);

  // Error reports carry the signed-in player's opaque ids (no names or emails).
  useEffect(() => {
    setClientPlayerContext(playerContextFromAuthUser(user));
  }, [user]);

  // Memoized so consumers only re-render when auth state actually changes,
  // not whenever the provider re-renders.
  const hasSession = user != null || hasSessionHint;
  const value = useMemo(
    () => ({ user, loading, authFetchError, refetch, navData, hasSession }),
    [user, loading, authFetchError, refetch, navData, hasSession]
  );

  return <AuthDataContext.Provider value={value}>{children}</AuthDataContext.Provider>;
}

/**
 * Access the shared auth + client-nav bootstrap response.
 *
 * Replaces individual auth/bootstrap fetches so global chrome shares a single
 * request instead of independently calling /api/auth/me and /api/client-nav.
 */
export function useAuthMe(): AuthDataContextValue {
  const ctx = useContext(AuthDataContext);
  if (!ctx) throw new Error("useAuthMe must be used within AuthDataProvider");
  return ctx;
}

/** Non-throwing `useAuthMe`, for components that also render outside the provider. */
export function useOptionalAuthMe(): AuthDataContextValue | null {
  return useContext(AuthDataContext);
}

/**
 * Non-throwing accessor for the nav-bootstrap refetch.
 *
 * `/api/client-nav` is fetched once when the provider mounts and never again,
 * so in a client-routed session every world-state flag it carries is frozen
 * for the whole visit. Callers that observe world state changing — the status
 * bar watching the turn counter — use this to bring it back in step. A no-op
 * outside a provider, so a component using it stays renderable in isolation.
 */
export function useRefetchNav(): () => void {
  const ctx = useContext(AuthDataContext);
  return useMemo(() => ctx?.refetch ?? (() => {}), [ctx?.refetch]);
}

/**
 * Whether a signed-in user is known, for chrome that fetches per-user data on
 * mount. False while auth is loading or signed out, so a logged-out visitor's
 * page makes no requests that can only 401. True outside a provider, so a
 * component rendered in isolation keeps fetching as it did.
 */
export function useSignedIn(): boolean {
  const ctx = useContext(AuthDataContext);
  return ctx ? Boolean(ctx.user) : true;
}

/**
 * Whether to attempt a per-user request at all, answered without waiting for
 * `/api/client-nav`.
 *
 * `useSignedIn` can only answer after the auth bootstrap resolves, which put
 * every per-user request one round trip behind it: the status bar's first
 * `/api/client-status` waited on the bootstrap, then took its own 200 to 350 ms
 * round trip. The server knows from the request's cookie whether a session is
 * even possible, so it hands that down and the request starts with the page.
 * A stale cookie costs one request that can only 401.
 */
export function useHasSession(): boolean {
  const ctx = useContext(AuthDataContext);
  return ctx ? ctx.hasSession : true;
}
