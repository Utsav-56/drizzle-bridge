import { Database } from "bun:sqlite";
import { afterAll, beforeAll, describe, expect, test } from "bun:test";
import { generateSQLiteDrizzleJson, generateSQLiteMigration } from "drizzle-kit/api";
import { eq } from "drizzle-orm";
import { drizzle } from "drizzle-orm/bun-sqlite";
import * as pgCore from "../src/core/pg";
import {
  arrayContained,
  arrayContains,
  arrayOverlaps,
  bigint,
  boolean,
  doublePrecision,
  ilike,
  integer,
  isPg,
  isSqlite,
  jsonb,
  notIlike,
  pgEnum,
  pgTable,
  text,
  timestamp,
  uuid,
  varchar,
} from "../src/core/sqlite";

const weekDayEnum = pgEnum("week_days", [
  "monday",
  "tuesday",
  "wednesday",
  "thursday",
  "friday",
  "saturday",
  "sunday",
] as const);

const itemsTable = pgTable("bridge_items", {
  id: integer("id").primaryKey(),
  label: text("label"),
  days: weekDayEnum("days").array().default(["monday", "wednesday", "friday"]).notNull(),
  backupDays: weekDayEnum("backup_days").array(7),
  tags: text("tags").array(),
  codes: varchar("codes", { length: 16 }).array(4),
  scores: integer("scores").array(),
  weights: doublePrecision("weights").array(),
  flags: boolean("flags").array(),
  bigNums: bigint("big_nums", { mode: "bigint" }).array(),
  numBigs: bigint("num_bigs", { mode: "number" }).array(),
  refIds: uuid("ref_ids").array(),
  timestamps: timestamp("timestamps").array(),
  payloads: jsonb("payloads").array(),
});

describe("drizzle-bridge core: .array(), array operators, and ilike/notIlike", () => {
  let sqliteClient: Database;
  let db: ReturnType<typeof drizzle>;

  beforeAll(async () => {
    sqliteClient = new Database(":memory:");
    db = drizzle(sqliteClient);

    const prev = await generateSQLiteDrizzleJson({});
    const curr = await generateSQLiteDrizzleJson({ itemsTable });
    const statements = await generateSQLiteMigration(prev, curr);
    for (const stmt of statements) {
      sqliteClient.run(stmt);
    }
  });

  afterAll(() => {
    sqliteClient.close();
  });

  test("exports matching parity flags and operators across pg and sqlite cores", () => {
    expect(isSqlite).toBe(true);
    expect(isPg).toBe(false);
    expect(pgCore.isSqlite).toBe(false);
    expect(pgCore.isPg).toBe(true);

    expect(typeof pgCore.arrayContains).toBe("function");
    expect(typeof pgCore.arrayContained).toBe("function");
    expect(typeof pgCore.arrayOverlaps).toBe("function");
    expect(typeof pgCore.ilike).toBe("function");
    expect(typeof pgCore.notIlike).toBe("function");
  });

  test("round-trips arrays across all column types including defaults, Date[], and bigint[]", async () => {
    const d1 = new Date("2026-01-15T08:30:00.123Z");
    const d2 = new Date("2026-06-20T19:45:12.456Z");
    const largeA = 9007199254740993n;
    const largeB = 12345678901234567890123456789n;

    await db.insert(itemsTable).values({
      id: 1,
      label: "Morning Routine",
      backupDays: ["saturday", "sunday"],
      tags: ["urgent", "daily"],
      codes: ["A1", "B2"],
      scores: [1, 2, 3],
      weights: [1.5, 2.25],
      flags: [true, false],
      bigNums: [largeA, largeB],
      numBigs: [10, 20],
      refIds: ["01955555-0000-7000-8000-000000000001"],
      timestamps: [d1, d2],
      payloads: [{ dose: 1 }, { dose: 2 }],
    });

    const [row] = await db.select().from(itemsTable).where(eq(itemsTable.id, 1));
    expect(row).toBeDefined();
    expect(row!.days).toEqual(["monday", "wednesday", "friday"]);
    expect(row!.backupDays).toEqual(["saturday", "sunday"]);
    expect(row!.tags).toEqual(["urgent", "daily"]);
    expect(row!.codes).toEqual(["A1", "B2"]);
    expect(row!.scores).toEqual([1, 2, 3]);
    expect(row!.weights).toEqual([1.5, 2.25]);
    expect(row!.flags).toEqual([true, false]);
    expect(row!.bigNums).toEqual([largeA, largeB]);
    expect(row!.numBigs).toEqual([10, 20]);
    expect(row!.refIds).toEqual(["01955555-0000-7000-8000-000000000001"]);
    expect(row!.timestamps![0]).toBeInstanceOf(Date);
    expect(row!.timestamps![0]!.toISOString()).toBe(d1.toISOString());
    expect(row!.timestamps![1]!.toISOString()).toBe(d2.toISOString());
    expect(row!.payloads).toEqual([{ dose: 1 }, { dose: 2 }]);
  });

  test("validates pgEnum array elements at runtime on write and read", async () => {
    await expect(
      (async () => {
        await db.insert(itemsTable).values({
          id: 99,
          days: ["monday", "funday" as "monday"],
        });
      })(),
    ).rejects.toThrow(/Invalid enum value/);

    sqliteClient.run(`INSERT INTO bridge_items (id, days) VALUES (100, '["monday","invalid_day"]')`);
    await expect(
      (async () => {
        await db.select().from(itemsTable).where(eq(itemsTable.id, 100));
      })(),
    ).rejects.toThrow(/Invalid enum value/);

    sqliteClient.run(`DELETE FROM bridge_items WHERE id = 100`);
  });

  test("arrayContains, arrayContained, and arrayOverlaps match PostgreSQL semantics", async () => {
    await db.insert(itemsTable).values([
      {
        id: 2,
        label: "Evening Dose",
        days: ["tuesday", "thursday"],
        backupDays: ["tuesday"],
        scores: [1, 10],
        flags: [true],
        tags: ["1", "evening"],
        bigNums: [9007199254740993n],
        timestamps: [new Date("2026-01-15T08:30:00.123Z")],
      },
      {
        id: 3,
        label: "Empty Days",
        days: [],
        backupDays: null,
        scores: [],
        flags: [false],
      },
      {
        id: 4,
        label: null,
        days: ["monday", "tuesday"],
        backupDays: ["monday", "tuesday", "wednesday"],
      },
    ]);

    const hasMon = await db
      .select({ id: itemsTable.id })
      .from(itemsTable)
      .where(arrayContains(itemsTable.days, ["monday"]));
    expect(hasMon.map((r) => r.id).sort()).toEqual([1, 4]);

    const hasDate = await db
      .select({ id: itemsTable.id })
      .from(itemsTable)
      .where(arrayContains(itemsTable.timestamps, [new Date("2026-01-15T08:30:00.123Z")]));
    expect(hasDate.map((r) => r.id).sort()).toEqual([1, 2]);

    const hasBigInt = await db
      .select({ id: itemsTable.id })
      .from(itemsTable)
      .where(arrayContains(itemsTable.bigNums, [9007199254740993n]));
    expect(hasBigInt.map((r) => r.id).sort()).toEqual([1, 2]);

    const contained = await db
      .select({ id: itemsTable.id })
      .from(itemsTable)
      .where(arrayContained(itemsTable.days, ["monday", "tuesday", "thursday"]));
    expect(contained.map((r) => r.id).sort()).toEqual([2, 3, 4]);

    const overlaps = await db
      .select({ id: itemsTable.id })
      .from(itemsTable)
      .where(arrayOverlaps(itemsTable.days, ["thursday", "wednesday"]));
    expect(overlaps.map((r) => r.id).sort()).toEqual([1, 2]);

    const colContainsCol = await db
      .select({ id: itemsTable.id })
      .from(itemsTable)
      .where(arrayContains(itemsTable.days, itemsTable.backupDays));
    expect(colContainsCol.map((r) => r.id)).toEqual([2]);

    expect(() => arrayContains(itemsTable.days, [])).toThrow(
      "arrayContains requires at least one value",
    );
    expect(() => arrayContained(itemsTable.days, [])).toThrow(
      "arrayContained requires at least one value",
    );
    expect(() => arrayOverlaps(itemsTable.days, [])).toThrow(
      "arrayOverlaps requires at least one value",
    );
  });

  test("ilike and notIlike match case-insensitively on SQLite and exclude NULLs", async () => {
    const morningRows = await db
      .select({ id: itemsTable.id })
      .from(itemsTable)
      .where(ilike(itemsTable.label, "%MORNING%"));
    expect(morningRows.map((r) => r.id)).toEqual([1]);

    const nonMorningRows = await db
      .select({ id: itemsTable.id })
      .from(itemsTable)
      .where(notIlike(itemsTable.label, "%MORNING%"));
    expect(nonMorningRows.map((r) => r.id).sort()).toEqual([2, 3]);
  });
});
