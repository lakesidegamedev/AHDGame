/** @vitest-environment happy-dom */
import { describe, expect, it, vi } from "vitest";
import {
  GA_MEASUREMENT_ID,
  sendGoogleAnalyticsPageView,
  shouldRenderGoogleAnalytics,
  updateGoogleAnalyticsConsent,
} from "./googleAnalytics";
import { buildGoogleAnalyticsBootstrapScript } from "./googleAnalyticsBootstrap";

describe("googleAnalytics", () => {
  it("excludes store apps and the privacy page from GA4", () => {
    expect(shouldRenderGoogleAnalytics("/guides/bonds")).toBe(true);
    expect(shouldRenderGoogleAnalytics("/privacy")).toBe(false);
    expect(shouldRenderGoogleAnalytics("/guides/bonds", { storeApp: true })).toBe(false);
  });

  it("builds a region-scoped Consent Mode v2 bootstrap script for the measurement ID", () => {
    const script = buildGoogleAnalyticsBootstrapScript(GA_MEASUREMENT_ID);
    expect(script).toContain("ahd-cookie-consent");
    expect(script).toContain('"analytics_storage":"denied"');
    expect(script).toContain('"analytics_storage":"granted"');
    expect(script).toContain('"region":["AT"');
    expect(script).toContain('"GB"');
    expect(script).toContain('"CH"');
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

  it("sends SPA page_view events except on excluded paths or store apps", () => {
    const gtag = vi.fn();
    window.gtag = gtag;
    document.title = "Bonds guide | A House Divided";

    sendGoogleAnalyticsPageView("/guides/bonds");
    expect(gtag).toHaveBeenCalledWith("event", "page_view", {
      page_path: "/guides/bonds",
      page_location: window.location.href,
      page_title: "Bonds guide | A House Divided",
    });

    gtag.mockClear();
    sendGoogleAnalyticsPageView("/privacy");
    sendGoogleAnalyticsPageView("/guides/bonds", { storeApp: true });
    expect(gtag).not.toHaveBeenCalled();

    delete window.gtag;
  });
});
