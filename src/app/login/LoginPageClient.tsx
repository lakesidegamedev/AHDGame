"use client";

import Link from "next/link";
import { COMMUNITY_DISCORD_URL } from "@/lib/communityLinks";
import Image from "next/image";
import { CDN_LOGO_URL } from "@/lib/images/staticCdnAssets";
import { useState, useEffect } from "react";
import { useRouter, useSearchParams } from "next/navigation";
import { useTranslations } from "next-intl";
import { useRegionMode, useSiteBrand } from "@/contexts/RegisteredCountriesContext";
import { isRpMode } from "@/lib/world/rp/rpModeManifest";
import { RpWorldBrandMark } from "@/components/RpWorldBrandMark";
import {
  OAUTH_DEVICE_KEY_COOKIE,
  OAUTH_FINGERPRINT_COOKIE,
  OAUTH_FINGERPRINT_MAX_AGE_SECONDS,
} from "@/lib/auth/oauthFingerprint";
import {
  getFingerprintForSubmission,
  scheduleFingerprintCapture,
} from "@/lib/utils/fingerprintCapture";
import { getOrCreateDeviceKey } from "@/lib/utils/deviceKey";
import { loginDestination } from "@/lib/auth/lakesideLoginReturn";
import {
  HOP_READY_PATH,
  READINESS_CLIENT_TIMEOUT_MS,
  chooseHopNavigation,
} from "@/lib/auth/centralLogin/hopRules";
import { Input } from "@/components/ui/Input";
import { Label } from "@/components/ui/Label";
import { Button } from "@/components/ui/Button";
import { apiErrorText } from "@/lib/errors/catalog";
import { readJsonObject } from "@/lib/api/readJsonObject";
import { LoginWorldShowcase } from "./LoginWorldShowcase";

/** Message keys under auth.login.errors, per OAuth failure reason. */
const DISCORD_ERROR_KEYS: Record<string, string> = {
  discord_not_configured: "discordNotConfigured",
  access_denied: "discordAccessDenied",
  missing_params: "discordFailed",
  invalid_state: "discordExpired",
  session_expired: "discordInterrupted",
  rate_limited: "rateLimited",
  not_configured: "discordNotConfigured",
  exchange_failed: "discordFailed",
  already_linked: "discordAlreadyLinked",
};

const GOOGLE_ERROR_KEYS: Record<string, string> = {
  not_configured: "googleNotConfigured",
  access_denied: "googleAccessDenied",
  missing_params: "googleFailed",
  invalid_state: "googleExpired",
  exchange_failed: "googleFailed",
  already_linked: "googleAlreadyLinked",
};

const APPLE_ERROR_KEYS: Record<string, string> = {
  not_configured: "appleNotConfigured",
  exchange_failed: "appleFailed",
};

const LAKESIDE_ERROR_KEYS: Record<string, string> = {
  unified_unavailable: "lakesideUnavailable",
  unified_state: "lakesideExpired",
  unified_exchange: "lakesideFailed",
  unified_identity: "lakesideFailed",
  unified_cohort: "lakesideNotMoved",
};

const BROKER_ERROR_MESSAGES: Record<string, string> = {
  broker_unavailable: "Sign-in is temporarily unavailable. Please try again shortly.",
  broker_state: "Your sign-in session expired. Please try again.",
  broker_exchange: "Could not verify your A House Divided account. Please try again.",
  broker_identity: "Your A House Divided account could not be loaded. Please try again.",
};

interface LoginPageClientProps {
  marginOfVictory: boolean;
  initialMaintenanceMode: boolean;
  brokerSsoEnabled?: boolean;
  brokerSsoOnly?: boolean;
  wireframeColor?: string;
  eraLabel?: string;
  eraTagline?: string;
  /** CDN URL for the era-specific left-panel background image (modern eras only). */
  loginImageUrl?: string;
  /** False while new accounts are refused (maintenance or the registration switch). */
  registrationOpen?: boolean;
}

export default function LoginPageClient({
  marginOfVictory,
  initialMaintenanceMode,
  registrationOpen = true,
  brokerSsoEnabled = false,
  brokerSsoOnly = false,
  wireframeColor,
  eraLabel,
  eraTagline,
  loginImageUrl,
}: LoginPageClientProps) {
  const t = useTranslations("auth.login");
  const router = useRouter();
  const siteBrand = useSiteBrand();
  const rpMode = isRpMode(useRegionMode());
  const searchParams = useSearchParams();
  const [isLoading, setIsLoading] = useState(false);
  const [error, setError] = useState("");
  const [showPassword, setShowPassword] = useState(false);
  const [deviceKey, setDeviceKey] = useState("");
  const [formData, setFormData] = useState({
    email: "",
    password: "",
  });

  const maintenanceMode = initialMaintenanceMode;

  /** Prefer live URL search — useSearchParams can lag; Ops SSO depends on returnTo surviving submit. */
  const readReturnTo = () => {
    const fromHook = searchParams.get("returnTo");
    if (fromHook) return fromHook;
    if (typeof window === "undefined") return null;
    try {
      return new URLSearchParams(window.location.search).get("returnTo");
    } catch {
      return null;
    }
  };

  useEffect(() => {
    const reason = searchParams.get("reason") || searchParams.get("error");
    const discordStatus = searchParams.get("discord");
    const googleStatus = searchParams.get("google");
    const appleStatus = searchParams.get("apple");
    if ((discordStatus === "error" && reason) || reason === "discord_not_configured") {
      setError(t(`errors.${DISCORD_ERROR_KEYS[reason] || "discordFailed"}`));
    } else if (googleStatus === "error" && reason) {
      setError(t(`errors.${GOOGLE_ERROR_KEYS[reason] || "googleFailed"}`));
    } else if (reason && LAKESIDE_ERROR_KEYS[reason]) {
      setError(t(`errors.${LAKESIDE_ERROR_KEYS[reason]}`));
    } else if (reason && BROKER_ERROR_MESSAGES[reason]) {
      setError(BROKER_ERROR_MESSAGES[reason]);
    } else if (appleStatus === "error" && reason) {
      setError(t(`errors.${APPLE_ERROR_KEYS[reason] || "appleFailed"}`));
    }
  }, [searchParams, t]);

  useEffect(() => {
    // Fingerprinting probes canvas/WebGL/audio and is only needed on submit or
    // an OAuth hop, so it waits for idle instead of competing with hydration.
    scheduleFingerprintCapture();
    setDeviceKey(getOrCreateDeviceKey());
  }, []);

  const oauthLoginUrl = (
    path: "/api/auth/discord/login" | "/api/auth/google/login" | "/api/auth/apple/login"
  ) => {
    const returnTo = readReturnTo();
    if (!returnTo) return path;
    const url = new URL(path, window.location.origin);
    url.searchParams.set("returnTo", returnTo);
    return `${url.pathname}${url.search}`;
  };

  /**
   * OAuth hops carry the fingerprint in a short-lived cookie. The capture may
   * still be running when the player clicks, so wait for the shared promise
   * rather than shipping an empty cookie.
   */
  const beginOAuth = async (
    path: "/api/auth/discord/login" | "/api/auth/google/login" | "/api/auth/apple/login"
  ) => {
    const captured = await getFingerprintForSubmission();
    const cookieSuffix = `; max-age=${OAUTH_FINGERPRINT_MAX_AGE_SECONDS}; path=/; samesite=lax${
      window.location.protocol === "https:" ? "; secure" : ""
    }`;
    if (captured.hash) {
      document.cookie = `${OAUTH_FINGERPRINT_COOKIE}=${encodeURIComponent(captured.hash)}${cookieSuffix}`;
    }
    if (deviceKey) {
      document.cookie = `${OAUTH_DEVICE_KEY_COOKIE}=${encodeURIComponent(deviceKey)}${cookieSuffix}`;
    }
    window.location.href = oauthLoginUrl(path);
  };

  const beginDiscordOAuth = () => void beginOAuth("/api/auth/discord/login");
  const beginAppleOAuth = () => void beginOAuth("/api/auth/apple/login");
  const beginGoogleOAuth = () => void beginOAuth("/api/auth/google/login");

  const beginLakesideLogin = () => {
    // Full navigation is required because the route immediately leaves the application for OIDC.
    // eslint-disable-next-line @next/next/no-location-assign-relative-destination
    window.location.href = "/api/auth/oidc/login";
  };

  const beginBrokerLogin = () => {
    const returnTo = readReturnTo() || searchParams.get("returnUrl");
    const target = new URL("/api/auth/broker/login", window.location.origin);
    if (returnTo) target.searchParams.set("returnTo", returnTo);
    window.location.assign(`${target.pathname}${target.search}`);
  };

  const handleSubmit = async (e: React.FormEvent) => {
    e.preventDefault();
    setIsLoading(true);
    setError("");

    try {
      const captured = await getFingerprintForSubmission();
      let res: Response;
      try {
        res = await fetch("/api/auth/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({
            ...formData,
            fingerprint: captured.hash,
            fingerprintComponents: captured.hash ? captured.components : undefined,
            deviceKey: deviceKey || undefined,
            returnTo: readReturnTo() || undefined,
          }),
        });
      } catch {
        throw new Error(t("errors.unavailable"));
      }

      const reply = await readJsonObject(res);
      if (!reply.data) throw new Error(t("errors.unavailable"));
      const data = reply.data;

      if (!reply.ok) {
        if (data.error === "banned") {
          const reason = encodeURIComponent(data.reason || t("errors.bannedFallbackReason"));
          router.push(`/banned?reason=${reason}`);
          return;
        }
        throw new Error(apiErrorText(data, t("errors.loginFailed")));
      }

      if (typeof data.unifiedRedirect === "string") {
        window.location.assign(data.unifiedRedirect);
        return;
      }

      if (!data.user) {
        throw new Error(t("errors.unavailable"));
      }

      if (typeof data.lakesideHop === "string") {
        const destination = loginDestination(readReturnTo(), data.user);
        let readiness: { ready?: unknown } | null = null;
        try {
          const ready = await fetch(HOP_READY_PATH, {
            cache: "no-store",
            signal: AbortSignal.timeout(READINESS_CLIENT_TIMEOUT_MS),
          });
          readiness = ready.ok ? ((await ready.json()) as { ready?: unknown }) : null;
        } catch {
          readiness = null;
        }
        window.location.assign(chooseHopNavigation(data.lakesideHop, readiness, destination));
        return;
      }

      // Use a full navigation so the AuthDataProvider remounts and picks up the
      // freshly set session cookie. router.push would keep the provider's prior
      // (logged-out) state, causing navbar/footer to render as signed-out until
      // the user manually refreshes.
      const nextPath = loginDestination(readReturnTo(), data.user);
      window.location.assign(nextPath);
      return;
    } catch (err) {
      setError(err instanceof Error ? err.message : t("errors.generic"));
    } finally {
      setIsLoading(false);
    }
  };

  const brand = (
    <Link href="/" className="flex items-center gap-3">
      <Image
        src={CDN_LOGO_URL}
        unoptimized
        alt={t("logoAlt")}
        width={36}
        height={36}
        className="object-contain"
      />
      <span className="text-body-lg font-semibold tracking-tight text-white">
        {rpMode ? <RpWorldBrandMark compact /> : siteBrand}
      </span>
    </Link>
  );

  const eraImage = loginImageUrl ? (
    <Image
      src={loginImageUrl}
      unoptimized
      alt=""
      aria-hidden="true"
      fill
      className={
        wireframeColor
          ? "object-cover object-[40%_50%] opacity-25 grayscale"
          : "object-cover object-[40%_50%]"
      }
      priority
      sizes="(min-width: 1024px) 56vw, 100vw"
      onError={(e) => {
        e.currentTarget.style.display = "none";
      }}
    />
  ) : null;

  const secondaryButton =
    "flex min-h-12 items-center justify-center gap-2.5 rounded-lg border border-card-border bg-card px-4 py-3 text-body font-medium text-foreground transition-colors hover:border-muted/50 hover:bg-card-elevated";

  return (
    <div className="flex min-h-screen min-w-0 overflow-x-hidden bg-background">
      <div
        className={`relative flex w-full min-w-0 flex-col bg-background ${marginOfVictory ? "pt-6 lg:pt-0" : "border-card-border lg:w-[46%] lg:border-l xl:w-[42%]"}`}
      >
        {!marginOfVictory && (
          <div
            aria-hidden="true"
            className="pointer-events-none absolute inset-x-0 top-0 h-56 bg-[radial-gradient(ellipse_at_top,color-mix(in_srgb,var(--primary)_14%,transparent)_0%,transparent_72%)]"
          />
        )}
        {/* New-player link, desktop only (mobile repeats it under the form). */}
        {!marginOfVictory && !maintenanceMode && registrationOpen && (
          <div className="relative z-10 hidden items-center justify-end gap-3 px-9 pt-6 text-body-sm text-muted lg:flex">
            {t("newToGameShort")}
            <Link
              href="/register"
              className="rounded-lg border border-card-border bg-card px-3 py-1.5 font-medium text-foreground transition-colors hover:bg-card-elevated"
            >
              {t("createAccount")}
            </Link>
          </div>
        )}

        <div className="relative z-10 flex flex-1 items-start justify-center lg:items-center lg:px-9 lg:py-8">
          <div className="w-full lg:max-w-[392px]">
            {marginOfVictory ? (
              <div className="mb-6 flex items-center gap-3 px-5 text-body-sm font-semibold text-muted lg:px-0">
                <Image src="/lakeside-mark.svg" alt="" width={28} height={28} />
                Lakeside Games
              </div>
            ) : wireframeColor ? (
              <div className="relative mb-6 h-52 overflow-hidden lg:hidden">
                {eraImage}
                <div
                  aria-hidden="true"
                  className="absolute inset-0 bg-[linear-gradient(180deg,rgb(20_20_28/0.35)_0%,rgb(20_20_28/0)_35%,rgb(20_20_28/0.6)_70%,var(--background)_100%)]"
                />
                <div className="absolute left-5 top-4 z-10">{brand}</div>
                {eraLabel && (
                  <span className="absolute bottom-4 left-5 z-10 rounded-full bg-primary/90 px-2.5 py-1 text-body-sm font-semibold text-primary-foreground">
                    {eraLabel}
                  </span>
                )}
              </div>
            ) : (
              <LoginWorldShowcase variant="banner" brand={brand} eraLabel={eraLabel} />
            )}

            <div className="px-5 pb-8 lg:px-0 lg:pb-0">
              {maintenanceMode && (
                <div className="mb-6 flex items-start gap-3 rounded-lg border border-warning/30 bg-warning/10 px-4 py-3">
                  <svg
                    className="mt-0.5 h-4 w-4 shrink-0 text-warning"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                    strokeWidth={1.5}
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      d="M12 9v3.75m-9.303 3.376c-.866 1.5.217 3.374 1.948 3.374h14.71c1.73 0 2.813-1.874 1.948-3.374L13.949 3.378c-.866-1.5-3.032-1.5-3.898 0L2.697 16.126zM12 15.75h.007v.008H12v-.008z"
                    />
                  </svg>
                  <div>
                    <p className="text-body font-semibold text-warning">{t("maintenanceTitle")}</p>
                    <p className="text-body-sm text-muted">{t("maintenanceBody")}</p>
                  </div>
                </div>
              )}

              <h1 className="text-display font-semibold leading-tight tracking-tight text-foreground lg:text-display">
                {t(marginOfVictory ? "movTitle" : "heading")}
              </h1>
              <p className="mt-2 text-body text-muted">
                {t(marginOfVictory ? "movDescription" : "subheading")}
              </p>

              {error && (
                <div
                  role="alert"
                  className="mt-6 flex items-center gap-3 rounded-lg border border-error/30 bg-error/10 px-4 py-3 text-body text-error"
                >
                  <svg
                    className="h-4 w-4 shrink-0"
                    fill="none"
                    viewBox="0 0 24 24"
                    stroke="currentColor"
                  >
                    <path
                      strokeLinecap="round"
                      strokeLinejoin="round"
                      strokeWidth={2}
                      d="M12 9v2m0 4h.01m-6.938 4h13.856c1.54 0 2.502-1.667 1.732-2.5L13.732 4c-.77-.833-1.964-.833-2.732 0L4.082 16.5c-.77.833.192 2.5 1.732 2.5z"
                    />
                  </svg>
                  {error}
                </div>
              )}

              {brokerSsoOnly ? (
                <div className="mt-7 space-y-4">
                  <p className="text-body-sm leading-relaxed text-muted">
                    Use your existing A House Divided account to enter this Realpolitik Mode test
                    world. Signing out here will not affect your main game session.
                  </p>
                  <Button type="button" size="lg" onClick={beginBrokerLogin} className="w-full">
                    Sign in with A House Divided
                  </Button>
                  <p className="text-center text-body-sm text-muted">
                    Have an access or invite code?{" "}
                    <Link href="/access" className="font-medium text-primary hover:underline">
                      Redeem it after signing in
                    </Link>
                    .
                  </p>
                </div>
              ) : (
                <>
                  {/* One-click sign-in first: most players use it. Google and
                  Lakeside are hidden inside the store apps, so the rows grow
                  to fill whatever remains. */}
                  <div className="mt-7 flex flex-wrap gap-2.5">
                    {brokerSsoEnabled && (
                      <Button
                        type="button"
                        size="lg"
                        onClick={beginBrokerLogin}
                        className="basis-full"
                      >
                        Sign in with A House Divided
                      </Button>
                    )}
                    {!marginOfVictory && (
                      <button
                        type="button"
                        onClick={beginLakesideLogin}
                        className={`store-app-hidden ${secondaryButton} basis-full`}
                      >
                        <Image
                          src="/lakeside-mark.svg"
                          alt=""
                          aria-hidden="true"
                          width={20}
                          height={20}
                          className="h-5 w-5 rounded object-contain"
                        />
                        {t("continueWithLakeside")}
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={beginAppleOAuth}
                      className={`${secondaryButton} basis-full`}
                    >
                      <svg
                        className="h-[18px] w-[18px]"
                        viewBox="0 0 24 24"
                        fill="currentColor"
                        aria-hidden="true"
                      >
                        <path d="M16.365 1.43c0 1.14-.493 2.27-1.177 3.08-.744.9-1.99 1.57-2.987 1.57-.12 0-.23-.02-.3-.03-.01-.06-.04-.22-.04-.39 0-1.15.572-2.27 1.206-2.98.804-.94 2.142-1.64 3.248-1.68.03.13.05.28.05.43zm4.565 15.71c-.03.07-.463 1.58-1.518 3.12-.945 1.34-1.94 2.71-3.43 2.71-1.517 0-1.9-.88-3.63-.88-1.698 0-2.302.91-3.67.91-1.377 0-2.332-1.26-3.428-2.8-1.287-1.82-2.323-4.63-2.323-7.28 0-4.28 2.797-6.55 5.552-6.55 1.448 0 2.675.95 3.6.95.865 0 2.222-1.01 3.902-1.01.613 0 2.886.06 4.374 2.19-.13.09-2.383 1.37-2.383 4.19 0 3.26 2.854 4.42 2.955 4.45z" />
                      </svg>
                      {t("continueWithApple")}
                    </button>

                    <button
                      type="button"
                      onClick={beginGoogleOAuth}
                      aria-label={t("continueWithGoogle")}
                      className={`store-app-hidden ${secondaryButton} min-w-[40%] flex-1`}
                    >
                      <svg className="h-[18px] w-[18px]" viewBox="0 0 24 24" aria-hidden="true">
                        <path
                          fill="#4285F4"
                          d="M22.56 12.25c0-.78-.07-1.53-.2-2.25H12v4.26h5.92a5.06 5.06 0 0 1-2.2 3.32v2.77h3.57c2.08-1.92 3.28-4.74 3.28-8.1z"
                        />
                        <path
                          fill="#34A853"
                          d="M12 23c2.97 0 5.46-.98 7.28-2.66l-3.57-2.77c-.98.66-2.23 1.06-3.71 1.06-2.86 0-5.29-1.93-6.16-4.53H2.18v2.84C3.99 20.53 7.7 23 12 23z"
                        />
                        <path
                          fill="#FBBC05"
                          d="M5.84 14.09c-.22-.66-.35-1.36-.35-2.09s.13-1.43.35-2.09V7.07H2.18C1.43 8.55 1 10.22 1 12s.43 3.45 1.18 4.93l2.85-2.22.81-.62z"
                        />
                        <path
                          fill="#EA4335"
                          d="M12 5.38c1.62 0 3.06.56 4.21 1.64l3.15-3.15C17.45 2.09 14.97 1 12 1 7.7 1 3.99 3.47 2.18 7.07l3.66 2.84c.87-2.6 3.3-4.53 6.16-4.53z"
                        />
                      </svg>
                      Google
                    </button>

                    <button
                      type="button"
                      onClick={beginDiscordOAuth}
                      aria-label={t("continueWithDiscord")}
                      className={`${secondaryButton} min-w-[40%] flex-1`}
                    >
                      <svg
                        className="h-[18px] w-[18px]"
                        viewBox="0 0 24 24"
                        fill="#5865F2"
                        aria-hidden="true"
                      >
                        <path d="M20.317 4.37a19.791 19.791 0 0 0-4.885-1.515.074.074 0 0 0-.079.037c-.21.375-.444.864-.608 1.25a18.27 18.27 0 0 0-5.487 0 12.64 12.64 0 0 0-.617-1.25.077.077 0 0 0-.079-.037A19.736 19.736 0 0 0 3.677 4.37a.07.07 0 0 0-.032.027C.533 9.046-.32 13.58.099 18.057a.082.082 0 0 0 .031.057 19.9 19.9 0 0 0 5.993 3.03.078.078 0 0 0 .084-.028 14.09 14.09 0 0 0 1.226-1.994.076.076 0 0 0-.041-.106 13.107 13.107 0 0 1-1.872-.892.077.077 0 0 1-.008-.128 10.2 10.2 0 0 0 .372-.292.074.074 0 0 1 .077-.01c3.928 1.793 8.18 1.793 12.062 0a.074.074 0 0 1 .078.01c.12.098.246.198.373.292a.077.077 0 0 1-.006.127 12.299 12.299 0 0 1-1.873.892.077.077 0 0 0-.041.107c.36.698.772 1.362 1.225 1.993a.076.076 0 0 0 .084.028 19.839 19.839 0 0 0 6.002-3.03.077.077 0 0 0 .032-.054c.5-5.177-.838-9.674-3.549-13.66a.061.061 0 0 0-.031-.03zM8.02 15.33c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.956-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.956 2.418-2.157 2.418zm7.975 0c-1.183 0-2.157-1.085-2.157-2.419 0-1.333.955-2.419 2.157-2.419 1.21 0 2.176 1.096 2.157 2.42 0 1.333-.946 2.418-2.157 2.418z" />
                      </svg>
                      Discord
                    </button>
                  </div>

                  <div className="my-6 flex items-center gap-3.5 text-body-sm text-muted">
                    <span aria-hidden="true" className="h-px flex-1 bg-card-border" />
                    {t("orSignInWithEmail")}
                    <span aria-hidden="true" className="h-px flex-1 bg-card-border" />
                  </div>

                  <form onSubmit={handleSubmit} className="space-y-4">
                    <div>
                      <Label htmlFor="email">{t("emailLabel")}</Label>
                      <Input
                        id="email"
                        type="text"
                        autoComplete="username"
                        required
                        value={formData.email}
                        onChange={(e) => setFormData({ ...formData, email: e.target.value })}
                        placeholder={t("emailPlaceholder")}
                        className="bg-card-muted"
                      />
                    </div>

                    <div>
                      <div className="flex items-center justify-between">
                        <Label htmlFor="password">{t("passwordLabel")}</Label>
                        <Link
                          href="/forgot-password"
                          className="text-body-sm text-muted transition-colors hover:text-foreground"
                        >
                          {t("forgotPassword")}
                        </Link>
                      </div>
                      <div className="relative">
                        <Input
                          id="password"
                          type={showPassword ? "text" : "password"}
                          autoComplete="current-password"
                          required
                          value={formData.password}
                          onChange={(e) => setFormData({ ...formData, password: e.target.value })}
                          placeholder={t("passwordPlaceholder")}
                          className="bg-card-muted pr-12"
                        />
                        <button
                          type="button"
                          onClick={() => setShowPassword((v) => !v)}
                          aria-label={showPassword ? t("hidePassword") : t("showPassword")}
                          aria-pressed={showPassword}
                          className="absolute inset-y-0 right-0 flex w-12 items-center justify-center text-muted transition-colors hover:text-foreground"
                        >
                          <svg
                            className="h-[18px] w-[18px]"
                            viewBox="0 0 24 24"
                            fill="none"
                            stroke="currentColor"
                            strokeWidth={1.8}
                            strokeLinecap="round"
                            strokeLinejoin="round"
                            aria-hidden="true"
                          >
                            <path d="M2 12s3.6-7 10-7 10 7 10 7-3.6 7-10 7S2 12 2 12z" />
                            <circle cx="12" cy="12" r="3" />
                            {showPassword && <path d="M3 3l18 18" />}
                          </svg>
                        </button>
                      </div>
                    </div>

                    <Button type="submit" isLoading={isLoading} size="lg" className="!mt-6 w-full">
                      {t("signIn")}
                    </Button>
                  </form>

                  <p className="mt-4 text-center text-body-sm leading-relaxed text-muted">
                    {t.rich("socialTerms", {
                      terms: (chunks) => (
                        <Link
                          href="/terms"
                          target="_blank"
                          className="text-foreground/85 hover:underline"
                        >
                          {chunks}
                        </Link>
                      ),
                      privacy: (chunks) => (
                        <Link
                          href="/privacy"
                          target="_blank"
                          className="text-foreground/85 hover:underline"
                        >
                          {chunks}
                        </Link>
                      ),
                    })}
                  </p>

                  {maintenanceMode ? (
                    <p className="mt-6 text-center text-body-sm text-muted">
                      {t.rich("maintenanceRegistrationClosed", {
                        link: (chunks) => (
                          <Link
                            href="/maintenance"
                            className="font-medium text-warning transition-colors hover:text-warning/80 link-underline"
                          >
                            {chunks}
                          </Link>
                        ),
                      })}
                    </p>
                  ) : !registrationOpen ? (
                    <p className="mt-6 text-center text-body-sm text-muted">
                      {t.rich("registrationClosed", {
                        link: (chunks) => (
                          <a
                            href={COMMUNITY_DISCORD_URL}
                            target="_blank"
                            rel="noopener noreferrer"
                            className="font-medium text-primary transition-colors hover:text-primary-dark link-underline"
                          >
                            {chunks}
                          </a>
                        ),
                      })}
                    </p>
                  ) : (
                    <p
                      className={`mt-5 text-center text-body text-muted ${marginOfVictory ? "" : "lg:hidden"}`}
                    >
                      {t.rich("newToGame", {
                        link: (chunks) => (
                          <Link
                            href="/register"
                            className="font-medium text-primary transition-colors hover:text-primary-dark"
                          >
                            {chunks}
                          </Link>
                        ),
                      })}
                    </p>
                  )}
                </>
              )}
            </div>
          </div>
        </div>

        <footer className="relative z-10 flex flex-col gap-2 border-t border-card-border px-5 py-4 text-center text-body-sm leading-relaxed text-muted/80 lg:flex-row lg:items-center lg:justify-between lg:gap-6 lg:px-9 lg:text-left">
          <p className="max-w-md">{t("cookieNotice")}</p>
          <nav className="flex shrink-0 justify-center gap-4">
            <a
              href={COMMUNITY_DISCORD_URL}
              target="_blank"
              rel="noopener noreferrer"
              className="transition-colors hover:text-foreground"
            >
              Discord
            </a>
            <Link href="/wiki" className="transition-colors hover:text-foreground">
              {t("wiki")}
            </Link>
          </nav>
        </footer>
      </div>
      {/* The era panel sits on the left on wide screens (order-first) but
          follows the form in the document, so the page H1 comes first and the
          era headline reads as a second-level heading. */}
      {!marginOfVictory &&
        (wireframeColor ? (
          <aside className="relative order-first hidden flex-col justify-between overflow-hidden bg-card-muted p-10 lg:flex lg:w-[54%] xl:w-[58%] xl:px-14 xl:py-12">
            {eraImage}
            <div
              aria-hidden="true"
              className="absolute inset-0 bg-[linear-gradient(180deg,rgb(12_12_18/0.55)_0%,rgb(12_12_18/0)_22%,rgb(12_12_18/0)_45%,rgb(12_12_18/0.85)_80%,rgb(12_12_18/0.96)_100%)]"
            />
            <div className="relative z-10">{brand}</div>
            <div className="relative z-10 max-w-xl">
              {eraLabel && (
                <span className="inline-flex rounded-full bg-primary/90 px-2.5 py-1 font-mono text-body-sm font-semibold uppercase tracking-widest text-white">
                  {eraLabel}
                </span>
              )}
              {eraTagline && (
                <h2 className="mt-4 font-mono text-heading font-semibold leading-tight tracking-tight text-white xl:text-display">
                  {eraTagline}
                </h2>
              )}
              <p className="mt-3 max-w-md text-body-lg leading-relaxed text-white/80">
                {t("eraDescription")}
              </p>
            </div>
          </aside>
        ) : (
          <LoginWorldShowcase
            variant="hero"
            brand={brand}
            eraLabel={eraLabel}
            eraTagline={eraTagline}
            description={t("eraDescription")}
          />
        ))}
    </div>
  );
}
