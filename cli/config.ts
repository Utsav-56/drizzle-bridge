import { parse } from "jsonc-parser";
import { z } from "zod";

export const bridgeConfigSchema = z.object({
  schemaImportPath: z.string().meta({
    description:
      "The import path for the schema file. Keep it relative to the one where tsconfig.json is located, ",
  }),

  schemaImportAlias: z.string().default("@database/tables").meta({
    description:
      "The alias for the schema import path. If not provided, it will default to '@database/tables' will be used, make sure it is part of tsconfig paths or else compile error willl occur.",
  }),

  migrationsFolder: z.string().default(".drizzle_migrations").meta({
    description:
      "The folder where migration files should be kept. Defaults to 'migrations'. (keep it relative, and it will create pg and sqlite subfolders for each database)",
  }),

  prepare: z.boolean().default(true).meta({
    description: "Whether to prepare statements. Defaults to true.",
  }),
  max: z.number().default(25).meta({
    description: "The maximum number of connections in the pool. Defaults to 25.",
  }),
  idleTimeout: z.number().default(30).meta({
    description: "The idle timeout for connections in seconds. Defaults to 30.",
  }),
});

export type BridgeConfig = z.infer<typeof bridgeConfigSchema>;

export function validateBridgeConfig(config: string): BridgeConfig {
  const result = bridgeConfigSchema.safeParse(parse(config));
  if (!result.success) {
    throw new Error(`Invalid bridge config: ${result.error.message}`);
  }
  return result.data;
}

export const tsconfigSchema = z.object({
  compilerOptions: z
    .object({
      baseUrl: z.string().optional(),
      paths: z.record(z.string(), z.array(z.string())).optional(),
    })
    .optional(),
});

export type TsconfigShape = z.infer<typeof tsconfigSchema>;

export const envFileSchema = z.object({
  USE_DB: z.enum(["pg", "sqlite"]).optional(),
  DB_URL: z.string().optional(),
  NODE_ENV: z.enum(["development", "production", "test"]).default("development"),
});

export type EnvFileShape = z.infer<typeof envFileSchema>;

export function validateEnv(): EnvFileShape {
  const envVars = process.env;
  const result = envFileSchema.safeParse(envVars);
  if (!result.success) {
    throw new Error(`Invalid .env : ${result.error.message}`);
  }
  return result.data;
}

export function validateTsconfig(rawText: string): TsconfigShape {
  const parsedJsonC = parse(rawText); // always parse json c or else the zod will crash

  const result = tsconfigSchema.safeParse(parsedJsonC);
  if (!result.success) {
    throw new Error(`Invalid tsconfig: ${result.error.message}`);
  }
  return result.data;
}

export async function writeJsonSchemaForBridgeConfig(path: string): Promise<void> {
  const schema = bridgeConfigSchema.toJSONSchema();
  const content = JSON.stringify(schema, null, 2);
  await Bun.write(path, content);
}

export function toJsonSchema<T extends z.ZodObject>(schema: T): string {
  const jsonSchema = schema.toJSONSchema();
  return JSON.stringify(jsonSchema, null, 2);
}

export async function getBridgeConfigFromFile(filePath: string): Promise<BridgeConfig> {
  const file = Bun.file(filePath);
  if (!(await file.exists())) {
    throw new Error(`Bridge config file not found: ${filePath}`);
  }
  const rawText = await file.text();
  return validateBridgeConfig(rawText);
}
