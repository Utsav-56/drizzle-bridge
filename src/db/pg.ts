import { migrateAll } from "@src/migrations/sqlite";
import { SQL } from "bun";
import { type BunSQLDatabase, drizzle } from "drizzle-orm/bun-sql";
import { Db, type DbInitConfig, type DbInstance, type DbTransaction } from "./base";

export type PgDbInitConfig = DbInitConfig & {
  pool?: {
    prepare?: boolean;
    max?: number;
    idleTimeout?: number;
  };
};

export type PgDrizzleDb<TSchema extends Record<string, unknown>> = BunSQLDatabase<TSchema> & {
  $client: SQL;
};

export class PgDb<TSchema extends Record<string, unknown>> extends Db<
  TSchema,
  SQL,
  PgDrizzleDb<TSchema>,
  PgDbInitConfig
> {
  public readonly dialect = "pg" as const;
  protected readonly _client: SQL;
  protected readonly _db: PgDrizzleDb<TSchema>;

  constructor(schema: TSchema, config?: PgDbInitConfig) {
    super(schema, config);

    this._client = new SQL(this.dbUrl, {
      prepare: config?.pool?.prepare ?? true,
      max: config?.pool?.max ?? 25,
      // Prevents firewalls/cloud providers from killing idle connections forcefully
      idleTimeout: config?.pool?.idleTimeout ?? 30,
    });

    this._db = drizzle(this._client, { schema });
  }

  public static async create<TSchema extends Record<string, unknown>>(
    schema: TSchema,
    config?: PgDbInitConfig,
  ): Promise<PgDb<TSchema>> {
    return new PgDb(schema, config).init();
  }

  public async verifyDbConnection(): Promise<void> {
    try {
      await this._client`SELECT 1`;
      console.log("[pg] Database connection successful");
    } catch (error) {
      console.error("[pg] Database connection failed:", error);
      throw error;
    }
  }

  public async close(): Promise<void> {
    await this._client.close();
  }

  protected async migrateImpl(migrationFolder: string): Promise<void> {
    await migrateAll({
      dbUrl: this.dbUrl,
      migrationFolder,
      client: this._client,
    });
  }
}

export type PgDbInstance<T extends PgDb<any>> = DbInstance<T>;
export type PgDbTransaction<T extends PgDb<any>> = DbTransaction<T>;

export type MigrationConfig = {
  dbUrl?: string;
  migrationFolder?: string;
  client?: SQL;
};
