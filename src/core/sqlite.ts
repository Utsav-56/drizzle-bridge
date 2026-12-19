import {
  type Column,
  type GetColumnData,
  type HasDefault,
  type HasRuntimeDefault,
  type Placeholder,
  type SQL,
  type SQLWrapper,
  type Writable,
  is,
  sql,
} from "drizzle-orm";
import type {
  PgNumericConfig,
  PgTextConfig,
  PgVarcharConfig,
  Precision,
  TimeConfig,
} from "drizzle-orm/pg-core";
import * as sqlite from "drizzle-orm/sqlite-core";
import {
  type IndexColumn,
  type IndexConfig,
  type SQLiteTable,
  type SQLiteTextBuilderInitial,
  type SQLiteTimestampBuilderInitial,
  Index,
  IndexBuilder,
  IndexBuilderOn,
} from "drizzle-orm/sqlite-core";

export const isSqlite = true;
export const isPg = false;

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
// 2.5 ARRAY SUPPORT (PG `.array(size?)` → SQLite JSON text column)
//     PostgreSQL supports `.array(size?)` on every column builder.
//     SQLite has no native array type; we serialize arrays as JSON text with
//     element-aware codecs (e.g., Date <-> ISO-8601 UTC string, bigint <->
//     string, runtime enum validation) and ignore fixed `size` bounds just
//     like PostgreSQL does at runtime.
// ============================================================================
type ArrayElementCodec<TElement> = {
  toElement?: (value: TElement) => unknown;
  fromElement?: (value: unknown) => TElement;
};

export type SQLiteArrayColumnBuilder<TElement> = sqlite.SQLiteCustomColumnBuilder<
  sqlite.ConvertCustomConfig<"", { data: TElement[]; driverData: string }>
>;

export type WithArray<TBuilder, TElement> = TBuilder & {
  array: (size?: number) => SQLiteArrayColumnBuilder<TElement>;
};

function createSqliteArrayColumnBuilder<TElement>(
  name?: string,
  codec?: ArrayElementCodec<TElement>,
): SQLiteArrayColumnBuilder<TElement> {
  const arrayType = sqlite.customType<{ data: TElement[]; driverData: string }>({
    dataType() {
      return "text";
    },
    toDriver(value: TElement[]): string {
      if (!Array.isArray(value)) {
        throw new Error(
          `Expected an array value for array column "${name ?? ""}", received ${typeof value}`,
        );
      }
      const mapped = codec?.toElement ? value.map(codec.toElement) : value;
      return JSON.stringify(mapped);
    },
    fromDriver(value: string): TElement[] {
      let parsed: unknown;
      if (typeof value === "string") {
        try {
          parsed = JSON.parse(value);
        } catch {
          throw new Error(`Malformed JSON array in SQLite column "${name ?? ""}": ${value}`);
        }
      } else {
        parsed = value;
      }

      if (!Array.isArray(parsed)) {
        throw new Error(
          `Expected JSON array in SQLite column "${name ?? ""}", received ${typeof parsed}`,
        );
      }
      return codec?.fromElement ? parsed.map(codec.fromElement) : (parsed as TElement[]);
    },
  });

  return (name ? arrayType(name) : arrayType()) as SQLiteArrayColumnBuilder<TElement>;
}

function attachArray<TBuilder extends object, TElement>(
  builder: TBuilder,
  name?: string,
  codec?: ArrayElementCodec<TElement>,
): WithArray<TBuilder, TElement> {
  return Object.assign(builder, {
    array(_size?: number): SQLiteArrayColumnBuilder<TElement> {
      return createSqliteArrayColumnBuilder<TElement>(name, codec);
    },
  });
}

function createEnumElementCodec<TValue extends string>(
  values: readonly TValue[],
  label: string,
): ArrayElementCodec<TValue> {
  const allowed = new Set<string>(values);
  const validate = (value: unknown): TValue => {
    if (typeof value !== "string" || !allowed.has(value)) {
      throw new Error(
        `Invalid enum value ${JSON.stringify(value)} for "${label}". Expected one of: ${values.join(", ")}`,
      );
    }
    return value as TValue;
  };
  return {
    toElement: validate,
    fromElement: validate,
  };
}

const bigintArrayCodec: ArrayElementCodec<bigint> = {
  toElement(value: bigint): string {
    if (typeof value !== "bigint") {
      throw new Error(`Expected bigint element in bigint[] column, received ${typeof value}`);
    }
    return value.toString();
  },
  fromElement(value: unknown): bigint {
    if (typeof value === "bigint") return value;
    if (typeof value === "string" || typeof value === "number") {
      return BigInt(value);
    }
    throw new Error(`Invalid bigint element in SQLite bigint[] column: ${String(value)}`);
  },
};

const timestampArrayCodec: ArrayElementCodec<Date> = {
  toElement(value: Date | string): string {
    const date = value instanceof Date ? value : new Date(value);
    if (Number.isNaN(date.getTime())) {
      throw new Error(`Invalid Date passed to timestamp[] column: ${String(value)}`);
    }
    return date.toISOString();
  },
  fromElement(value: unknown): Date {
    if (typeof value !== "string") {
      throw new Error(`Invalid timestamp element in SQLite timestamp[] column: ${String(value)}`);
    }
    const normalized = value.includes("T") ? value : `${value.replace(" ", "T")}Z`;
    const date = new Date(normalized);
    if (Number.isNaN(date.getTime())) {
      throw new Error(`Unparseable timestamp element in SQLite timestamp[] column: ${value}`);
    }
    return date;
  },
};

// ============================================================================
// 3. BOOLEAN
// ============================================================================
export function boolean(name?: string) {
  const builder = name
    ? sqlite.integer(name, { mode: "boolean" })
    : sqlite.integer({ mode: "boolean" });
  return attachArray<typeof builder, boolean>(builder, name);
}

// ============================================================================
// 4. INTEGERS & SERIALS
// ============================================================================
export function integer(name?: string) {
  const builder = name
    ? sqlite.integer(name, { mode: "number" })
    : sqlite.integer({ mode: "number" });
  return attachArray<typeof builder, number>(builder, name);
}
export const smallint = integer;

/**
 * Maps to a plain SQLite integer.
 * Chain `.primaryKey()` for auto-increment behaviour to match PG's
 * `serial("id").primaryKey()` pattern.
 */
export function serial(name?: string) {
  const builder = name
    ? sqlite.integer(name, { mode: "number" })
    : sqlite.integer({ mode: "number" });
  return attachArray<typeof builder, number>(builder, name);
}
export const smallserial = serial;
export const bigserial = serial;

// ============================================================================
// 5. BIGINT
// ============================================================================
export function bigint(
  name: string,
  config: { mode: "bigint" },
): WithArray<sqlite.SQLiteBigIntBuilderInitial<"">, bigint>;
export function bigint(config: {
  mode: "bigint";
}): WithArray<sqlite.SQLiteBigIntBuilderInitial<"">, bigint>;
export function bigint(
  name?: string,
  config?: { mode: "number" },
): WithArray<sqlite.SQLiteIntegerBuilderInitial<"">, number>;
export function bigint(config?: {
  mode: "number";
}): WithArray<sqlite.SQLiteIntegerBuilderInitial<"">, number>;
export function bigint(
  a?: string | { mode: "number" | "bigint" },
  b?: { mode: "number" | "bigint" },
) {
  const { name, config } = resolveArgs(a, b);
  if (config?.mode === "bigint") {
    const builder = name ? sqlite.blob(name, { mode: "bigint" }) : sqlite.blob({ mode: "bigint" });
    return attachArray<typeof builder, bigint>(builder, name, bigintArrayCodec);
  }
  const builder = name
    ? sqlite.integer(name, { mode: "number" })
    : sqlite.integer({ mode: "number" });
  return attachArray<typeof builder, number>(builder, name);
}

// ============================================================================
// 6. FLOAT / REAL
// ============================================================================
export function real(name?: string) {
  const builder = name ? sqlite.real(name) : sqlite.real();
  return attachArray<typeof builder, number>(builder, name);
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
  const builder = name ? sqlite.numeric(name) : sqlite.numeric();
  return attachArray<typeof builder, string>(builder, name);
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
  const builder = name ? sqlite.text(name, opts) : sqlite.text(opts);
  const codec = config?.enum
    ? createEnumElementCodec<T[number]>(config.enum as readonly T[number][], name ?? "varchar")
    : undefined;
  return attachArray<typeof builder, T[number]>(builder, name, codec);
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
  const builder = name ? sqlite.text(name, opts) : sqlite.text(opts);
  const codec = config?.enum
    ? createEnumElementCodec<T[number]>(config.enum as readonly T[number][], name ?? "text")
    : undefined;
  return attachArray<typeof builder, T[number]>(builder, name, codec);
}

// ============================================================================
// 10. ENUM
//     Polyfills `pgEnum("role", ["admin", "user"])` → callable column builder
//     that also exposes `.enumValues` and `.array()` (identical to PG behaviour).
// ============================================================================
export function pgEnum<U extends string, T extends Readonly<[U, ...U[]]>>(
  enumName: string,
  values: T | Writable<T>,
) {
  const opts = { enum: values as Writable<T> };
  const codec = createEnumElementCodec<T[number]>(values as readonly T[number][], enumName);
  const enumFn = (name?: string) => {
    const builder = name ? sqlite.text(name, opts) : sqlite.text(opts);
    return attachArray<typeof builder, T[number]>(builder, name, codec);
  };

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
  array: (size?: number) => SQLiteArrayColumnBuilder<string>;
};

export function uuid(name?: string): TextBuilderWithDefaultRandom {
  const builder = (name ? sqlite.text(name) : sqlite.text()) as TextBuilderWithDefaultRandom;
  builder.defaultRandom = () => builder.$defaultFn(() => Bun.randomUUIDv7());
  builder.array = (_size?: number) => createSqliteArrayColumnBuilder<string>(name);
  return builder;
}

// ============================================================================
// 12. JSON & JSONB
//     SQLite stores JSON as text; mode:"json" makes Drizzle auto-serialise.
// ============================================================================
export function json(name?: string) {
  const builder = name ? sqlite.text(name, { mode: "json" }) : sqlite.text({ mode: "json" });
  return attachArray<typeof builder, unknown>(builder, name);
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
  const builder = name ? sqlite.text(name) : sqlite.text();
  return attachArray<typeof builder, string>(builder, name);
}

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

export function ilike(column: Column | SQLWrapper, value: string | SQLWrapper): SQL {
  return sql`lower(${column}) LIKE lower(${value})`;
}

export function notIlike(column: Column | SQLWrapper, value: string | SQLWrapper): SQL {
  return sql`lower(${column}) NOT LIKE lower(${value})`;
}

export function cleanIlike(column: sqlite.AnySQLiteColumn, query?: string): SQL | undefined {
  const pattern = cleanSearchQuery(query);
  if (!pattern) return undefined;
  return sql`lower(${column}) LIKE ${pattern}`;
}

// ============================================================================
// 16. ARRAY QUERY OPERATORS (PG `@>`, `<@`, `&&` → SQLite `json_each`)
//     Matches Drizzle's PostgreSQL signatures and runtime semantics:
//       • Throws on empty JS array (identical to drizzle-orm PG operators)
//       • NULL column or NULL operand evaluates to SQL NULL (falsy in WHERE)
//       • Uses the column's mapToDriverValue when available so Date[] / bigint[]
//         / pgEnum[] serialize identically to stored rows
//       • Compares JSON types + values so `true` never matches `1`, and `1`
//         matches `1.0`
// ============================================================================
function serializeArrayOperand(column: unknown, values: unknown[]): string {
  if (
    column &&
    typeof column === "object" &&
    "mapToDriverValue" in column &&
    typeof (column as { mapToDriverValue?: unknown }).mapToDriverValue === "function"
  ) {
    const mapped = (column as { mapToDriverValue: (v: unknown) => unknown }).mapToDriverValue(
      values,
    );
    if (typeof mapped === "string") {
      return mapped;
    }
  }

  return JSON.stringify(
    values.map((item) => {
      if (item instanceof Date) return item.toISOString();
      if (typeof item === "bigint") return item.toString();
      return item;
    }),
  );
}

function resolveArrayOperand(opName: string, column: unknown, values: unknown): SQL {
  if (Array.isArray(values)) {
    if (values.length === 0) {
      throw new Error(`${opName} requires at least one value`);
    }
    const serialized = serializeArrayOperand(column, values);
    return sql`${serialized}`;
  }
  if (is(values as SQLWrapper, sqlite.SQLiteColumn) || values !== undefined) {
    return sql`${values as SQLWrapper}`;
  }
  return sql`${values}`;
}

export function arrayContains<T>(column: SQL.Aliased<T>, values: T | Placeholder | SQLWrapper): SQL;
export function arrayContains<TColumn extends Column>(
  column: TColumn,
  values: GetColumnData<TColumn, "raw"> | Placeholder | SQLWrapper,
): SQL;
export function arrayContains<T extends SQLWrapper>(
  column: Exclude<T, SQL.Aliased | Column>,
  values: (unknown | Placeholder)[] | SQLWrapper,
): SQL;
export function arrayContains(column: SQLWrapper, values: unknown): SQL {
  const rhs = resolveArrayOperand("arrayContains", column, values);
  return sql`(CASE WHEN ${column} IS NULL OR ${rhs} IS NULL THEN NULL ELSE NOT EXISTS (SELECT 1 FROM json_each(${rhs}) AS _r WHERE NOT EXISTS (SELECT 1 FROM json_each(${column}) AS _c WHERE ((_c.type = _r.type OR (_c.type IN ('integer', 'real') AND _r.type IN ('integer', 'real'))) AND _c.value IS _r.value))) END)`;
}

export function arrayContained<T>(
  column: SQL.Aliased<T>,
  values: T | Placeholder | SQLWrapper,
): SQL;
export function arrayContained<TColumn extends Column>(
  column: TColumn,
  values: GetColumnData<TColumn, "raw"> | Placeholder | SQLWrapper,
): SQL;
export function arrayContained<T extends SQLWrapper>(
  column: Exclude<T, SQL.Aliased | Column>,
  values: (unknown | Placeholder)[] | SQLWrapper,
): SQL;
export function arrayContained(column: SQLWrapper, values: unknown): SQL {
  const rhs = resolveArrayOperand("arrayContained", column, values);
  return sql`(CASE WHEN ${column} IS NULL OR ${rhs} IS NULL THEN NULL ELSE NOT EXISTS (SELECT 1 FROM json_each(${column}) AS _c WHERE NOT EXISTS (SELECT 1 FROM json_each(${rhs}) AS _r WHERE ((_c.type = _r.type OR (_c.type IN ('integer', 'real') AND _r.type IN ('integer', 'real'))) AND _c.value IS _r.value))) END)`;
}

export function arrayOverlaps<T>(column: SQL.Aliased<T>, values: T | Placeholder | SQLWrapper): SQL;
export function arrayOverlaps<TColumn extends Column>(
  column: TColumn,
  values: GetColumnData<TColumn, "raw"> | Placeholder | SQLWrapper,
): SQL;
export function arrayOverlaps<T extends SQLWrapper>(
  column: Exclude<T, SQL.Aliased | Column>,
  values: (unknown | Placeholder)[] | SQLWrapper,
): SQL;
export function arrayOverlaps(column: SQLWrapper, values: unknown): SQL {
  const rhs = resolveArrayOperand("arrayOverlaps", column, values);
  return sql`(CASE WHEN ${column} IS NULL OR ${rhs} IS NULL THEN NULL ELSE EXISTS (SELECT 1 FROM json_each(${column}) AS _c JOIN json_each(${rhs}) AS _r ON ((_c.type = _r.type OR (_c.type IN ('integer', 'real') AND _r.type IN ('integer', 'real'))) AND _c.value IS _r.value)) END)`;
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

  // Attach .defaultNow() and .array() to match PostgreSQL's Drizzle API
  return Object.assign(column, {
    defaultNow() {
      return column.default(sqliteUtcNow);
    },
    array(_size?: number): SQLiteArrayColumnBuilder<Date> {
      return createSqliteArrayColumnBuilder<Date>(name, timestampArrayCodec);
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

/**@abstract Export of any types such as AnyColumn */

export type AnyColumn = sqlite.AnySQLiteColumn;
export type AnyTable = sqlite.AnySQLiteTable;
