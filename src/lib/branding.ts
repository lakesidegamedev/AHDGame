import type { RegionMode } from "@/lib/world/rp/rpModeManifest";

export const AHD_SITE_BRAND = "A House Divided";
export const AWD_SITE_BRAND = "A World Divided";

/** Main site keeps "A House Divided" identity in metadata/titles even in RP mode. */
export function getSiteBrand(_regionMode?: RegionMode | null): string {
  return AHD_SITE_BRAND;
}

export function getSiteShortBrand(_regionMode?: RegionMode | null): string {
  return "AHD";
}
