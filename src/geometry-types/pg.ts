import { sql } from "drizzle-orm";
import { customType, type AnyPgColumn } from "drizzle-orm/pg-core";
import {
  assertValidMultiPoint,
  assertValidPoint,
  assertValidRadius,
  normalizeBounds,
  type GeometrySqlHelper,
  type LatLng,
  type MultiPoint,
  type MultiPointSqlHelper,
} from "./contract";

export * from "./contract";

// --- Zero-dependency PostGIS EWKB hex parser ---

const WKB_SRID_FLAG = 0x20000000;
const WKB_Z_FLAG = 0x80000000;
const WKB_M_FLAG = 0x40000000;

function hexToBytes(hex: string): Uint8Array {
  const clean = hex.startsWith("\\x") ? hex.slice(2) : hex;
  const bytes = new Uint8Array(clean.length / 2);
  for (let i = 0; i < bytes.length; i++) {
    bytes[i] = parseInt(clean.slice(i * 2, i * 2 + 2), 16);
  }
  return bytes;
}

function readWkbPoint(view: DataView, offset: number): { point: LatLng; nextOffset: number } {
  const littleEndian = view.getUint8(offset) === 1;
  offset += 1;

  const rawType = view.getUint32(offset, littleEndian);
  offset += 4;

  const baseType = rawType & 0xff;
  if (baseType !== 1) {
    throw new Error(`Expected WKB Point (1), got type ${baseType}`);
  }
  if (rawType & WKB_SRID_FLAG) offset += 4;

  const lng = view.getFloat64(offset, littleEndian);
  const lat = view.getFloat64(offset + 8, littleEndian);
  offset += 16;

  if (rawType & WKB_Z_FLAG) offset += 8;
  if (rawType & WKB_M_FLAG) offset += 8;

  return { point: [lat, lng], nextOffset: offset };
}

function parsePgPoint(val: string): LatLng {
  // Handle WKT/EWKT fallback: "SRID=4326;POINT(85.323952 27.727076)"
  const wktMatch = val.match(/POINT\s*\(\s*([-\d.eE+]+)\s+([-\d.eE+]+)\s*\)/i);
  if (wktMatch) {
    return [Number(wktMatch[2]), Number(wktMatch[1])];
  }

  const bytes = hexToBytes(val);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  return readWkbPoint(view, 0).point;
}

function parsePgMultiPoint(val: string): MultiPoint {
  // Handle WKT/EWKT fallback
  if (/MULTIPOINT/i.test(val)) {
    const inner = val.slice(val.indexOf("(") + 1, val.lastIndexOf(")"));
    return inner.split(",").map((segment) => {
      const [lng, lat] = segment.replace(/[()]/g, "").trim().split(/\s+/).map(Number);
      return [lat, lng] as LatLng;
    });
  }

  const bytes = hexToBytes(val);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  let offset = 0;

  const littleEndian = view.getUint8(offset) === 1;
  offset += 1;

  const rawType = view.getUint32(offset, littleEndian);
  offset += 4;

  const baseType = rawType & 0xff;
  if (baseType !== 4) {
    throw new Error(`Expected WKB MultiPoint (4), got type ${baseType}`);
  }
  if (rawType & WKB_SRID_FLAG) offset += 4;

  const count = view.getUint32(offset, littleEndian);
  offset += 4;

  const points: LatLng[] = [];
  for (let i = 0; i < count; i++) {
    const res = readWkbPoint(view, offset);
    points.push(res.point);
    offset = res.nextOffset;
  }
  return points;
}

const makePgPoint = (tuple: LatLng) => {
  const { lat, lng } = assertValidPoint(tuple);
  return sql`ST_SetSRID(ST_MakePoint(${lng}, ${lat}), 4326)`;
};

// --- Custom Column Types ---

export const geometry = customType<{ data: LatLng; driverData: string }>({
  dataType: () => "geometry(Point, 4326)",
  toDriver: (val) => {
    const { lat, lng } = assertValidPoint(val);
    return `SRID=4326;POINT(${lng} ${lat})`;
  },
  fromDriver: (val) => {
    if (typeof val !== "string") {
      throw new Error(`Invalid PG geometry value: ${String(val)}`);
    }
    return parsePgPoint(val);
  },
});

export const multipointGeometry = customType<{ data: MultiPoint; driverData: string }>({
  dataType: () => "geometry(MultiPoint, 4326)",
  toDriver: (val) => {
    const pts = assertValidMultiPoint(val);
    const body = pts.map(({ lat, lng }) => `(${lng} ${lat})`).join(", ");
    return `SRID=4326;MULTIPOINT(${body})`;
  },
  fromDriver: (val) => {
    if (typeof val !== "string") {
      throw new Error(`Invalid PG multipoint value: ${String(val)}`);
    }
    return parsePgMultiPoint(val);
  },
});

// --- SQL Helpers ---

export const geometrySql: GeometrySqlHelper<AnyPgColumn> = {
  lat: (column) => sql<number>`ST_Y(${column})`,
  lng: (column) => sql<number>`ST_X(${column})`,

  validCheck: (columnName) => {
    const col = sql.raw(columnName);
    return sql`(
      ST_IsValid(${col})
      AND ST_SRID(${col}) = 4326
      AND GeometryType(${col}) = 'POINT'
      AND ST_Y(${col}) BETWEEN -90 AND 90
      AND ST_X(${col}) BETWEEN -180 AND 180
    )`;
  },

  containsWithin: (column, startTuple, endTuple) => {
    const { minLat, maxLat, minLng, maxLng } = normalizeBounds(startTuple, endTuple);
    // ST_Covers includes boundary points (matches SQLite >= / <=) and uses GiST index
    return sql`ST_Covers(ST_MakeEnvelope(${minLng}, ${minLat}, ${maxLng}, ${maxLat}, 4326), ${column})`;
  },

  isWithin: (column, rangeInMeters, tupleToCheck) => {
    const radius = assertValidRadius(rangeInMeters);
    const target = makePgPoint(tupleToCheck);
    return sql`ST_DWithin(${column}::geography, ${target}::geography, ${radius})`;
  },

  allInside: (column, centerTuple, rangeInMeters) =>
    geometrySql.isWithin(column, rangeInMeters, centerTuple),

  distanceMeters: (column, target) => {
    const pt = makePgPoint(target);
    return sql<number>`ST_Distance(${column}::geography, ${pt}::geography)`;
  },

  orderByNearest: (column, target) => {
    const pt = makePgPoint(target);
    return sql`${column} <-> ${pt}`;
  },

  isExactly: (column, target) => {
    const pt = makePgPoint(target);
    return sql`ST_Equals(${column}, ${pt})`;
  },
};

export const multipointSql: MultiPointSqlHelper<AnyPgColumn> = {
  validCheck: (columnName) => {
    const col = sql.raw(columnName);
    return sql`(
      ST_IsValid(${col})
      AND ST_SRID(${col}) = 4326
      AND GeometryType(${col}) = 'MULTIPOINT'
      AND NOT ST_IsEmpty(${col})
    )`;
  },

  pointCount: (column) => sql<number>`ST_NumGeometries(${column})`,
  centroidLat: (column) => sql<number>`ST_Y(ST_Centroid(${column}))`,
  centroidLng: (column) => sql<number>`ST_X(ST_Centroid(${column}))`,

  containsWithin: (column, startTuple, endTuple) => {
    const { minLat, maxLat, minLng, maxLng } = normalizeBounds(startTuple, endTuple);
    return sql`ST_Covers(ST_MakeEnvelope(${minLng}, ${minLat}, ${maxLng}, ${maxLat}, 4326), ${column})`;
  },

  isWithin: (column, rangeInMeters, tupleToCheck) => {
    const radius = assertValidRadius(rangeInMeters);
    const target = makePgPoint(tupleToCheck);
    return sql`ST_DWithin(${column}::geography, ${target}::geography, ${radius})`;
  },

  allInside: (column, centerTuple, rangeInMeters) => {
    const radius = assertValidRadius(rangeInMeters);
    const target = makePgPoint(centerTuple);
    // ST_MaxDistance does not accept geography in all PostGIS versions; ST_DumpPoints is exact in meters
    return sql`(
      NOT ST_IsEmpty(${column})
      AND NOT EXISTS (
        SELECT 1 FROM ST_DumpPoints(${column}) AS dp
        WHERE NOT ST_DWithin(dp.geom::geography, ${target}::geography, ${radius})
      )
    )`;
  },

  minDistanceMeters: (column, target) => {
    const pt = makePgPoint(target);
    return sql<number>`ST_Distance(${column}::geography, ${pt}::geography)`;
  },

  orderByNearest: (column, target) => {
    const pt = makePgPoint(target);
    return sql`${column} <-> ${pt}`;
  },
};
