export const GA_MEASUREMENT_ID = "G-5GBG3BHWCZ";

const GOOGLE_ANALYTICS_EXCLUDED_PATHS = new Set(["/privacy"]);

declare global {
  interface Window {
    dataLayer?: unknown[];
    gtag?: (...args: unknown[]) => void;
  }
}

/** Never loads inside store-app builds or on the privacy policy page. */
export function shouldRenderGoogleAnalytics(
  pathname: string,
  { storeApp = false }: { storeApp?: boolean } = {}
): boolean {
  return !storeApp && !GOOGLE_ANALYTICS_EXCLUDED_PATHS.has(pathname);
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

/** Records a GA4 page_view on client-side route transitions once gtag has booted. */
export function sendGoogleAnalyticsPageView(
  pathname: string,
  { storeApp = false }: { storeApp?: boolean } = {}
): void {
  if (typeof window === "undefined" || typeof window.gtag !== "function") return;
  if (!shouldRenderGoogleAnalytics(pathname, { storeApp })) return;
  window.gtag("event", "page_view", {
    page_path: pathname,
    page_location: window.location.href,
    page_title: document.title,
  });
}
