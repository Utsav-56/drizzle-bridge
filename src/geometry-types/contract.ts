import type { SQL } from "drizzle-orm";

/** Canonical tuple format across your app: [latitude, longitude] */
export type LatLng = readonly [lat: number, lng: number];
export type MultiPoint = readonly LatLng[];

export const EARTH_RADIUS_METERS = 6_371_008.8;

export function assertValidPoint(point: LatLng): { lat: number; lng: number } {
  if (!Array.isArray(point) || point.length !== 2) {
    throw new Error(`Invalid LatLng tuple: ${JSON.stringify(point)}`);
  }
  const [lat, lng] = point;
  if (
    typeof lat !== "number" ||
    typeof lng !== "number" ||
    !Number.isFinite(lat) ||
    !Number.isFinite(lng) ||
    lat < -90 ||
    lat > 90 ||
    lng < -180 ||
    lng > 180
  ) {
    throw new Error(`Out-of-bounds LatLng: [${lat}, ${lng}]`);
  }
  return { lat, lng };
}

export function assertValidMultiPoint(points: MultiPoint): Array<{ lat: number; lng: number }> {
  if (!Array.isArray(points) || points.length === 0) {
    throw new Error("MultiPoint must be a non-empty array of [lat, lng] tuples");
  }
  return points.map(assertValidPoint);
}

export function assertValidRadius(meters: number): number {
  if (typeof meters !== "number" || !Number.isFinite(meters) || meters < 0) {
    throw new Error(`Invalid radius in meters: ${String(meters)}`);
  }
  return meters;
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

/**
 * Computes a conservative bounding box around a center point + radius (meters).
 * Used as a fast SQLite pre-filter before running Haversine.
 */
export function radiusToBoundingBox(center: LatLng, meters: number) {
  const { lat, lng } = assertValidPoint(center);
  assertValidRadius(meters);

  // 1.01 safety margin accounts for WGS84 ellipsoid vs spherical approximation
  const latDelta = (meters / 111_320) * 1.01;
  const minLat = Math.max(-90, lat - latDelta);
  const maxLat = Math.min(90, lat + latDelta);

  // Near poles or antimeridian, skip longitude pre-filter to avoid wrap-around misses
  const cosLat = Math.cos((lat * Math.PI) / 180);
  if (cosLat < 0.01) {
    return { minLat, maxLat, minLng: -180, maxLng: 180 };
  }

  const lngDelta = (meters / (111_320 * cosLat)) * 1.01;
  if (lng - lngDelta < -180 || lng + lngDelta > 180) {
    return { minLat, maxLat, minLng: -180, maxLng: 180 };
  }

  return {
    minLat,
    maxLat,
    minLng: lng - lngDelta,
    maxLng: lng + lngDelta,
  };
}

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
