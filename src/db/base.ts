import { existsSync } from "node:fs";
import path from "node:path";

export type DbDialect = "pg" | "sqlite";

export type DbInitConfig = {
  /**
   * Custom database URL/path. Falls back to `process.env.DATABASE_URL`.
   * @throws Error if neither `dbUrl` nor `DATABASE_URL` is provided.
   */
  dbUrl?: string;
  /**
   * Path to the Drizzle migrations folder. Falls back to `process.env.MIGRATIONS_FOLDER`.
   * Only required when `shouldRunMigrations` is `true` (or `migrate({ force: true })` is called).
   *
   * Resolution checks the root folder first, then the dialect subfolder (e.g. `.drizzle/pg`),
   * validating the presence of `meta/_journal.json`.
   */
  migrationFolder?: string;
  /**
   * Whether `init()` should execute migrations automatically.
   * @default false
   */
  shouldRunMigrations?: boolean;
};

type DrizzleDatabaseLike = {
  transaction: (...args: any[]) => any;
};

export abstract class Db<
  TSchema extends Record<string, unknown>,
  TClient,
  TDatabase extends DrizzleDatabaseLike,
  TConfig extends DbInitConfig = DbInitConfig,
> {
  public abstract readonly dialect: DbDialect;
  public readonly schema: TSchema;

  protected readonly dbUrl: string;
  protected readonly config: Readonly<TConfig>;
  protected abstract readonly _client: TClient;
  protected abstract readonly _db: TDatabase;

  constructor(schema: TSchema, config: TConfig = {} as TConfig) {
    const databaseUrl = config.dbUrl ?? process.env.DATABASE_URL;
    if (!databaseUrl) {
      throw new Error(
        "DATABASE_URL is not set in environment variables and no dbUrl was provided in config",
      );
    }

    this.schema = schema;
    this.dbUrl = databaseUrl;
    this.config = Object.freeze({ ...config });
  }

  public get db(): TDatabase {
    return this._db;
  }

  public get client(): TClient {
    return this._client;
  }

  /**
   * Full startup lifecycle: verify connection -> dialect setup -> optional migrations -> post-migration hooks.
   */
  public async init(): Promise<this> {
    await this.verifyDbConnection();
    await this.onInit();
    await this.migrate();
    await this.afterMigrate();
    return this;
  }

  public async migrate(options?: { force?: boolean; migrationFolder?: string }): Promise<void> {
    const shouldRun = options?.force ?? this.config.shouldRunMigrations ?? false;
    if (!shouldRun) {
      console.log(`[${this.dialect}] Skipping migrations (shouldRunMigrations is false)`);
      return;
    }

    const migrationFolder =
      options?.migrationFolder ?? this.config.migrationFolder ?? process.env.MIGRATIONS_FOLDER;
    if (!migrationFolder) {
      throw new Error(
        `[${this.dialect}] MIGRATIONS_FOLDER is not set and no migrationFolder was provided in config`,
      );
    }

    await this.migrateImpl(migrationFolder);
  }

  /** Verifies database connectivity; throws on failure. */
  public abstract verifyDbConnection(): void | Promise<void>;

  /** Closes the underlying driver/pool cleanly. */
  public abstract close(): void | Promise<void>;

  protected abstract migrateImpl(migrationFolder: string): Promise<void>;

  /** Optional dialect hook executed during `init()` before migrations. */
  protected onInit(): void | Promise<void> {}

  /** Optional dialect hook executed during `init()` after migrations. */
  protected afterMigrate(): void | Promise<void> {}

  isValidMigrationsFolder(folderPath: string): boolean {
    const metaFolder = path.join(folderPath, "meta");
    // Note: Drizzle uses a single underscore for _journal.json
    const journalFile = path.join(metaFolder, "_journal.json");

    return existsSync(metaFolder) && existsSync(journalFile);
  }

  findMigrationsFolder(migrationFolder: string): string {
    const dialect = this.dialect;
    // Check if the root folder itself exists
    if (!existsSync(migrationFolder)) {
      throw new Error(`Migrations root folder not found at: "${migrationFolder}"`);
    }

    // Check if the root folder is directly a valid migrations folder
    if (this.isValidMigrationsFolder(migrationFolder)) {
      return migrationFolder;
    }

    // Otherwise, check the dialect subfolder (e.g., ".drizzle_unseen/sqlite")
    const dialectFolder = path.join(migrationFolder, dialect);
    if (this.isValidMigrationsFolder(dialectFolder)) {
      return dialectFolder;
    }

    // Neither location had the required "meta/_journal.json" structure
    throw new Error(
      `Invalid migrations structure. Checked "${migrationFolder}" and "${dialectFolder}", ` +
        `but neither contains "meta/_journal.json".`,
    );
  }
}

// oxlint-disable-next-line typescript/no-explicit-any
type AnyDb = Db<any, any, any, any>;

// oxlint-disable-next-line typescript/no-explicit-any
export type DbInstance<T extends AnyDb> = T["db"];

type TransactionCallback<T extends AnyDb> = Parameters<DbInstance<T>["transaction"]>[0];

// oxlint-disable-next-line typescript/no-explicit-any
export type DbTransaction<T extends AnyDb> =
  TransactionCallback<T> extends (...args: infer Args) => unknown ? Args[0] : never;
