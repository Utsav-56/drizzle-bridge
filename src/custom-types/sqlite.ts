import { sql } from "drizzle-orm";
import { customType, type AnySQLiteColumn } from "drizzle-orm/sqlite-core";
import { assertValidRange, toUtcIso, type TstzRange, type TstzRangeSqlHelper } from "./contract";

export * from "../geometry-types";
export * from "./contract";

const SQLITE_ISO_GLOB =
  "[0-9][0-9][0-9][0-9]-[0-9][0-9]-[0-9][0-9]T[0-9][0-9]:[0-9][0-9]:[0-9][0-9].[0-9][0-9][0-9]Z";

export const tstzrange = customType<{ data: TstzRange; driverData: string }>({
  dataType: () => "text",
  toDriver: (val) => {
    const { startISO, endISO } = assertValidRange(val);
    return JSON.stringify([startISO, endISO]);
  },
  fromDriver: (val) => {
    if (typeof val !== "string") {
      throw new Error(`Invalid SQLite tstzrange value: ${String(val)}`);
    }

    let parsed: unknown;
    try {
      parsed = JSON.parse(val);
    } catch {
      throw new Error(`Malformed SQLite tstzrange JSON: ${val}`);
    }

    if (
      !Array.isArray(parsed) ||
      parsed.length !== 2 ||
      typeof parsed[0] !== "string" ||
      typeof parsed[1] !== "string"
    ) {
      throw new Error(`Malformed SQLite tstzrange JSON: ${val}`);
    }

    const start = new Date(parsed[0]);
    const end = new Date(parsed[1]);
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
      throw new Error(`Unparseable date in SQLite tstzrange: ${val}`);
    }
    return { start, end };
  },
});

export const tstzRangeSql: TstzRangeSqlHelper<AnySQLiteColumn> = {
  lowerRaw: (columnName) => sql`json_extract(${sql.raw(columnName)}, '$[0]')`,
  upperRaw: (columnName) => sql`json_extract(${sql.raw(columnName)}, '$[1]')`,

  durationDaysRaw: (columnName) => {
    const col = sql.raw(columnName);
    return sql`CAST(julianday(json_extract(${col}, '$[1]')) - julianday(json_extract(${col}, '$[0]')) AS INTEGER)`;
  },

  validBoundsCheck: (columnName) => {
    const col = sql.raw(columnName);
    return sql`(
      json_valid(${col})
      AND json_type(${col}) = 'array'
      AND json_array_length(${col}) = 2
      AND json_type(${col}, '$[0]') = 'text'
      AND json_type(${col}, '$[1]') = 'text'
      AND json_extract(${col}, '$[0]') GLOB ${SQLITE_ISO_GLOB}
      AND json_extract(${col}, '$[1]') GLOB ${SQLITE_ISO_GLOB}
      AND json_extract(${col}, '$[0]') < json_extract(${col}, '$[1]')
    )`;
  },

  contains: (column, date) => {
    const iso = toUtcIso(date);
    return sql`(json_extract(${column}, '$[0]') <= ${iso} AND ${iso} < json_extract(${column}, '$[1]'))`;
  },

  overlaps: (column, start, end) => {
    const { startISO, endISO } = assertValidRange({ start, end });
    return sql`(json_extract(${column}, '$[0]') < ${endISO} AND ${startISO} < json_extract(${column}, '$[1]'))`;
  },

  startsBefore: (column, date) => {
    const iso = toUtcIso(date);
    return sql`json_extract(${column}, '$[0]') < ${iso}`;
  },

  startsAfter: (column, date) => {
    const iso = toUtcIso(date);
    return sql`json_extract(${column}, '$[0]') > ${iso}`;
  },

  endsBefore: (column, date) => {
    const iso = toUtcIso(date);
    return sql`json_extract(${column}, '$[1]') < ${iso}`;
  },

  endsAfter: (column, date) => {
    const iso = toUtcIso(date);
    return sql`json_extract(${column}, '$[1]') > ${iso}`;
  },

  isExactly: (column, range) => {
    const { startISO, endISO } = assertValidRange(range);
    // Compare extracted bounds rather than raw JSON strings to ignore whitespace differences
    return sql`(json_extract(${column}, '$[0]') = ${startISO} AND json_extract(${column}, '$[1]') = ${endISO})`;
  },

  isInRange: (column, date) => {
    const iso = toUtcIso(date);
    return sql`(json_extract(${column}, '$[0]') <= ${iso} AND ${iso} <= json_extract(${column}, '$[1]'))`;
  },
};
