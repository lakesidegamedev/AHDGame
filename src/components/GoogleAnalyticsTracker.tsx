"use client";

import { useEffect, useRef } from "react";
import { usePathname } from "next/navigation";
import { isStoreAppDocument } from "@/lib/displayMode";
import { sendGoogleAnalyticsPageView } from "@/lib/googleAnalytics";

/**
 * Emits a GA4 page_view on Next.js client-side route transitions.
 *
 * The initial page load is already recorded by gtag('config', ...) when the
 * lazyOnload script boots, so the first mounted pathname is skipped unless
 * gtag was already active before mount.
 */
export function GoogleAnalyticsTracker() {
  const pathname = usePathname();
  const lastTrackedPath = useRef<string | null>(null);

  useEffect(() => {
    if (!pathname) return;
    if (lastTrackedPath.current === null) {
      lastTrackedPath.current = pathname;
      return;
    }
    if (lastTrackedPath.current === pathname) return;
    lastTrackedPath.current = pathname;

    // Defer slightly so Next.js finishes updating document.title for the new route.
    const timer = window.setTimeout(() => {
      sendGoogleAnalyticsPageView(pathname, { storeApp: isStoreAppDocument() });
    }, 100);
    return () => window.clearTimeout(timer);
  }, [pathname]);

  return null;
}
