import type { SQL } from "drizzle-orm";

export type TstzRange = {
  start: Date;
  end: Date;
};

export interface TstzRangeSqlHelper<TColumn> {
  lowerRaw(columnName: string): SQL;
  upperRaw(columnName: string): SQL;
  durationDaysRaw(columnName: string): SQL;
  validBoundsCheck(columnName: string): SQL;
  /** Half-open containment: start <= date < end */
  contains(column: TColumn, date: Date): SQL;
  /** Half-open overlap: [A, B) && [C, D) */
  overlaps(column: TColumn, start: Date, end: Date): SQL;
  /** Strict: range.start < date */
  startsBefore(column: TColumn, date: Date): SQL;
  /** Strict: range.start > date */
  startsAfter(column: TColumn, date: Date): SQL;
  /** Strict: range.end < date */
  endsBefore(column: TColumn, date: Date): SQL;
  /** Strict: range.end > date */
  endsAfter(column: TColumn, date: Date): SQL;
  /** Exact match on both bounds: range.start = start AND range.end = end */
  isExactly(column: TColumn, range: TstzRange): SQL;
  /** Closed-interval containment: start <= date <= end */
  isInRange(column: TColumn, date: Date): SQL;
}

const ISO_UTC_MS_RE = /^\d{4}-\d{2}-\d{2}T\d{2}:\d{2}:\d{2}\.\d{3}Z$/;

export function toUtcIso(date: Date, label = "date"): string {
  if (!(date instanceof Date) || Number.isNaN(date.getTime())) {
    throw new Error(`Invalid ${label}: expected a valid Date`);
  }
  const iso = date.toISOString();
  // Years < 0000 or > 9999 emit +/- signed years, breaking SQLite string sorting
  if (!ISO_UTC_MS_RE.test(iso)) {
    throw new Error(`Out-of-range ${label} (must be year 0000-9999): ${iso}`);
  }
  return iso;
}

export function assertValidRange(val: TstzRange): {
  startISO: string;
  endISO: string;
} {
  if (!val || typeof val !== "object") {
    throw new Error("Invalid TstzRange: expected { start, end }");
  }
  const startISO = toUtcIso(val.start, "range.start");
  const endISO = toUtcIso(val.end, "range.end");
  if (val.start.getTime() >= val.end.getTime()) {
    throw new Error(
      `Invalid TstzRange: start (${startISO}) must be strictly before end (${endISO})`,
    );
  }
  return { startISO, endISO };
}
