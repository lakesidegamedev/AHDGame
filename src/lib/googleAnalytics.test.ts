/** @vitest-environment happy-dom */
import { describe, expect, it, vi } from "vitest";
import {
  GA_MEASUREMENT_ID,
  buildGoogleAnalyticsBootstrapScript,
  shouldRenderGoogleAnalytics,
  updateGoogleAnalyticsConsent,
} from "./googleAnalytics";

describe("googleAnalytics", () => {
  it("excludes store apps and the privacy page from GA4", () => {
    expect(shouldRenderGoogleAnalytics("/guides/bonds")).toBe(true);
    expect(shouldRenderGoogleAnalytics("/privacy")).toBe(false);
    expect(shouldRenderGoogleAnalytics("/guides/bonds", { storeApp: true })).toBe(false);
  });

  it("builds a Consent Mode v2 bootstrap script for the measurement ID", () => {
    const script = buildGoogleAnalyticsBootstrapScript(GA_MEASUREMENT_ID);
    expect(script).toContain("ahd-cookie-consent");
    expect(script).toContain('"analytics_storage":"denied"');
    expect(script).toContain('"analytics_storage":"granted"');
    expect(script).toContain(`gtag('config', ${JSON.stringify(GA_MEASUREMENT_ID)})`);
  });

  it("pushes consent updates to window.gtag when present", () => {
    const gtag = vi.fn();
    window.gtag = gtag;

    updateGoogleAnalyticsConsent("accepted");
    expect(gtag).toHaveBeenCalledWith("consent", "update", {
      ad_storage: "granted",
      analytics_storage: "granted",
      ad_user_data: "granted",
      ad_personalization: "granted",
    });

    updateGoogleAnalyticsConsent("rejected");
    expect(gtag).toHaveBeenCalledWith("consent", "update", {
      ad_storage: "denied",
      analytics_storage: "denied",
      ad_user_data: "denied",
      ad_personalization: "denied",
    });

    delete window.gtag;
  });
});
