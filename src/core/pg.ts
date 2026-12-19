export { arrayContained, arrayContains, arrayOverlaps, ilike, notIlike } from "drizzle-orm";
export * from "drizzle-orm/pg-core";

import { type SQL, ilike } from "drizzle-orm";
import type { AnyPgTable, PgDatabase, PgTimestampConfig } from "drizzle-orm/pg-core";
import { type AnyPgColumn, timestamp as pgTimestamp, uuid } from "drizzle-orm/pg-core";

// if this core file is in use then it is auto false
export const isSqlite = false;
export const isPg = true;

export type TstzRange = {
  start: Date;
  end: Date;
};

export function assertValidRange(val: TstzRange): {
  startISO: string;
  endISO: string;
} {
  const startMs = val.start?.getTime();
  const endMs = val.end?.getTime();

  if (!Number.isFinite(startMs) || !Number.isFinite(endMs)) {
    throw new Error("Invalid Date in TstzRange");
  }
  if (startMs >= endMs) {
    throw new Error(
      `Invalid TstzRange: start (${val.start.toISOString()}) must be before end (${val.end.toISOString()})`,
    );
  }

  return {
    startISO: val.start.toISOString(),
    endISO: val.end.toISOString(),
  };
}

export function cleanSearchQuery(query?: string): string | undefined {
  const cleaned = query?.trim().toLowerCase().replace(/\s+/g, " ");
  if (!cleaned) return undefined;
  return `%${cleaned}%`;
}

export function cleanIlike(column: AnyPgColumn, query?: string): SQL | undefined {
  const pattern = cleanSearchQuery(query);
  if (!pattern) return undefined;
  return ilike(column, pattern);
}

export function timestamp<TName extends string>(name: TName, config?: PgTimestampConfig<"string">) {
  const column = pgTimestamp(name, {
    withTimezone: config?.withTimezone ?? true,
  });
  return column;
}

export function getTimeStampColumns() {
  return {
    createdAt: timestamp("created_at", {
      withTimezone: true,
    })
      .defaultNow()
      .notNull(),
    updatedAt: timestamp("updated_at")
      .defaultNow()
      .$onUpdate(() => new Date())
      .notNull(),
  };
}

export type AnyPgDb = PgDatabase<any, any>;

/**
 * The helper method to reduce the number of code,
 *
 * ### WHy use method ?
 * - Drizzle attaches metadata in the columns object
 * - so if, we use as const or top level object it is evaluated once and same idx, and constraints is attached to all columns
 * - the issue in that is, that same spread in multiple table it will error epsecially in unique constraints in some dialects
 *
 * ## The solution
 * - always and always use method for the columns that you want to add in multiple tables
 *
 * @returns the base column that every db tables has
 */
export function getBaseColumns() {
  return {
    ...getTimeStampColumns(),
    id: uuid("id").defaultRandom().primaryKey(),
  };
}

export type AnyColumn = AnyPgColumn;
export type AnyTable = AnyPgTable;
