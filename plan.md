I am making a custom bridge helpers for the pg and sqlite which are ditto identical for the ts and developer but under the hood uses the specific sql syntax both uses,

for this first i want the tstzrange type, pg has its own tstz range type but sql lacks it,
even pg has its own type drizzle which we use dont have one so we need its custom type

i have made a draft on the custom types but i want much more reliable and clean methods for it,

## Pg draft

```ts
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

    const inner = val.slice(1, -1).replace(/"/g, "");
    const [startStr, endStr] = inner.split(",");
    if (!startStr || !endStr) {
      throw new Error(`Infinite or missing bounds in PG tstzrange: ${val}`);
    }

    const start = new Date(startStr.trim());
    const end = new Date(endStr.trim());
    if (Number.isNaN(start.getTime()) || Number.isNaN(end.getTime())) {
      throw new Error(`Unparseable date in PG tstzrange: ${val}`);
    }
    return { start, end };
  },
});

export const tstzRangeSql = {
  lowerRaw: (columnName: string): SQL => sql`lower(${sql.raw(columnName)})`,
  upperRaw: (columnName: string): SQL => sql`upper(${sql.raw(columnName)})`,

  durationDaysRaw: (columnName: string): SQL =>
    sql`EXTRACT(DAY FROM (upper(${sql.raw(columnName)}) - lower(${sql.raw(columnName)})))::integer`,

  validBoundsCheck: (columnName: string): SQL => {
    const col = sql.raw(columnName);
    return sql`NOT isempty(${col}) AND NOT lower_inf(${col}) AND NOT upper_inf(${col})`;
  },

  contains: (column: AnyPgColumn, date: Date): SQL => {
    const iso = date.toISOString();
    return sql`${column} @> ${iso}::timestamptz`;
  },

  overlaps: (column: AnyPgColumn, start: Date, end: Date): SQL => {
    const startIso = start.toISOString();
    const endIso = end.toISOString();
    return sql`${column} && tstzrange(${startIso}::timestamptz, ${endIso}::timestamptz, '[)')`;
  },
};
```

## Sqlite draft

```ts
export const tstzrange = customType<{ data: TstzRange; driverData: string }>({
  dataType: () => "text",
  toDriver: (val) => {
    const { startISO, endISO } = assertValidRange(val);
    return JSON.stringify([startISO, endISO]);
  },
  fromDriver: (val) => {
    const parsed: unknown = JSON.parse(val);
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

export const tstzRangeSql = {
  lowerRaw: (columnName: string): SQL => sql`json_extract(${sql.raw(columnName)}, '$[0]')`,

  upperRaw: (columnName: string): SQL => sql`json_extract(${sql.raw(columnName)}, '$[1]')`,

  durationDaysRaw: (columnName: string): SQL =>
    sql`CAST(julianday(json_extract(${sql.raw(columnName)}, '$[1]')) - julianday(json_extract(${sql.raw(columnName)}, '$[0]')) AS INTEGER)`,

  validBoundsCheck: (columnName: string): SQL => {
    const col = sql.raw(columnName);
    return sql`(
      json_valid(${col})
      AND json_type(${col}) = 'array'
      AND json_array_length(${col}) = 2
      AND json_type(${col}, '$[0]') = 'text'
      AND json_type(${col}, '$[1]') = 'text'
      AND json_extract(${col}, '$[0]') < json_extract(${col}, '$[1]')
    )`;
  },

  /** Half-open [start, end) containment: start <= date < end */
  contains: (column: AnySQLiteColumn, date: Date): SQL => {
    const iso = date.toISOString();
    return sql`(json_extract(${column}, '$[0]') <= ${iso} AND ${iso} < json_extract(${column}, '$[1]'))`;
  },

  /** Half-open [A, B) overlaps [C, D) iff A < D AND C < B */
  overlaps: (column: AnySQLiteColumn, start: Date, end: Date): SQL => {
    const startIso = start.toISOString();
    const endIso = end.toISOString();
    return sql`(json_extract(${column}, '$[0]') < ${endIso} AND ${startIso} < json_extract(${column}, '$[1]'))`;
  },
};
```

where both are typed as,

```ts
export type TstzRange = {
  start: Date;
  end: Date;
};
```

I want some extra methods along side it, which is reliable for both diaects,

1. startsBefore: (date: Date) : SQL
2. startsAfter: (date: Date): SQL
3. endsBefore: (date: Date): SQL
4. endsAfter: (date: Date): SQL
5. isExactly: (range: TstzRange): SQL
6. isInRange: (date: Date): SQL // checks if the given date is within the range, >=start and <=end

Make sure to be reliable and see for the edge cases in each of the db
