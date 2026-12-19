import { sql, type SQL } from "drizzle-orm";
import { customType, type AnySQLiteColumn } from "drizzle-orm/sqlite-core";
import {
  assertValidMultiPoint,
  assertValidPoint,
  assertValidRadius,
  EARTH_RADIUS_METERS,
  normalizeBounds,
  radiusToBoundingBox,
  type GeometrySqlHelper,
  type LatLng,
  type MultiPoint,
  type MultiPointSqlHelper,
} from "./contract";

export * from "./contract";

/**
 * Pure SQLite Haversine distance in meters.
 * Uses min(1.0, ...) to prevent floating-point NaN/NULL on antipodal points.
 */
function haversineSql(
  latExpr: SQL,
  lngExpr: SQL,
  targetLat: number,
  targetLng: number,
): SQL<number> {
  return sql<number>`(
    2.0 * ${EARTH_RADIUS_METERS} * asin(min(1.0, sqrt(
      pow(sin(radians((${targetLat} - ${latExpr}) / 2.0)), 2) +
      cos(radians(${latExpr})) * cos(radians(${targetLat})) *
      pow(sin(radians((${targetLng} - ${lngExpr}) / 2.0)), 2)
    )))
  )`;
}

// --- Custom Column Types ---

export const geometry = customType<{ data: LatLng; driverData: string }>({
  dataType: () => "text",
  toDriver: (val) => {
    const { lat, lng } = assertValidPoint(val);
    return JSON.stringify([lat, lng]);
  },
  fromDriver: (val) => {
    if (typeof val !== "string") {
      throw new Error(`Invalid SQLite geometry value: ${String(val)}`);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(val);
    } catch {
      throw new Error(`Malformed SQLite geometry JSON: ${val}`);
    }
    const { lat, lng } = assertValidPoint(parsed as LatLng);
    return [lat, lng];
  },
});

export const multipointGeometry = customType<{ data: MultiPoint; driverData: string }>({
  dataType: () => "text",
  toDriver: (val) => {
    const pts = assertValidMultiPoint(val);
    return JSON.stringify(pts.map(({ lat, lng }) => [lat, lng]));
  },
  fromDriver: (val) => {
    if (typeof val !== "string") {
      throw new Error(`Invalid SQLite multipoint value: ${String(val)}`);
    }
    let parsed: unknown;
    try {
      parsed = JSON.parse(val);
    } catch {
      throw new Error(`Malformed SQLite multipoint JSON: ${val}`);
    }
    return assertValidMultiPoint(parsed as MultiPoint).map(({ lat, lng }) => [lat, lng] as LatLng);
  },
});

// --- SQL Helpers ---

export const geometrySql: GeometrySqlHelper<AnySQLiteColumn> = {
  lat: (column) => sql<number>`CAST(json_extract(${column}, '$[0]') AS REAL)`,
  lng: (column) => sql<number>`CAST(json_extract(${column}, '$[1]') AS REAL)`,

  validCheck: (columnName) => {
    const col = sql.raw(columnName);
    return sql`(
      json_valid(${col})
      AND json_type(${col}) = 'array'
      AND json_array_length(${col}) = 2
      AND json_type(${col}, '$[0]') IN ('integer', 'real')
      AND json_type(${col}, '$[1]') IN ('integer', 'real')
      AND json_extract(${col}, '$[0]') BETWEEN -90 AND 90
      AND json_extract(${col}, '$[1]') BETWEEN -180 AND 180
    )`;
  },

  containsWithin: (column, startTuple, endTuple) => {
    const { minLat, maxLat, minLng, maxLng } = normalizeBounds(startTuple, endTuple);
    return sql`(
      json_extract(${column}, '$[0]') >= ${minLat}
      AND json_extract(${column}, '$[0]') <= ${maxLat}
      AND json_extract(${column}, '$[1]') >= ${minLng}
      AND json_extract(${column}, '$[1]') <= ${maxLng}
    )`;
  },

  isWithin: (column, rangeInMeters, tupleToCheck) => {
    const { lat, lng } = assertValidPoint(tupleToCheck);
    const radius = assertValidRadius(rangeInMeters);
    const box = radiusToBoundingBox(tupleToCheck, radius);
    const latExpr = sql`json_extract(${column}, '$[0]')`;
    const lngExpr = sql`json_extract(${column}, '$[1]')`;

    return sql`(
      ${latExpr} BETWEEN ${box.minLat} AND ${box.maxLat}
      AND ${lngExpr} BETWEEN ${box.minLng} AND ${box.maxLng}
      AND ${haversineSql(latExpr, lngExpr, lat, lng)} <= ${radius}
    )`;
  },

  allInside: (column, centerTuple, rangeInMeters) =>
    geometrySql.isWithin(column, rangeInMeters, centerTuple),

  distanceMeters: (column, target) => {
    const { lat, lng } = assertValidPoint(target);
    return haversineSql(
      sql`json_extract(${column}, '$[0]')`,
      sql`json_extract(${column}, '$[1]')`,
      lat,
      lng,
    );
  },

  orderByNearest: (column, target) => geometrySql.distanceMeters(column, target),

  isExactly: (column, target) => {
    const { lat, lng } = assertValidPoint(target);
    return sql`(
      json_extract(${column}, '$[0]') = ${lat}
      AND json_extract(${column}, '$[1]') = ${lng}
    )`;
  },
};

export const multipointSql: MultiPointSqlHelper<AnySQLiteColumn> = {
  validCheck: (columnName) => {
    const col = sql.raw(columnName);
    return sql`(
      json_valid(${col})
      AND json_type(${col}) = 'array'
      AND json_array_length(${col}) > 0
    )`;
  },

  pointCount: (column) => sql<number>`json_array_length(${column})`,

  centroidLat: (column) =>
    sql<number>`(SELECT AVG(json_extract(pt.value, '$[0]')) FROM json_each(${column}) AS pt)`,

  centroidLng: (column) =>
    sql<number>`(SELECT AVG(json_extract(pt.value, '$[1]')) FROM json_each(${column}) AS pt)`,

  containsWithin: (column, startTuple, endTuple) => {
    const { minLat, maxLat, minLng, maxLng } = normalizeBounds(startTuple, endTuple);
    return sql`(
      json_array_length(${column}) > 0
      AND NOT EXISTS (
        SELECT 1 FROM json_each(${column}) AS pt
        WHERE json_extract(pt.value, '$[0]') < ${minLat}
           OR json_extract(pt.value, '$[0]') > ${maxLat}
           OR json_extract(pt.value, '$[1]') < ${minLng}
           OR json_extract(pt.value, '$[1]') > ${maxLng}
      )
    )`;
  },

  isWithin: (column, rangeInMeters, tupleToCheck) => {
    const { lat, lng } = assertValidPoint(tupleToCheck);
    const radius = assertValidRadius(rangeInMeters);
    const box = radiusToBoundingBox(tupleToCheck, radius);
    const ptLat = sql`json_extract(pt.value, '$[0]')`;
    const ptLng = sql`json_extract(pt.value, '$[1]')`;

    return sql`EXISTS (
      SELECT 1 FROM json_each(${column}) AS pt
      WHERE ${ptLat} BETWEEN ${box.minLat} AND ${box.maxLat}
        AND ${ptLng} BETWEEN ${box.minLng} AND ${box.maxLng}
        AND ${haversineSql(ptLat, ptLng, lat, lng)} <= ${radius}
    )`;
  },

  allInside: (column, centerTuple, rangeInMeters) => {
    const { lat, lng } = assertValidPoint(centerTuple);
    const radius = assertValidRadius(rangeInMeters);
    const box = radiusToBoundingBox(centerTuple, radius);
    const ptLat = sql`json_extract(pt.value, '$[0]')`;
    const ptLng = sql`json_extract(pt.value, '$[1]')`;

    return sql`(
      json_array_length(${column}) > 0
      AND NOT EXISTS (
        SELECT 1 FROM json_each(${column}) AS pt
        WHERE NOT (
          ${ptLat} BETWEEN ${box.minLat} AND ${box.maxLat}
          AND ${ptLng} BETWEEN ${box.minLng} AND ${box.maxLng}
          AND ${haversineSql(ptLat, ptLng, lat, lng)} <= ${radius}
        )
      )
    )`;
  },

  minDistanceMeters: (column, target) => {
    const { lat, lng } = assertValidPoint(target);
    return sql<number>`(
      SELECT MIN(${haversineSql(
        sql`json_extract(pt.value, '$[0]')`,
        sql`json_extract(pt.value, '$[1]')`,
        lat,
        lng,
      )})
      FROM json_each(${column}) AS pt
    )`;
  },

  orderByNearest: (column, target) => multipointSql.minDistanceMeters(column, target),
};
