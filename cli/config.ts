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

export function validateBridgeConfig(config: unknown): BridgeConfig {
  const result = bridgeConfigSchema.safeParse(config);
  if (!result.success) {
    throw new Error(`Invalid bridge config: ${result.error.message}`);
  }
  return result.data;
}

// type TsconfigShape = {
//   compilerOptions?: {
//     baseUrl?: string;
//     paths?: Record<string, string[]>;
//     [key: string]: unknown;
//   };
//   [key: string]: unknown;
// };

export const tsconfigSchema = z
  .object({
    compilerOptions: z
      .object({
        baseUrl: z.string().optional(),
        paths: z.record(z.string(), z.array(z.string())).optional(),
      })
      .optional(),
  })
  .strict();

export type TsconfigShape = z.infer<typeof tsconfigSchema>;

export function validateTsconfig(rawText: string): TsconfigShape {
  const parsedJsonC = parse(rawText); // always parse json c or else the zod will crash

  const result = tsconfigSchema.safeParse(parsedJsonC);
  if (!result.success) {
    throw new Error(`Invalid tsconfig: ${result.error.message}`);
  }
  return result.data;
}
