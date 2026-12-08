import * as pgSchema from "@database/tables/pg";
import * as sqliteSchema from "@database/tables/sqlite";

import { type PgDbTransaction, PgDb } from "./db/pg";
import { type SqliteDbTransaction, SqliteDb } from "./db/sqlite";

// PostgreSQL
export const pgClient = new PgDb(pgSchema, { shouldRunMigrations: true, pool: {} });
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
