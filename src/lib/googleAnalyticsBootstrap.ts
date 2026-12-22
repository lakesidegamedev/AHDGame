import { COOKIE_CONSENT_KEY } from "@/lib/analytics/storageKeys";

// EEA, UK, and Switzerland ISO 3166-1 alpha-2 codes where Consent Mode defaults
// analytics_storage to denied until the visitor explicitly accepts.
const GOOGLE_CONSENT_MODE_REGION_CODES = [
  "AT",
  "BE",
  "BG",
  "HR",
  "CY",
  "CZ",
  "DK",
  "EE",
  "FI",
  "FR",
  "DE",
  "GR",
  "HU",
  "IS",
  "IE",
  "IT",
  "LV",
  "LI",
  "LT",
  "LU",
  "MT",
  "NL",
  "NO",
  "PL",
  "PT",
  "RO",
  "SK",
  "SI",
  "ES",
  "SE",
  "GB",
  "CH",
] as const;

/**
 * Builds the inline GA4 Consent Mode v2 bootstrap script.
 *
 * Kept separate from `@/lib/googleAnalytics` so client components that only
 * push consent updates or SPA page views do not pull the region table into
 * the root eager client bundle.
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
  });
  const regionalDenied = JSON.stringify({
    ad_storage: "denied",
    analytics_storage: "denied",
    ad_user_data: "denied",
    ad_personalization: "denied",
    region: [...GOOGLE_CONSENT_MODE_REGION_CODES],
    wait_for_update: 500,
  });
  const globalDefault = JSON.stringify({
    ad_storage: "denied",
    analytics_storage: "granted",
    ad_user_data: "denied",
    ad_personalization: "denied",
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
    '  if (storedConsent === "rejected") {',
    `    gtag('consent', 'default', ${denied});`,
    "    return;",
    "  }",
    `  gtag('consent', 'default', ${regionalDenied});`,
    `  gtag('consent', 'default', ${globalDefault});`,
    "})();",
    "gtag('js', new Date());",
    `gtag('config', ${JSON.stringify(measurementId)});`,
  ].join("\n");
}
