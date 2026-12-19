import { sql } from "drizzle-orm";
import { customType, type AnyPgColumn } from "drizzle-orm/pg-core";
import { assertValidRange, toUtcIso, type TstzRange, type TstzRangeSqlHelper } from "./contract";

export * from "../geometry-types";
export * from "./contract";

function parsePgTimestamp(raw: string): Date {
  // PG emits "2026-12-07 13:22:00.123456+00" — normalize space & short offset for all JS runtimes
  const normalized = raw
    .trim()
    .replace(/^"|"$/g, "")
    .replace(" ", "T")
    .replace(/([+-]\d{2})$/, "$1:00");
  const date = new Date(normalized);
  if (Number.isNaN(date.getTime())) {
    throw new Error(`Unparseable PG timestamp in tstzrange: ${raw}`);
  }
  return date;
}

export const tstzrange = customType<{ data: TstzRange; driverData: string }>({
  dataType: () => "tstzrange",
  toDriver: (val) => {
    const { startISO, endISO } = assertValidRange(val);
    return `["${startISO}","${endISO}")`;
  },
  fromDriver: (val) => {
    if (typeof val !== "string" || val === "empty") {
      throw new Error(`Invalid PG tstzrange value from DB: ${String(val)}`);
    }
    // PG does not canonicalize continuous ranges; reject non-[) bounds explicitly
    if (!val.startsWith("[") || !val.endsWith(")")) {
      throw new Error(`Non-canonical PG tstzrange bounds (expected '[)'): ${val}`);
    }

    const parts = val.slice(1, -1).split(",");
    if (parts.length !== 2 || !parts[0] || !parts[1]) {
      throw new Error(`Infinite or missing bounds in PG tstzrange: ${val}`);
    }

    const start = parsePgTimestamp(parts[0]);
    const end = parsePgTimestamp(parts[1]);
    return { start, end };
  },
});

export const tstzRangeSql: TstzRangeSqlHelper<AnyPgColumn> = {
  lowerRaw: (columnName) => sql`lower(${sql.raw(columnName)})`,
  upperRaw: (columnName) => sql`upper(${sql.raw(columnName)})`,

  durationDaysRaw: (columnName) => {
    const col = sql.raw(columnName);
    return sql`TRUNC(EXTRACT(EPOCH FROM (upper(${col}) - lower(${col}))) / 86400)::integer`;
  },

  validBoundsCheck: (columnName) => {
    const col = sql.raw(columnName);
    return sql`(
      NOT isempty(${col})
      AND NOT lower_inf(${col})
      AND NOT upper_inf(${col})
      AND lower_inc(${col})
      AND NOT upper_inc(${col})
    )`;
  },

  contains: (column, date) => {
    const iso = toUtcIso(date);
    return sql`${column} @> ${iso}::timestamptz`;
  },

  overlaps: (column, start, end) => {
    const { startISO, endISO } = assertValidRange({ start, end });
    return sql`${column} && tstzrange(${startISO}::timestamptz, ${endISO}::timestamptz, '[)')`;
  },

  startsBefore: (column, date) => {
    const iso = toUtcIso(date);
    return sql`lower(${column}) < ${iso}::timestamptz`;
  },

  startsAfter: (column, date) => {
    const iso = toUtcIso(date);
    return sql`lower(${column}) > ${iso}::timestamptz`;
  },

  endsBefore: (column, date) => {
    const iso = toUtcIso(date);
    return sql`upper(${column}) < ${iso}::timestamptz`;
  },

  endsAfter: (column, date) => {
    const iso = toUtcIso(date);
    return sql`upper(${column}) > ${iso}::timestamptz`;
  },

  isExactly: (column, range) => {
    const { startISO, endISO } = assertValidRange(range);
    return sql`${column} = tstzrange(${startISO}::timestamptz, ${endISO}::timestamptz, '[)')`;
  },

  isInRange: (column, date) => {
    const iso = toUtcIso(date);
    // Cannot use @> here because stored ranges are half-open [start, end)
    return sql`(lower(${column}) <= ${iso}::timestamptz AND ${iso}::timestamptz <= upper(${column}))`;
  },
};
