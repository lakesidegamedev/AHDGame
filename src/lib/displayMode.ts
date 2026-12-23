export type DisplayMode = "focused" | "classic";

/** Server-side: native Capacitor WebView UA marker. */
export function isNativeAppUserAgent(userAgent: string): boolean {
  return userAgent.includes("AHD-Android");
}

/**
 * The AHDClient shell on desktop, Android and iOS. It keeps the site's own
 * navbar and footer, unlike the Capacitor app, but must not carry ad slots,
 * consent prompts or the cookie banner inside an app webview.
 */
export function isClientShellUserAgent(userAgent: string): boolean {
  return userAgent.includes("AHDClient-Mobile/") || userAgent.includes("AHDClient-Desktop/");
}

/**
 * The AHDClient phone app (App Store and Play builds). Store rules forbid
 * linking out to buy digital perks, so the root layout marks the document and
 * `.store-purchase-cta` elements are hidden by CSS. Desktop keeps them.
 */
export function isStoreAppUserAgent(userAgent: string): boolean {
  return userAgent.includes("AHDClient-Mobile/");
}

/**
 * An AHDClient phone build (2.10.0 and later) that draws its own dock with the
 * status figures built in. The site leaves its bottom status bar out for these
 * so the phone shows one bar, not two. Older phone builds do not send the
 * marker and keep the site's status bar.
 */
export function hasNativeStatusDockUserAgent(userAgent: string): boolean {
  return isStoreAppUserAgent(userAgent) && userAgent.includes("AHDClientNativeStatus/");
}

/** Minimum phone build per platform that draws its own native top bar. */
const IOS_NATIVE_TOP_BAR_SINCE = [2, 13, 0] as const;
const ANDROID_NATIVE_TOP_BAR_SINCE = [2, 13, 1] as const;

function parseMobileClientVersion(userAgent: string): [number, number, number] | null {
  const marker = "AHDClient-Mobile/";
  const idx = userAgent.indexOf(marker);
  if (idx < 0) return null;
  const rest = userAgent.slice(idx + marker.length);
  const parts: number[] = [];
  let current = "";
  for (let i = 0; i < rest.length; i++) {
    const ch = rest.charCodeAt(i);
    if (ch >= 48 && ch <= 57) {
      current += rest[i];
    } else if (rest[i] === "." && parts.length < 2 && current.length > 0) {
      parts.push(Number(current));
      current = "";
    } else {
      break;
    }
  }
  if (current.length > 0) parts.push(Number(current));
  if (parts.length !== 3 || parts.some((n) => !Number.isFinite(n))) return null;
  return [parts[0]!, parts[1]!, parts[2]!];
}

function versionAtLeast(
  actual: [number, number, number],
  minimum: readonly [number, number, number]
): boolean {
  if (actual[0] !== minimum[0]) return actual[0] > minimum[0];
  if (actual[1] !== minimum[1]) return actual[1] > minimum[1];
  return actual[2] >= minimum[2];
}

/**
 * An AHDClient phone build (iOS 2.13.0+ or Android 2.13.1+) that draws its own
 * native top bar over the webview. The site hides its own top navbar for these
 * so the phone shows one top bar with no cold-load flash.
 */
export function hasNativeTopBarUserAgent(userAgent: string): boolean {
  if (!hasNativeStatusDockUserAgent(userAgent)) {
    return false;
  }
  const version = parseMobileClientVersion(userAgent);
  if (!version) return false;
  if (isIosStoreAppUserAgent(userAgent)) {
    return versionAtLeast(version, IOS_NATIVE_TOP_BAR_SINCE);
  }
  return versionAtLeast(version, ANDROID_NATIVE_TOP_BAR_SINCE);
}

/**
 * The AHDClient phone app on anything but Android (iPhone or iPad). iPad runs the iPhone build
 * with window controls over the top-left corner and no top safe-area inset,
 * so the navbar keeps a minimum top gap there. Android reports its insets
 * normally and must not get that extra gap.
 */
export function isIosStoreAppUserAgent(userAgent: string): boolean {
  return isStoreAppUserAgent(userAgent) && !/Android/i.test(userAgent);
}

/**
 * Client-side: the root layout marked this document as the store app. For
 * data-driven UI (lists, routes) where hiding one element by CSS is not enough.
 */
export function isStoreAppDocument(): boolean {
  return typeof document !== "undefined" && document.documentElement.dataset.storeApp === "true";
}

/** Any in-app webview: no ads, no consent prompts, no cookie banner. */
export function isInAppWebViewUserAgent(userAgent: string): boolean {
  return isNativeAppUserAgent(userAgent) || isClientShellUserAgent(userAgent);
}

/**
 * True when site chrome (navbar, footer) is suppressed.
 * Matches NavbarWrapper / SiteFooter: `displayMode === "focused"`.
 */
function isFocusedDisplayMode(displayMode?: DisplayMode | null): boolean {
  return displayMode === "focused";
}

/** Client-side read of display mode injected by root layout. */
function readClientDisplayMode(): DisplayMode | null {
  if (typeof window === "undefined") return null;
  const mode = window.__AHD_DISPLAY_MODE;
  return mode === "focused" || mode === "classic" ? mode : null;
}

/**
 * Client-side: chrome suppressed in focused mode or native app WebView.
 * Native app sets the focused cookie; UA fallback covers first paint.
 */
export function isChromeSuppressedClient(displayMode?: DisplayMode | null): boolean {
  if (isFocusedDisplayMode(displayMode)) return true;
  const fromWindow = readClientDisplayMode();
  if (isFocusedDisplayMode(fromWindow)) return true;
  if (typeof navigator !== "undefined" && isNativeAppUserAgent(navigator.userAgent)) {
    return true;
  }
  return false;
}
