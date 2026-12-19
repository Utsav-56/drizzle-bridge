import type { SQL } from "drizzle-orm";
import { z } from "zod";

export const EARTH_RADIUS_METERS = 6_371_008.8;
export const MAX_RADIUS_METERS = 20_003_932; // Half Earth's circumference

// Reusable rule builders (DRY across strict & coerced schemas)
const strictNumber = (label: string, refine: (n: z.ZodNumber) => z.ZodNumber = (n) => n) =>
  refine(
    z.number({ message: `${label} must be a valid number` }).finite(`${label} must be finite`),
  );

const coercedNumber = (label: string, refine: (n: z.ZodNumber) => z.ZodNumber = (n) => n) =>
  z.preprocess(
    (val) => {
      if (typeof val === "number") return val;
      if (typeof val === "string") {
        const trimmed = val.trim();
        return trimmed === "" ? undefined : Number(trimmed);
      }
      return undefined;
    },
    strictNumber(label, refine),
  );

const latRules = (n: z.ZodNumber) =>
  n
    .min(-90, "Latitude must be between -90 and 90 degrees")
    .max(90, "Latitude must be between -90 and 90 degrees");

const lngRules = (n: z.ZodNumber) =>
  n
    .min(-180, "Longitude must be between -180 and 180 degrees")
    .max(180, "Longitude must be between -180 and 180 degrees");

const radiusRules = (n: z.ZodNumber) =>
  n
    .nonnegative("Radius cannot be negative")
    .max(MAX_RADIUS_METERS, "Radius cannot exceed half Earth's circumference (in meters)");

// Public coerced schemas (for HTTP query params, forms, JSON payloads)
export const validRadiusSchema = coercedNumber("Radius", radiusRules);
export const latitudeSchema = coercedNumber("Latitude", latRules);
export const longitudeSchema = coercedNumber("Longitude", lngRules);

/** WGS84 order: [latitude, longitude] */
export const latLngSchema = z.tuple([latitudeSchema, longitudeSchema]);
/** GeoJSON / PostGIS order: [longitude, latitude] */
export const lngLatSchema = z.tuple([longitudeSchema, latitudeSchema]);
export const multiPointSchema = z
  .array(latLngSchema)
  .min(1, "MultiPoint must contain at least one [lat, lng] tuple");

// Strict schemas (for DB drivers & SQL helpers — no silent string coercion)
export const strictRadiusSchema = strictNumber("Radius", radiusRules);
export const strictLatLngSchema = z.tuple([
  strictNumber("Latitude", latRules),
  strictNumber("Longitude", lngRules),
]);
export const strictMultiPointSchema = z
  .array(strictLatLngSchema)
  .min(1, "MultiPoint must contain at least one [lat, lng] tuple");

// Types
export type LatLng = readonly [lat: number, lng: number];
export type MultiPoint = readonly LatLng[];

// Runtime assertions backed by strict Zod schemas
export function assertValidPoint(point: unknown): { lat: number; lng: number } {
  const [lat, lng] = strictLatLngSchema.parse(point);
  return { lat, lng };
}

export function assertValidMultiPoint(points: unknown): Array<{ lat: number; lng: number }> {
  return strictMultiPointSchema.parse(points).map(([lat, lng]) => ({ lat, lng }));
}

export function assertValidRadius(meters: unknown): number {
  return strictRadiusSchema.parse(meters);
}

/** Normalizes any two opposite corners into [minLat, maxLat, minLng, maxLng] */
export function normalizeBounds(a: LatLng, b: LatLng) {
  const p1 = assertValidPoint(a);
  const p2 = assertValidPoint(b);
  return {
    minLat: Math.min(p1.lat, p2.lat),
    maxLat: Math.max(p1.lat, p2.lat),
    minLng: Math.min(p1.lng, p2.lng),
    maxLng: Math.max(p1.lng, p2.lng),
  };
}

/** Conservative bounding box around center + radius (meters) for SQLite pre-filtering */
export function radiusToBoundingBox(center: LatLng, meters: number) {
  const { lat, lng } = assertValidPoint(center);
  assertValidRadius(meters);

  const latDelta = (meters / 111_320) * 1.01;
  const minLat = Math.max(-90, lat - latDelta);
  const maxLat = Math.min(90, lat + latDelta);

  const cosLat = Math.cos((lat * Math.PI) / 180);
  if (cosLat < 0.01) {
    return { minLat, maxLat, minLng: -180, maxLng: 180 };
  }

  const lngDelta = (meters / (111_320 * cosLat)) * 1.01;
  if (lng - lngDelta < -180 || lng + lngDelta > 180) {
    return { minLat, maxLat, minLng: -180, maxLng: 180 };
  }

  return { minLat, maxLat, minLng: lng - lngDelta, maxLng: lng + lngDelta };
}

// GeometrySqlHelper & MultiPointSqlHelper interfaces remain unchanged

export interface GeometrySqlHelper<TColumn> {
  /** Extracts latitude as float (for SELECT / GROUP BY / frontend) */
  lat: (column: TColumn) => SQL<number>;
  /** Extracts longitude as float */
  lng: (column: TColumn) => SQL<number>;
  /** Raw column-name CHECK constraint for migrations */
  validCheck: (columnName: string) => SQL;

  /** True if point lies inside (or on border of) the bounding box formed by two corners */
  containsWithin: (column: TColumn, startTuple: LatLng, endTuple: LatLng) => SQL;
  /** True if point is within `rangeInMeters` of `tupleToCheck` */
  isWithin: (column: TColumn, rangeInMeters: number, tupleToCheck: LatLng) => SQL;
  /** Alias for readable radius queries: list all rows within `rangeInMeters` of `centerTuple` */
  allInside: (column: TColumn, centerTuple: LatLng, rangeInMeters: number) => SQL;

  /** Exact distance in meters (use in SELECT to avoid frontend math, or in ORDER BY) */
  distanceMeters: (column: TColumn, target: LatLng) => SQL<number>;
  /** Fast nearest-neighbor ORDER BY expression (uses GiST KNN `<->` on Postgres) */
  orderByNearest: (column: TColumn, target: LatLng) => SQL;
  /** Exact coordinate equality */
  isExactly: (column: TColumn, target: LatLng) => SQL;
}

export interface MultiPointSqlHelper<TColumn> {
  /** Raw column-name CHECK constraint for migrations */
  validCheck: (columnName: string) => SQL;
  /** Number of points stored in the MultiPoint */
  pointCount: (column: TColumn) => SQL<number>;
  /** Centroid latitude (useful for centering a frontend map on a cluster/route) */
  centroidLat: (column: TColumn) => SQL<number>;
  /** Centroid longitude */
  centroidLng: (column: TColumn) => SQL<number>;

  /** True if ALL points in the MultiPoint lie inside the bounding box */
  containsWithin: (column: TColumn, startTuple: LatLng, endTuple: LatLng) => SQL;
  /** True if AT LEAST ONE point in the MultiPoint is within `rangeInMeters` of `tupleToCheck` */
  isWithin: (column: TColumn, rangeInMeters: number, tupleToCheck: LatLng) => SQL;
  /** True if EVERY point in the MultiPoint is within `rangeInMeters` of `centerTuple` */
  allInside: (column: TColumn, centerTuple: LatLng, rangeInMeters: number) => SQL;
  /** Shortest distance in meters from any point in the MultiPoint to `target` */
  minDistanceMeters: (column: TColumn, target: LatLng) => SQL<number>;
  /** Fast nearest-neighbor ORDER BY expression */
  orderByNearest: (column: TColumn, target: LatLng) => SQL;
}
