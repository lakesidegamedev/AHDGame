import { getRequestConfig } from "next-intl/server";
import { cookies, headers } from "next/headers";
import { DEFAULT_LOCALE, LOCALE_COOKIE, isSupportedLocale, matchAcceptLanguage } from "./locales";

type Messages = Record<string, unknown>;

// A key missing from a translated catalog falls back to the English string,
// never to a raw message id on screen.
function mergeWithFallback(base: Messages, overlay: Messages): Messages {
  const merged: Messages = { ...base };
  for (const [key, value] of Object.entries(overlay)) {
    const baseValue = merged[key];
    if (
      value &&
      typeof value === "object" &&
      !Array.isArray(value) &&
      baseValue &&
      typeof baseValue === "object" &&
      !Array.isArray(baseValue)
    ) {
      merged[key] = mergeWithFallback(baseValue as Messages, value as Messages);
    } else {
      merged[key] = value;
    }
  }
  return merged;
}

// One catalog file per top-level namespace, under messages/<locale>/. Keeping
// namespaces in separate files keeps catalog diffs reviewable as they grow.
const NAMESPACES = [
  "layout",
  "nav",
  "settings",
  "tutorial",
  "auth",
  "profile",
  "elections",
  "corporations",
  "worldConflicts",
  "worldOrganizations",
  "centralBank",
  "parties",
  "contests",
  // The UK confidence gauge reads this namespace; the file shipped but was
  // never loaded, so its copy rendered as raw keys. Found while measuring the
  // client catalog on 2026-10-24.
  "governmentConfidence",
  "legislation",
  "economyHistory",
  "appropriations",
] as const;

async function loadCatalog(locale: string): Promise<Messages> {
  const parts = await Promise.all(
    NAMESPACES.map(
      async (ns) => (await import(`../../messages/${locale}/${ns}.json`)).default as Messages
    )
  );
  return parts.reduce((acc, part) => ({ ...acc, ...part }), {});
}

// Cache merged locale catalogs per process so non-English requests do not
// re-read and deep-merge every namespace JSON file on each navigation.
const mergedCatalogCache = new Map<string, Messages>();

export default getRequestConfig(async () => {
  const cookieStore = await cookies();
  const cookieValue = cookieStore.get(LOCALE_COOKIE)?.value;
  const locale = isSupportedLocale(cookieValue)
    ? cookieValue
    : (matchAcceptLanguage((await headers()).get("accept-language")) ?? DEFAULT_LOCALE);

  const cached = mergedCatalogCache.get(locale);
  if (cached) {
    return { locale, messages: cached };
  }

  let english = mergedCatalogCache.get(DEFAULT_LOCALE);
  if (!english) {
    english = await loadCatalog(DEFAULT_LOCALE);
    mergedCatalogCache.set(DEFAULT_LOCALE, english);
  }
  const messages =
    locale === DEFAULT_LOCALE ? english : mergeWithFallback(english, await loadCatalog(locale));
  mergedCatalogCache.set(locale, messages);

  return { locale, messages };
});
