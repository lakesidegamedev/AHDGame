/**
 * Cookie choice and the anonymous counts for the static landing page. It writes
 * the same storage key and values as the app's CookieConsent, so a choice made
 * here is the one every other page reads.
 */
import { COOKIE_CONSENT_KEY } from "../lib/analytics/storageKeys";
import { sendAnonymousPageview } from "../lib/analytics/anonymousPageviewBeacon";
import { sendIntakeBeacon, sendIntakeBeaconOnce } from "../lib/analytics/intakeBeacon";
import { classifyLandingCta } from "../lib/analytics/landingCta";
import { GA_MEASUREMENT_ID, updateGoogleAnalyticsConsent } from "../lib/googleAnalytics";

type Consent = "accepted" | "rejected";

let gaBooted = false;

function bootGoogleAnalytics(choice: Consent | null) {
  if (gaBooted) return;
  gaBooted = true;
  const w = window as Window & { dataLayer?: unknown[]; gtag?: (...args: unknown[]) => void };
  w.dataLayer = w.dataLayer || [];
  function gtag(...args: unknown[]) {
    w.dataLayer!.push(args);
  }
  w.gtag = w.gtag || gtag;
  const state = choice === "accepted" ? "granted" : "denied";
  w.gtag("consent", "default", {
    ad_storage: state,
    analytics_storage: state,
    ad_user_data: state,
    ad_personalization: state,
    wait_for_update: 500,
  });
  w.gtag("js", new Date());
  w.gtag("config", GA_MEASUREMENT_ID);
  const tag = document.createElement("script");
  tag.async = true;
  tag.src = `https://www.googletagmanager.com/gtag/js?id=${GA_MEASUREMENT_ID}`;
  document.head.appendChild(tag);
}

function stored(): Consent | null {
  try {
    const value = localStorage.getItem(COOKIE_CONSENT_KEY);
    return value === "accepted" || value === "rejected" ? value : null;
  } catch {
    return null;
  }
}

function choose(choice: Consent) {
  try {
    localStorage.setItem(COOKIE_CONSENT_KEY, choice);
  } catch {
    // Storage unavailable; the banner still closes for this visit.
  }
  document.documentElement.dataset.cookieConsent = choice;
  bootGoogleAnalytics(choice);
  updateGoogleAnalyticsConsent(choice);
}

function reopen() {
  try {
    localStorage.removeItem(COOKIE_CONSENT_KEY);
  } catch {
    // Nothing stored to clear.
  }
  delete document.documentElement.dataset.cookieConsent;
}

const current = stored();
if (current) document.documentElement.dataset.cookieConsent = current;

document.addEventListener(
  "click",
  (event) => {
    const target = event.target as Element | null;
    const button = target?.closest<HTMLElement>("[data-consent]");
    if (button) return choose(button.dataset.consent === "accepted" ? "accepted" : "rejected");
    if (target?.closest("[data-cookie-settings]")) return reopen();
    const cta = classifyLandingCta(target?.closest("a")?.getAttribute("href") ?? null);
    if (cta) sendIntakeBeacon("landing_cta_clicked", { surface: "landing", cta });
  },
  true
);

const config = JSON.parse(document.getElementById("landing-config")?.textContent ?? "{}") as {
  posthogKey?: string;
  gameVersion?: string;
};

function afterIdle(run: () => void, timeout: number) {
  if ("requestIdleCallback" in window) window.requestIdleCallback(run, { timeout });
  else setTimeout(run, 1500);
}

afterIdle(() => {
  sendIntakeBeaconOnce("landing_viewed", "landing_viewed", { surface: "landing" });
  bootGoogleAnalytics(stored());
  // Full tracking needs the app; a visitor who accepted gets it on the next page.
  if (config.posthogKey && stored() !== "accepted") sendAnonymousPageview(config.posthogKey);
}, 3000);
