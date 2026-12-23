import type { MobileDockPayload } from "./mobileDockPayload";

const PURCHASE_HOSTS = ["patreon.com"];
const SUPPORTER_WALL_HOST = "lakesidegames.net";
const SUPPORTER_WALL_PATH = "/supporters";
const RELATIVE_BASE = "https://www.ahousedividedgame.com";

function hostMatches(host: string, domain: string): boolean {
  return host === domain || host.endsWith(`.${domain}`);
}

/**
 * App Store Guideline 3.1.1: supporter purchase links must not appear in the iOS store dock.
 * Match the parsed host and path, never a substring of the raw href.
 */
export function isExternalPurchaseHref(href: string): boolean {
  let url: URL;
  try {
    url = new URL(href, RELATIVE_BASE);
  } catch {
    return false;
  }
  const host = url.hostname.toLowerCase();
  if (PURCHASE_HOSTS.some((domain) => hostMatches(host, domain))) return true;
  if (!hostMatches(host, SUPPORTER_WALL_HOST)) return false;
  return url.pathname.replace(/\/+$/, "").toLowerCase() === SUPPORTER_WALL_PATH;
}

export function stripExternalPurchaseLinks(payload: MobileDockPayload): MobileDockPayload {
  const sheets: MobileDockPayload["sheets"] = {};
  for (const [key, sheet] of Object.entries(payload.sheets)) {
    if (!sheet) continue;
    const sections = sheet.sections
      .map((section) => ({
        ...section,
        links: section.links.filter(
          (link) => link.id !== "patreon" && !isExternalPurchaseHref(link.href)
        ),
      }))
      .filter((section) => section.links.length > 0);
    sheets[key as keyof MobileDockPayload["sheets"]] = { ...sheet, sections };
  }
  return { ...payload, sheets };
}
