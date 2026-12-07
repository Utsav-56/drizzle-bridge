import { type Database as BunSQLite, Database } from "bun:sqlite";
import { existsSync } from "node:fs";
import path from "node:path";

import { drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";

export type MigrationConfig = {
  dbUrl?: string;
  migrationFolder?: string;
  client?: BunSQLite;
};

/**
 * Strip SQLite URI prefixes so `bun:sqlite` receives a plain file path.
 * The special value `:memory:` is passed through untouched.
 */
function normalizeSqlitePath(url: string): string {
  return url === ":memory:" ? url : url.replace(/^(sqlite:\/\/|file:\/\/|file:)/, "");
}

function isValidMigrationsFolder(folderPath: string): boolean {
  const metaFolder = path.join(folderPath, "meta");
  // Note: Drizzle uses a single underscore for _journal.json
  const journalFile = path.join(metaFolder, "_journal.json");

  return existsSync(metaFolder) && existsSync(journalFile);
}

function findMigrationsFolder(migrationFolder: string): string {
  const dialect = "sqlite";
  // Check if the root folder itself exists
  if (!existsSync(migrationFolder)) {
    throw new Error(`Migrations root folder not found at: "${migrationFolder}"`);
  }

  // Check if the root folder is directly a valid migrations folder
  if (isValidMigrationsFolder(migrationFolder)) {
    return migrationFolder;
  }

  // Otherwise, check the dialect subfolder (e.g., ".drizzle_unseen/sqlite")
  const dialectFolder = path.join(migrationFolder, dialect);
  if (isValidMigrationsFolder(dialectFolder)) {
    return dialectFolder;
  }

  // Neither location had the required "meta/_journal.json" structure
  throw new Error(
    `Invalid migrations structure. Checked "${migrationFolder}" and "${dialectFolder}", ` +
      `but neither contains "meta/_journal.json".`,
  );
}
export async function migrateAll({
  dbUrl,
  migrationFolder,
  client,
}: MigrationConfig): Promise<void> {
  const rawFolder = migrationFolder || process.env.MIGRATIONS_FOLDER;

  if (!rawFolder) {
    throw new Error(
      "MIGRATIONS_FOLDER is not set in the environment variables neither explicitly passed as an argument",
    );
  }

  // Resolve the actual dialect folder (e.g., ".drizzle_unseen/sqlite")
  const resolvedMigrationsFolder = findMigrationsFolder(rawFolder);

  const absoluteMigrationFolder = path.resolve(resolvedMigrationsFolder);
  console.log(`Using migrations folder: ${absoluteMigrationFolder}`);

  const url = dbUrl || process.env.DATABASE_URL;
  if (!url) {
    throw new Error("DATABASE_URL is not set.");
  }

  const isExternalClient = Boolean(client);
  if (!client) {
    client = new Database(normalizeSqlitePath(url), { create: true });
  }

  try {
    client.run(`
      PRAGMA journal_mode       = WAL;
      PRAGMA synchronous        = NORMAL;
      PRAGMA foreign_keys       = OFF; -- Disabled during Drizzle table-recreate migrations
      PRAGMA cache_size         = -16000;
      PRAGMA temp_store         = MEMORY;
      PRAGMA mmap_size          = 134217728;
      PRAGMA busy_timeout       = 5000;
      PRAGMA journal_size_limit = 67108864;
    `);

    // Uses the resolved ".drizzle_unseen/sqlite" path
    migrate(drizzle(client), { migrationsFolder: resolvedMigrationsFolder });

    client.run(`
      PRAGMA foreign_keys = ON;
      PRAGMA foreign_key_check;
    `);
  } finally {
    if (!isExternalClient) {
      client.close();
    }
  }
}
