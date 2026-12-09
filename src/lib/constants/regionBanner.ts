/**
 * Country-aware region-banner resolver.
 *
 * `STATE_IMAGES` is a US-only map, but the same hero-banner pattern is
 * used by every country's state/region page (and the Governor's Office
 * page). This helper picks the correct per-country image-resolver
 * (`get<Country>RegionImage`) so callers can route uniformly without
 * each remembering which constants file holds which map.
 *
 * Resolution order:
 *   1. The DB-side `state.bannerImage` field (admin override) wins.
 *   2. Otherwise dispatch to the country's `get<Country>RegionImage`.
 *   3. Unknown countries return `undefined` — callers should hide the
 *      `<HeroImage>` element rather than rendering an empty `src`.
 */

import type { CountryId } from "./countries";
import { getUSStateImage } from "../constants";
import { getUKRegionImage } from "../countries/uk/data/ukRegionDirectory";
import { getJPRegionImage } from "../countries/jp/data/jpRegionDirectory";
import { getDERegionImage } from "@/lib/countries/de/data/germany";
import { getCNRegionImage } from "../countries/cn/data/cn";
import { getIERegionImage } from "@/lib/countries/ie/data/ireland";
import { getRURegionImage } from "@/lib/countries/ru/data/ruRegionImages";
import { getDDRegionImage } from "@/lib/countries/dd/data/ddRegionImages";
import { getBRRegionImage } from "@/lib/countries/br/data/brRegionImages";
import { getNGRegionImage } from "@/lib/countries/ng/data/ngRegionImages";
import { getHURegionImage } from "@/lib/countries/hu/data/huRegionImages";
import { getBGRegionImage } from "@/lib/countries/bg/data/bgRegionImages";
import { getUARegionImage } from "./uaRegionImages";
import { getBLRRegionImage } from "@/lib/countries/blr/data/blrRegionImages";
import { getCSRegionImage } from "@/lib/countries/cs/data/csRegionImages";
import { getBALRegionImage } from "@/lib/countries/bal/data/balRegionImages";
import { getPLRegionImage } from "@/lib/countries/pl/data/plRegionImages";
import { getRORegionImage } from "@/lib/countries/ro/data/roRegionImages";
import { getYURegionImage } from "@/lib/countries/yu/data/yuRegionImages";
import { getFRRegionImage } from "@/lib/countries/fr/data/frRegionImages";
import { getITRegionImage } from "@/lib/countries/it/data/itRegionImages";
import { getESRegionImage } from "@/lib/countries/es/data/esRegionImages";
import { getSERegionImage } from "@/lib/countries/se/data/seRegionImages";
import { getTRRegionImage } from "@/lib/countries/tr/data/trRegionImages";
import { getGRRegionImage } from "@/lib/countries/gr/data/grRegionImages";
import { getATRegionImage } from "@/lib/countries/at/data/atRegionImages";
import { getFIRegionImage } from "@/lib/countries/fi/data/fiRegionImages";
import { getCARegionImage } from "@/lib/countries/ca/data/caRegionImages";
import { getSCORegionImage } from "@/lib/countries/sco/data/scoRegionImages";
import { getWALRegionImage } from "@/lib/countries/wal/data/walRegionImages";

/**
 * Seat-of-government hero for a UK devolved nation's executive office page (the
 * First Minister's Office), distinct from the scenic region banner the general
 * region page uses. Pre-independence Scotland/Wales show Bute House / the Senedd
 * here, matching the post-independence national executive hub.
 */
const UK_DEVOLVED_OFFICE_HERO: Record<string, string> = {
  SCO: "/api/images/hero/bute-house",
  WAL: "/api/images/hero/senedd",
};

/**
 * Banner for a region's executive office page. Admin override wins; a UK
 * devolved nation then uses its seat-of-government image; everything else falls
 * back to the scenic region banner.
 */
export function resolveRegionOfficeBannerImage(
  countryId: CountryId,
  stateId: string,
  stateBannerImage?: string | null
): string | undefined {
  if (stateBannerImage) return stateBannerImage;
  // SCO/WAL are UK-only region ids, so the map alone is an unambiguous match.
  const seat = UK_DEVOLVED_OFFICE_HERO[stateId.toUpperCase()];
  if (seat) return seat;
  return resolveRegionBannerImage(countryId, stateId, stateBannerImage);
}

const REGION_IMAGE_RESOLVERS: Partial<Record<CountryId, (stateId: string) => string | undefined>> =
  {
    US: getUSStateImage,
    UK: getUKRegionImage,
    JP: getJPRegionImage,
    DE: getDERegionImage,
    CN: getCNRegionImage,
    IE: getIERegionImage,
    RU: getRURegionImage,
    DD: getDDRegionImage,
    BR: getBRRegionImage,
    NG: getNGRegionImage,
    HU: getHURegionImage,
    PL: getPLRegionImage,
    RO: getRORegionImage,
    YU: getYURegionImage,
    BG: getBGRegionImage,
    UKR: getUARegionImage,
    BLR: getBLRRegionImage,
    CS: getCSRegionImage,
    BAL: getBALRegionImage,
    FR: getFRRegionImage,
    IT: getITRegionImage,
    ES: getESRegionImage,
    SE: getSERegionImage,
    TR: getTRRegionImage,
    GR: getGRRegionImage,
    AT: getATRegionImage,
    FI: getFIRegionImage,
    CA: getCARegionImage,
    SCO: getSCORegionImage,
    WAL: getWALRegionImage,
  };

export function resolveRegionBannerImage(
  countryId: CountryId,
  stateId: string,
  stateBannerImage?: string | null
): string | undefined {
  if (stateBannerImage) return stateBannerImage;
  if (!Object.hasOwn(REGION_IMAGE_RESOLVERS, countryId)) return undefined;
  return REGION_IMAGE_RESOLVERS[countryId]?.(stateId);
}
