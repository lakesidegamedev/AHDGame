import { COOKIE_CONSENT_KEY } from "@/lib/analytics/storageKeys";

export const GA_MEASUREMENT_ID = "G-5GBG3BHWCZ";

const GOOGLE_ANALYTICS_EXCLUDED_PATHS = new Set(["/privacy"]);

declare global {
  interface Window {
    dataLayer?: unknown[];
    gtag?: (...args: unknown[]) => void;
  }
}

/**
 * Google Analytics (GA4) tag eligibility.
 *
 * Never loads inside App Store / Play Store builds (App Store 5.1.2 privacy
 * manifest declares no third-party tracking) or on the privacy policy page.
 */
export function shouldRenderGoogleAnalytics(
  pathname: string,
  { storeApp = false }: { storeApp?: boolean } = {}
): boolean {
  return !storeApp && !GOOGLE_ANALYTICS_EXCLUDED_PATHS.has(pathname);
}

/**
 * Builds the inline GA4 Consent Mode v2 bootstrap script.
 *
 * Defaults analytics and ad storage to denied unless the visitor has already
 * accepted optional analytics in localStorage.
 */
export function buildGoogleAnalyticsBootstrapScript(measurementId: string): string {
  const granted = JSON.stringify({
    ad_storage: "granted",
    analytics_storage: "granted",
    ad_user_data: "granted",
    ad_personalization: "granted",
  });
  const denied = JSON.stringify({
    ad_storage: "denied",
    analytics_storage: "denied",
    ad_user_data: "denied",
    ad_personalization: "denied",
    wait_for_update: 500,
  });

  return [
    "window.dataLayer = window.dataLayer || [];",
    "function gtag(){dataLayer.push(arguments);}",
    "window.gtag = window.gtag || gtag;",
    "(function() {",
    "  var storedConsent = null;",
    "  try {",
    `    storedConsent = window.localStorage.getItem(${JSON.stringify(COOKIE_CONSENT_KEY)});`,
    "  } catch {}",
    '  if (storedConsent === "accepted") {',
    `    gtag('consent', 'default', ${granted});`,
    "    return;",
    "  }",
    `  gtag('consent', 'default', ${denied});`,
    "})();",
    "gtag('js', new Date());",
    `gtag('config', ${JSON.stringify(measurementId)});`,
  ].join("\n");
}

/** Pushes a Consent Mode v2 update to gtag when the visitor changes their choice. */
export function updateGoogleAnalyticsConsent(choice: "accepted" | "rejected"): void {
  if (typeof window === "undefined" || typeof window.gtag !== "function") return;
  const state = choice === "accepted" ? "granted" : "denied";
  window.gtag("consent", "update", {
    ad_storage: state,
    analytics_storage: state,
    ad_user_data: state,
    ad_personalization: state,
  });
}
