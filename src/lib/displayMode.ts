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

/** Minimum iOS phone build that draws its own native glass top bar. */
const NATIVE_TOP_BAR_SINCE = { major: 2, minor: 13, patch: 0 } as const;

/**
 * An iOS AHDClient phone build (2.13.0 and later) that draws its own native
 * top bar over the webview. The site hides its own top navbar for these so
 * the phone shows one top bar, not two. Older iOS phone builds keep the site
 * top bar, and Android keeps the site top bar too.
 */
export function hasNativeTopBarUserAgent(userAgent: string): boolean {
  if (!hasNativeStatusDockUserAgent(userAgent) || !isIosStoreAppUserAgent(userAgent)) {
    return false;
  }
  const match = userAgent.match(/AHDClient-Mobile\/(\d+)\.(\d+)\.(\d+)/);
  if (!match) return false;
  const major = Number(match[1]);
  const minor = Number(match[2]);
  const patch = Number(match[3]);
  if (major !== NATIVE_TOP_BAR_SINCE.major) return major > NATIVE_TOP_BAR_SINCE.major;
  if (minor !== NATIVE_TOP_BAR_SINCE.minor) return minor > NATIVE_TOP_BAR_SINCE.minor;
  return patch >= NATIVE_TOP_BAR_SINCE.patch;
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
