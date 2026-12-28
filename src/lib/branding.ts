import { isRpMode, type RegionMode } from "@/lib/world/rp/rpModeManifest";

export const AHD_SITE_BRAND = "A House Divided";
export const AWD_SITE_BRAND = "A World Divided";

export function getSiteBrand(regionMode?: RegionMode | null): string {
  return isRpMode(regionMode) ? AWD_SITE_BRAND : AHD_SITE_BRAND;
}

export function getSiteShortBrand(regionMode?: RegionMode | null): string {
  return isRpMode(regionMode) ? "AWD" : "AHD";
}
