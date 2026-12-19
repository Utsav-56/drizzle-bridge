import { Database } from "bun:sqlite";
import { type BunSQLiteDatabase, drizzle } from "drizzle-orm/bun-sqlite";
import { migrate } from "drizzle-orm/bun-sqlite/migrator";
import path from "node:path";
import { Db, type DbInitConfig, type DbInstance, type DbTransaction } from "./base";

export type SqliteDbInitConfig = DbInitConfig & {
  create?: boolean;
  readonly?: boolean;
};

export type SqliteDrizzleDb<TSchema extends Record<string, unknown>> =
  BunSQLiteDatabase<TSchema> & { $client: Database };

const SQLITE_BASE_PRAGMAS = `
  PRAGMA journal_mode       = WAL;
  PRAGMA synchronous        = NORMAL;
  PRAGMA cache_size         = -16000;
  PRAGMA temp_store         = MEMORY;
  PRAGMA mmap_size          = 134217728;
  PRAGMA busy_timeout       = 5000;
  PRAGMA journal_size_limit = 67108864;
`;

const SQLITE_FK_PRAGMAS = `
  PRAGMA foreign_keys = ON;
  PRAGMA foreign_key_check;
`;

export class SqliteDb<TSchema extends Record<string, unknown>> extends Db<
  TSchema,
  Database,
  SqliteDrizzleDb<TSchema>,
  SqliteDbInitConfig
> {
  public readonly dialect = "sqlite" as const;
  protected readonly _client: Database;
  protected readonly _db: SqliteDrizzleDb<TSchema>;

  constructor(schema: TSchema, config?: SqliteDbInitConfig) {
    super(schema, config);

    const filePath =
      this.dbUrl === ":memory:"
        ? this.dbUrl
        : this.dbUrl.replace(/^(sqlite:\/\/|file:\/\/|file:)/, "");
    this._client = new Database(filePath, {
      create: config?.create ?? true,
      readonly: config?.readonly ?? false,
    });

    this._db = drizzle(this._client, { schema });
  }

  public static async create<TSchema extends Record<string, unknown>>(
    schema: TSchema,
    config?: SqliteDbInitConfig,
  ): Promise<SqliteDb<TSchema>> {
    return new SqliteDb(schema, config).init();
  }

  public verifyDbConnection(): void {
    try {
      this._client.query("SELECT 1").get();
      console.log("[sqlite] Database connection successful");
    } catch (error) {
      console.error("[sqlite] Database connection failed:", error);
      throw error;
    }
  }

  public close(): void {
    this._client.close();
  }

  protected override onInit(): void {
    this._client.run(SQLITE_BASE_PRAGMAS);
  }

  protected override afterMigrate(): void {
    // Re-applied after migrations because Drizzle table-recreate migrations toggle foreign_keys off
    this._client.run(SQLITE_FK_PRAGMAS);
  }

  protected async migrateImpl(migrationFolder: string): Promise<void> {
    const resolvedMigrationsFolder = this.findMigrationsFolder(migrationFolder);
    console.log(`[sqlite] Using migrations folder: ${path.resolve(resolvedMigrationsFolder)}`);

    const start = performance.now();
    try {
      // Disabled during Drizzle table-recreate migrations
      this._client.run("PRAGMA foreign_keys = OFF;");
      migrate(this._db, { migrationsFolder: resolvedMigrationsFolder });
      console.log(
        `[sqlite] All migration steps completed in ${(performance.now() - start).toFixed(2)}ms`,
      );
    } catch (error) {
      console.error("[sqlite] Migration failed:\n", error);
      throw error;
    } finally {
      this._client.run(SQLITE_FK_PRAGMAS);
    }
  }
}

// oxlint-disable-next-line typescript/no-explicit-any
export type SqliteDbInstance<T extends SqliteDb<any>> = DbInstance<T>;
// oxlint-disable-next-line typescript/no-explicit-any
export type SqliteDbTransaction<T extends SqliteDb<any>> = DbTransaction<T>;
