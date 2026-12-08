import { customType } from "drizzle-orm/sqlite-core";

import { sql } from "drizzle-orm";

// SQLite expression that produces an exact ISO-8601 UTC string: "2026-12-08T04:01:00.123Z"
export const sqliteUtcNow = sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`;

const baseTimestamp = customType<{
  data: Date;
  driverData: string;
  config: { withTimezone?: boolean };
}>({
  dataType() {
    return "text";
  },
  // JS Date -> SQLite UTC String
  toDriver(value: Date | string): string {
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) {
      throw new Error(`Invalid Date passed to timestamp column: ${value}`);
    }
    return date.toISOString();
  },
  // SQLite UTC String -> JS Date
  fromDriver(value: string): Date {
    // Safeguard: If a raw SQLite datetime ("YYYY-MM-DD HH:MM:SS") was inserted manually,
    // normalize it to ISO-8601 UTC so JS doesn't parse it in local server time.
    const normalized = value.includes("T") ? value : `${value.replace(" ", "T")}Z`;
    return new Date(normalized);
  },
});

export function timestamp<TName extends string>(name: TName, config?: { withTimezone?: boolean }) {
  const column = baseTimestamp(name, config);

  // Attach .defaultNow() to match PostgreSQL's Drizzle API
  return Object.assign(column, {
    defaultNow() {
      return column.default(sqliteUtcNow);
    },
  });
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
