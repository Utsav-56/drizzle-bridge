import * as pgSchema from "@database/tables/pg";
import * as sqliteSchema from "@database/tables/sqlite";

import { PgDb, type PgDbTransaction } from "./pg";
import { SqliteDb, type SqliteDbTransaction } from "./sqlite";
import type { DbTransaction } from "./base";

// PostgreSQL
export const pgClient = new PgDb(pgSchema, { shouldRunMigrations: true });
await pgClient.init(); // or: const pgClient = await PgDb.create(pgSchema, { shouldRunMigrations: true });

export const pgDb = pgClient.db; // BunSQLDatabase<typeof pgSchema> & { $client: SQL }

// SQLite
export const sqliteClient = new SqliteDb(sqliteSchema, {
  shouldRunMigrations: true,
});
await sqliteClient.init();

export const sqliteDb = sqliteClient.db; // BunSQLiteDatabase<typeof sqliteSchema> & { $client: Database }
type PgTransaction = PgDbTransaction<typeof pgClient>;
type SqliteTransaction = SqliteDbTransaction<typeof sqliteClient>;
