import { existsSync } from "node:fs";
import path from "node:path";

import type { SQL } from "bun"; // 'type' keyword ensures zero runtime footprint
import { drizzle } from "drizzle-orm/bun-sql";
import { migrate } from "drizzle-orm/bun-sql/migrator";

export type MigrationConfig = {
  dbUrl?: string;
  migrationFolder?: string;
  client?: SQL;
};

function isValidMigrationsFolder(folderPath: string): boolean {
  const metaFolder = path.join(folderPath, "meta");
  // Note: Drizzle uses a single underscore for _journal.json
  const journalFile = path.join(metaFolder, "_journal.json");

  return existsSync(metaFolder) && existsSync(journalFile);
}

function findMigrationsFolder(migrationFolder: string): string {
  const dialect = "pg";
  // Check if the root folder itself exists
  if (!existsSync(migrationFolder)) {
    throw new Error(
      `Migrations root folder not found at: "${migrationFolder}"`,
    );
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

  // Single source of truth for the resolved path (e.g., ".drizzle/pg")
  const resolvedMigrationsFolder = findMigrationsFolder(rawFolder);

  const url = dbUrl || process.env.DATABASE_URL;
  if (!url) {
    throw new Error("DATABASE_URL is not set.");
  }

  let isExternalClient = true;
  if (!client) {
    client = new Bun.SQL(url, { max: 1 });
    isExternalClient = false;
  }

  try {
    console.log(
      `Starting migrations from: ${path.resolve(resolvedMigrationsFolder)}`,
    );
    const start = performance.now();

    // await client`CREATE EXTENSION IF NOT EXISTS postgis;`;
    await client`CREATE EXTENSION IF NOT EXISTS btree_gist;`;
    await client`CREATE EXTENSION IF NOT EXISTS "pg_trgm";`;

    // uses the resolved path
    await migrate(drizzle(client), {
      migrationsFolder: resolvedMigrationsFolder,
    });

    console.log(
      `All migration steps completed in ${(performance.now() - start).toFixed(2)}ms`,
    );
  } catch (error) {
    console.error("Migration failed:\n", error);
    throw error;
  } finally {
    if (!isExternalClient) {
      await client.close();
    }
  }
}
