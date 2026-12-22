/** @vitest-environment happy-dom */
import { describe, expect, it, vi, beforeEach, afterEach } from "vitest";
import { render, cleanup } from "@testing-library/react";
import { GoogleAnalyticsTracker } from "./GoogleAnalyticsTracker";

let mockPathname = "/guides";

vi.mock("next/navigation", () => ({
  usePathname: () => mockPathname,
}));

describe("GoogleAnalyticsTracker", () => {
  beforeEach(() => {
    vi.useFakeTimers();
    mockPathname = "/guides";
    delete document.documentElement.dataset.storeApp;
    window.gtag = vi.fn();
  });

  afterEach(() => {
    cleanup();
    vi.useRealTimers();
    delete window.gtag;
  });

  it("skips the initial mount and tracks subsequent client-side route changes", () => {
    document.title = "Guides | A House Divided";
    const { rerender } = render(<GoogleAnalyticsTracker />);
    vi.advanceTimersByTime(200);
    expect(window.gtag).not.toHaveBeenCalled();

    mockPathname = "/guides/bonds";
    document.title = "Bonds guide | A House Divided";
    rerender(<GoogleAnalyticsTracker />);
    vi.advanceTimersByTime(150);

    expect(window.gtag).toHaveBeenCalledTimes(1);
    expect(window.gtag).toHaveBeenCalledWith("event", "page_view", {
      page_path: "/guides/bonds",
      page_location: window.location.href,
      page_title: "Bonds guide | A House Divided",
    });
  });

  it("skips /privacy and store-app documents", () => {
    const { rerender } = render(<GoogleAnalyticsTracker />);
    mockPathname = "/privacy";
    rerender(<GoogleAnalyticsTracker />);
    vi.advanceTimersByTime(150);
    expect(window.gtag).not.toHaveBeenCalled();

    document.documentElement.dataset.storeApp = "true";
    mockPathname = "/world";
    rerender(<GoogleAnalyticsTracker />);
    vi.advanceTimersByTime(150);
    expect(window.gtag).not.toHaveBeenCalled();
  });
});
