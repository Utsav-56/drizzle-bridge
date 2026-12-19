export { arrayContained, arrayContains, arrayOverlaps, ilike, notIlike } from "drizzle-orm";
export * from "drizzle-orm/pg-core";

import { type SQL, ilike } from "drizzle-orm";
import type { PgDatabase, PgTimestampConfig } from "drizzle-orm/pg-core";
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

export function getBaseColumns() {
  return {
    ...getTimeStampColumns(),
    id: uuid("id").defaultRandom().primaryKey(),
  };
}
