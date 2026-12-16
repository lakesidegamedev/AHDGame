// eslint-disable-next-line @typescript-eslint/no-explicit-any
type GeoPermissibleObjects = any;

type RawProjection = (lambda: number, phi: number) => [number, number];

declare module "d3-geo" {
  export interface GeoProjection {
    (point: [number, number]): [number, number] | null;
    /** Screen point back to `[lon, lat]`; null off the sphere. */
    invert?(point: [number, number]): [number, number] | null;
    center(): [number, number];
    center(center: [number, number]): this;
    scale(): number;
    scale(scale: number): this;
    translate(): [number, number];
    translate(translate: [number, number]): this;
    rotate(): [number, number, number];
    rotate(angles: [number, number, number]): this;
    clipAngle(): number | null;
    clipAngle(angle: number | null): this;
    precision(): number;
    precision(precision: number): this;
    fitExtent(extent: [[number, number], [number, number]], object: GeoPermissibleObjects): this;
    fitSize(size: [number, number], object: GeoPermissibleObjects): this;
  }

  /** Path generator: SVG path data, plus planar bounds and centroid in projected units. */
  export interface GeoPath {
    (object: GeoPermissibleObjects): string | null;
    digits(digits: number): this;
    bounds(object: GeoPermissibleObjects): [[number, number], [number, number]];
    centroid(object: GeoPermissibleObjects): [number, number];
  }

  export function geoMercator(): GeoProjection;
  export function geoEqualEarth(): GeoProjection;
  export function geoOrthographic(): GeoProjection;
  /** Composite conic US projection with Alaska and Hawaii inset. */
  export function geoAlbersUsa(): GeoProjection;
  export function geoProjection(raw: RawProjection): GeoProjection;
  export function geoPath(projection?: GeoProjection, context?: unknown): GeoPath;
  /** Whether a GeoJSON object contains the `[lon, lat]` point. */
  export function geoContains(object: GeoPermissibleObjects, point: [number, number]): boolean;
  export function geoCentroid(object: GeoPermissibleObjects): [number, number];
  /** Spherical area of a GeoJSON object in steradians (0…4π). */
  export function geoArea(object: GeoPermissibleObjects): number;
  /**
   * Spherical bounding box, `[[west, south], [east, north]]` in degrees.
   *
   * SPHERICAL, not the min/max of the coordinates: the arc between two vertices
   * at the same latitude bows poleward, so a shape cut along a parallel reports
   * an extent slightly past it on the equator-facing side.
   */
  export function geoBounds(object: GeoPermissibleObjects): [[number, number], [number, number]];
  export function geoGraticule10(): GeoPermissibleObjects;
  /** The rotation a projection applies, as a function of `[lon, lat]`. */
  export function geoRotation(
    angles: [number, number] | [number, number, number]
  ): (point: [number, number]) => [number, number];

  export const geoEqualEarthRaw: RawProjection;
  export const geoOrthographicRaw: RawProjection;
}
