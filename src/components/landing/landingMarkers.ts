/**
 * Playable-country markers on the landing globe. Positions are hand-set lon/lat
 * (not d3 centroids) so each chip sits on the recognizable heart of its nation:
 * USSR at Moscow (Russia's centroid is deep in Siberia) and East Germany near
 * Berlin (the modern basemap has no DDR feature — it shares unified Germany).
 */
export type LandingMarkerGeo = {
  label: string;
  lonLat: [number, number];
  /** Chip sits under its pin instead of above, to clear the hero copy. */
  below?: boolean;
};
export const LANDING_MARKERS: Record<string, LandingMarkerGeo> = {
  US: { label: "United States", lonLat: [-98, 39], below: true },
  // Southern Ontario and Quebec, where most Canadians live, not the Arctic centroid.
  CA: { label: "Canada", lonLat: [-84, 50] },
  UK: { label: "United Kingdom", lonLat: [-1.8, 52.6] },
  DE: { label: "Germany", lonLat: [10.4, 51.1] },
  FR: { label: "France", lonLat: [2.2, 46.6] },
  IT: { label: "Italy", lonLat: [12.5, 42.8] },
  RU: { label: "USSR", lonLat: [37.6, 55.75] },
  DD: { label: "East Germany", lonLat: [12.6, 52.2] },
  UKR: { label: "Ukraine", lonLat: [31.2, 48.9] },
  TR: { label: "Turkey", lonLat: [35.2, 39.0] },
  SA: { label: "Saudi Arabia", lonLat: [45.0, 23.9] },
  IR: { label: "Iran", lonLat: [53.7, 32.4] },
  NG: { label: "Nigeria", lonLat: [8.7, 9.1] },
  ZA: { label: "South Africa", lonLat: [24.0, -29.0] },
  IN: { label: "India", lonLat: [79.0, 21.8] },
  CN: { label: "China", lonLat: [104.2, 35.9] },
  KR: { label: "South Korea", lonLat: [127.8, 36.4] },
  TW: { label: "Taiwan", lonLat: [121.0, 23.7] },
  // Playable from 1991 on. Honshu, not the centroid, which sits in the sea.
  JP: { label: "Japan", lonLat: [138.6, 36.4] },
  AU: { label: "Australia", lonLat: [134.5, -25.3] },
  BR: { label: "Brazil", lonLat: [-51.9, -14.2] },
  MX: { label: "Mexico", lonLat: [-102.5, 23.6] },
  AR: { label: "Argentina", lonLat: [-64.0, -35.5] },
};

const POST_1991_PIN_LABEL: Readonly<Record<string, string>> = {
  RU: "Russia",
};

/** Resolve the era-appropriate globe pin label (Russia from 1992 onward, USSR before). */
export function landingMarkerLabel(id: string, fallback: string, year?: number): string {
  if (year !== undefined && year >= 1992 && id in POST_1991_PIN_LABEL) {
    return POST_1991_PIN_LABEL[id];
  }
  return fallback;
}
