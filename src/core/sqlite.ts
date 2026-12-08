import { type HasDefault, type HasRuntimeDefault, type SQL, type Writable, sql } from "drizzle-orm";
import type {
  PgNumericConfig,
  PgTextConfig,
  PgVarcharConfig,
  Precision,
  TimeConfig,
} from "drizzle-orm/pg-core";
import * as sqlite from "drizzle-orm/sqlite-core";
import {
  type SQLiteTextBuilderInitial,
  type SQLiteTimestampBuilderInitial,
  IndexBuilder,
  IndexBuilderOn,
} from "drizzle-orm/sqlite-core";

// ============================================================================
// Re-export SQLite-core primitives that have no pg-core naming conflict.
// Everything overridden below is intentionally excluded from this list to
// avoid ambiguous re-export errors from TypeScript.
// ============================================================================
export {
  // utility types
  type AnySQLiteTable,
  type SQLiteColumn,
  type SQLiteColumnBuilder,
  type SQLiteTable,
  type SQLiteView,
  // column builders not overridden below
  blob,
  // constraints / indexes
  check,
  customType,
  foreignKey,
  // index, use the adapter instead
  primaryKey,
  // structural
  sqliteTable,
  sqliteTableCreator,
  sqliteView,
  unique,
} from "drizzle-orm/sqlite-core";

// ============================================================================
// 1. TABLE & STRUCTURAL ALIASES (pg-core names → sqlite-core equivalents)
// ============================================================================
export const pgTable = sqlite.sqliteTable;
export const pgTableCreator = sqlite.sqliteTableCreator;
export const pgView = sqlite.sqliteView;

/**
 * Polyfill for `pgSchema("auth")`.
 * SQLite has no native schemas; we emulate them by prefixing table names.
 */
export function pgSchema(schemaName: string) {
  return {
    table: sqlite.sqliteTableCreator((name) => `${schemaName}_${name}`),
    view: sqlite.sqliteView,
  };
}

// ============================================================================
// 2. INTERNAL ARGUMENT PARSER
//    Supports both the pg-core overloads:
//      col("name", config)  →  { name: "name", config }
//      col(config)          →  { name: undefined, config }
//      col("name")          →  { name: "name", config: undefined }
// ============================================================================
function resolveArgs<TConfig extends object>(
  a?: string | TConfig,
  b?: TConfig,
): { name?: string; config?: TConfig } {
  if (typeof a === "string") {
    return { name: a, config: b };
  }
  return { name: undefined, config: a };
}

// ============================================================================
// 3. BOOLEAN
// ============================================================================
export function boolean(name?: string) {
  return name ? sqlite.integer(name, { mode: "boolean" }) : sqlite.integer({ mode: "boolean" });
}

// ============================================================================
// 4. INTEGERS & SERIALS
// ============================================================================
export function integer(name?: string) {
  return name ? sqlite.integer(name, { mode: "number" }) : sqlite.integer({ mode: "number" });
}
export const smallint = integer;

/**
 * Maps to a plain SQLite integer.
 * Chain `.primaryKey()` for auto-increment behaviour to match PG's
 * `serial("id").primaryKey()` pattern.
 */
export function serial(name?: string) {
  return name ? sqlite.integer(name, { mode: "number" }) : sqlite.integer({ mode: "number" });
}
export const smallserial = serial;
export const bigserial = serial;

// ============================================================================
// 5. BIGINT
// ============================================================================
export function bigint(
  a?: string | { mode: "number" | "bigint" },
  b?: { mode: "number" | "bigint" },
) {
  const { name, config } = resolveArgs(a, b);
  if (config?.mode === "bigint") {
    return name ? sqlite.blob(name, { mode: "bigint" }) : sqlite.blob({ mode: "bigint" });
  }
  return name ? sqlite.integer(name, { mode: "number" }) : sqlite.integer({ mode: "number" });
}

// ============================================================================
// 6. FLOAT / REAL
// ============================================================================
export function real(name?: string) {
  return name ? sqlite.real(name) : sqlite.real();
}
/** Alias: PostgreSQL `double precision` → SQLite `real` */
export const doublePrecision = real;

// ============================================================================
// 7. NUMERIC / DECIMAL
//    SQLite stores numeric as text (same default behaviour as Drizzle PG).
//    `precision` and `scale` from PgNumericConfig have no SQLite equivalent
//    and are intentionally ignored.
// ============================================================================
export function numeric(a?: string | PgNumericConfig, b?: PgNumericConfig) {
  const { name } = resolveArgs(a, b);
  return name ? sqlite.numeric(name) : sqlite.numeric();
}
export const decimal = numeric;

// ============================================================================
// 8. STRINGS: VARCHAR & CHAR
// ============================================================================
export function varchar<
  U extends string,
  T extends Readonly<[U, ...U[]]>,
  L extends number | undefined = undefined,
>(a?: string | PgVarcharConfig<T | Writable<T>, L>, b?: PgVarcharConfig<T | Writable<T>, L>) {
  const { name, config } = resolveArgs(a, b);
  // Build opts defensively — only include defined keys to avoid confusing
  // drizzle-orm's internal type narrowing with explicit `undefined` values.
  const opts: sqlite.SQLiteTextConfig<"text", Writable<T>, L> = {};
  if (config?.enum !== undefined) opts.enum = config.enum as Writable<T>;
  if (config?.length !== undefined) opts.length = config.length;
  return name ? sqlite.text(name, opts) : sqlite.text(opts);
}
export const char = varchar;

// ============================================================================
// 9. TEXT
// ============================================================================
export function text<U extends string, T extends Readonly<[U, ...U[]]>>(
  a?: string | PgTextConfig<T | Writable<T>>,
  b?: PgTextConfig<T | Writable<T>>,
) {
  const { name, config } = resolveArgs(a, b);
  const opts: sqlite.SQLiteTextConfig<"text", Writable<T>> = {};
  if (config?.enum !== undefined) opts.enum = config.enum as Writable<T>;
  return name ? sqlite.text(name, opts) : sqlite.text(opts);
}

// ============================================================================
// 10. ENUM
//     Polyfills `pgEnum("role", ["admin", "user"])` → callable column builder
//     that also exposes `.enumValues` (identical to PG behaviour).
// ============================================================================
export function pgEnum<U extends string, T extends Readonly<[U, ...U[]]>>(
  enumName: string,
  values: T | Writable<T>,
) {
  const opts = { enum: values as Writable<T> };
  const enumFn = (name?: string) => (name ? sqlite.text(name, opts) : sqlite.text(opts));

  return Object.assign(enumFn, {
    enumName,
    enumValues: values as Writable<T>,
  });
}

// ============================================================================
// 11. UUID
//     PG's `uuid().defaultRandom()` calls `gen_random_uuid()` in SQL.
//     We polyfill it via Bun's native `Bun.randomUUIDv7()` JS default fn.
//
//     Type strategy:
//       - Use the drizzle-exported `SQLiteTextBuilderInitial` (a concrete named
//         type, safe to reference) rather than `ReturnType<typeof sqlite.text<"">>`
//         which fails because `sqlite.text` is overloaded and cannot take a
//         type-argument in `typeof` position.
//       - `.defaultRandom()` mirrors what `$defaultFn` returns:
//         `HasRuntimeDefault<HasDefault<Base>>`.
// ============================================================================
type TextBase = SQLiteTextBuilderInitial<"", [string, ...string[]], undefined>;
type TextBuilderWithDefaultRandom = TextBase & {
  defaultRandom: () => HasRuntimeDefault<HasDefault<TextBase>>;
};

export function uuid(name?: string): TextBuilderWithDefaultRandom {
  const builder = (name ? sqlite.text(name) : sqlite.text()) as TextBuilderWithDefaultRandom;
  builder.defaultRandom = () => builder.$defaultFn(() => Bun.randomUUIDv7());
  return builder;
}

// ============================================================================
// 12. JSON & JSONB
//     SQLite stores JSON as text; mode:"json" makes Drizzle auto-serialise.
// ============================================================================
export function json(name?: string) {
  return name ? sqlite.text(name, { mode: "json" }) : sqlite.text({ mode: "json" });
}
/** Alias: PostgreSQL `jsonb` → SQLite `text` with mode:"json" */
export const jsonb = json;

// ============================================================================
// 13. TIMESTAMPS
//     PG's `timestamp` has two modes: "date" (JS Date) and "string" (ISO str).
//     We preserve both on SQLite:
//       • mode:"date"   → integer column (timestamp_ms, stored as ms since epoch)
//       • mode:"string" → text column   (stored as ISO-8601 string)
//
//     `.defaultNow()` is polyfilled with a JS-side `$defaultFn` so millisecond
//     precision works on SQLite (which has no `now()` with ms resolution).
//     The SQLiteTimestampBuilderInitial already declares `.defaultNow()` natively
//     (it returns `HasDefault<this>`), so our augmented type is compatible.
//
//     `precision` and `withTimezone` from PgTimestampConfig are silently ignored
//     — SQLite has no native support for either.
// ============================================================================
type TimestampBase = SQLiteTimestampBuilderInitial<"">;
type TimestampBuilderWithDefaultNow = TimestampBase & {
  defaultNow: () => HasRuntimeDefault<HasDefault<TimestampBase>>;
};

type TextBuilderWithDefaultNow = TextBase & {
  defaultNow: () => HasRuntimeDefault<HasDefault<TextBase>>;
};

// export function timestamp<TMode extends "date" | "string" = "date">(
//   a?: string | PgTimestampConfig<TMode>,
//   b?: PgTimestampConfig<TMode>,
// ): TMode extends "string" ? TextBuilderWithDefaultNow : TimestampBuilderWithDefaultNow {
//   const { name, config } = resolveArgs(a, b);

//   if (config?.mode === "string") {
//     const builder = (name ? sqlite.text(name) : sqlite.text()) as TextBuilderWithDefaultNow;
//     builder.defaultNow = () => builder.$defaultFn(() => new Date().toISOString());
//     return builder as TMode extends "string"
//       ? TextBuilderWithDefaultNow
//       : TimestampBuilderWithDefaultNow;
//   }

//   const builder = (
//     name ? sqlite.integer(name, { mode: "timestamp_ms" }) : sqlite.integer({ mode: "timestamp_ms" })
//   ) as TimestampBuilderWithDefaultNow;
//   builder.defaultNow = () => builder.$defaultFn(() => new Date());
//   return builder as TMode extends "string"
//     ? TextBuilderWithDefaultNow
//     : TimestampBuilderWithDefaultNow;
// }

// ============================================================================
// 14. DATE
//     PG's `date` has two modes: "date" (JS Date) and "string" (YYYY-MM-DD).
//     mode:"date" → timestamp integer path; mode:"string" → plain text column.
// ============================================================================
// export function date<TMode extends "date" | "string" = "string">(
//   a?: string | PgDateConfig<TMode>,
//   b?: PgDateConfig<TMode>,
// ) {
//   const { name, config } = resolveArgs(a, b);
//   if (config?.mode === "date") {
//     return timestamp(name, { mode: "date" });
//   }
//   return name ? sqlite.text(name) : sqlite.text();
// }

// ============================================================================
// 15. TIME
//     SQLite has no native TIME type; store as text (HH:MM:SS).
//     `precision` and `withTimezone` from TimeConfig are silently ignored.
// ============================================================================
export function time(a?: string | TimeConfig, b?: TimeConfig) {
  const { name } = resolveArgs(a, b);
  return name ? sqlite.text(name) : sqlite.text();
}

import {
  type IndexColumn,
  type IndexConfig,
  type SQLiteTable,
  Index,
} from "drizzle-orm/sqlite-core";

type PgIndexMethod =
  | "btree"
  | "hash"
  | "gist"
  | "spgist"
  | "gin"
  | "brin"
  | "hnsw"
  | "ivfflat"
  | (string & {});

export interface PgCompatibleIndexBuilder extends IndexBuilder {
  concurrently(): this;
  with(obj: Record<string, unknown>): this;
}

/**
 * Real SQLite index builder (is(x, IndexBuilder) === true).
 * Used for .on() / .onOnly() so standard indexes still migrate in SQLite.
 */
class AdapterIndexBuilder extends IndexBuilder implements PgCompatibleIndexBuilder {
  concurrently(): this {
    return this;
  }

  with(_obj: Record<string, unknown>): this {
    return this;
  }
}

/**
 * Structural IndexBuilder that does NOT extend IndexBuilder or set entityKind.
 * Type-checks as SQLiteTableExtraConfigValue, but getTableConfig() and
 * drizzle-kit ignore it completely during SQLite migrations.
 */
class NoopIndexBuilder implements PgCompatibleIndexBuilder {
  declare _: { brand: "SQLiteIndexBuilder" };
  config: IndexConfig;

  constructor(name: string, unique: boolean) {
    this.config = { name, columns: [], unique, where: undefined };
  }

  where(_condition: SQL): this {
    return this;
  }

  concurrently(): this {
    return this;
  }

  with(_obj: Record<string, unknown>): this {
    return this;
  }

  build(table: SQLiteTable): Index {
    return new Index(this.config, table);
  }
}

class AdapterIndexBuilderOn extends IndexBuilderOn {
  private readonly _name: string;
  private readonly _unique: boolean;

  constructor(name: string, unique: boolean) {
    super(name, unique);
    this._name = name;
    this._unique = unique;
  }

  override on(...columns: [IndexColumn, ...IndexColumn[]]): PgCompatibleIndexBuilder {
    return new AdapterIndexBuilder(this._name, columns, this._unique);
  }

  onOnly(...columns: [IndexColumn, ...IndexColumn[]]): PgCompatibleIndexBuilder {
    return this.on(...columns);
  }

  using(
    _method: PgIndexMethod,
    ..._columns: [IndexColumn, ...IndexColumn[]]
  ): PgCompatibleIndexBuilder {
    return new NoopIndexBuilder(this._name, this._unique);
  }
}

export function index(name: string): AdapterIndexBuilderOn {
  return new AdapterIndexBuilderOn(name, false);
}

export function uniqueIndex(name: string): AdapterIndexBuilderOn {
  return new AdapterIndexBuilderOn(name, true);
}

export function cleanSearchQuery(query?: string): string | undefined {
  const cleaned = query?.trim().toLowerCase().replace(/\s+/g, " ");
  if (!cleaned) return undefined;
  return `%${cleaned}%`;
}

export function cleanIlike(column: sqlite.AnySQLiteColumn, query?: string): SQL | undefined {
  const pattern = cleanSearchQuery(query);
  if (!pattern) return undefined;
  return sql`lower(${column}) LIKE ${pattern}`;
}

// SQLite expression that produces an exact ISO-8601 UTC string: "2026-12-08T04:01:00.123Z"
export const sqliteUtcNow = sql`(strftime('%Y-%m-%dT%H:%M:%fZ', 'now'))`;

const baseTimestamp = sqlite.customType<{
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

export function timestamp<TName extends string>(
  name: TName,
  config?: {
    precision?: Precision;
    withTimezone?: boolean;
  },
) {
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
