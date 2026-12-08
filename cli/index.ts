#!/usr/bin/env bun

import cac from "cac";
import { spawnSync } from "node:child_process";
import path from "node:path";
import { z } from "zod";
import { bridgeConfigSchema, getBridgeConfigFromFile, toJsonSchema, validateEnv } from "./config";
import { type Dialect, exportOrm, possibleDialects } from "./exporter";

const cliOptionsSchema = z
  .object({
    command: z.enum([...possibleDialects, "init", "generate"] as const),
    rootDir: z.string().default(process.cwd()),
    outDir: z.string().default("./orm"),
    configPath: z.string().default("./drizzle-bridge.config.json"),
  })
  .transform(async (data, ctx) => {
    const bridgeConfigPath = path.join(data.rootDir, data.configPath);
    let dialect: Dialect;

    if (data.command === "pg" || data.command === "sqlite") {
      dialect = data.command;
    } else {
      dialect = await autoDetectDialect();
    }

    const bridgeConfig = await getBridgeConfigFromFile(bridgeConfigPath);

    return {
      ...data,
      dialect,
      bridgeConfigPath,
      bridgeConfig,
    };
  });

type CliOptions = z.infer<typeof cliOptionsSchema>;

const cli = cac("db-bridge");

cli
  .command("<dialect>", `Database dialect (${possibleDialects.join(" | ")})`)
  .option("--root-dir <path>", "Project root directory", {
    default: process.cwd(),
  })
  .option("--out-dir <path>", "Output directory relative to root-dir", {
    default: "./orm",
  })
  .option("--config-path <path>", "Path to config file", {
    default: "./drizzle-bridge.config.json",
  })
  .example("  bun db-bridge sqlite")
  .example("  bun db-bridge pg --root-dir ./src --out-dir ./orm")
  .action(async (dialect, rawOptions) => {
    const parsed = await cliOptionsSchema.safeParseAsync({ command: dialect, ...rawOptions });
    if (!parsed.success) {
      console.error("Invalid CLI arguments:\n", z.prettifyError(parsed.error));
      process.exit(1);
    }

    if (parsed.data.command === "init") {
      await init(parsed.data);
      return;
    }

    if (parsed.data.command === "generate") {
      await generate(parsed.data);
      return;
    }

    await exportOrm(parsed.data);
  });

try {
  cli.help();
  cli.parse();
} catch (err) {
  console.error("Error:", err);
  cli.outputHelp();
  process.exit(1);
}

async function writeJsonFile(filePath: string, content: string): Promise<void> {
  const file = Bun.file(filePath);

  const json = JSON.stringify(JSON.parse(content), null, 2);
  await Bun.write(filePath, json);
}

async function init(options: CliOptions): Promise<never> {
  console.log("Initializing bridge config...");
  const defaultConfig = bridgeConfigSchema.parse({
    schemaImportPath: "./database/tables/index.ts",
  });

  const finalConfig = {
    $schema: "./node_modules/drizzle-bridge/bridge-config.schema.json",
    ...defaultConfig,
  };

  await writeJsonFile(
    path.join(import.meta.dir, "../bridge-config.schema.json"),
    toJsonSchema(bridgeConfigSchema),
  );

  const filePath = path.join(options.rootDir, options.configPath);
  await writeJsonFile(filePath, JSON.stringify(finalConfig, null, 2));
  console.log(`Bridge config created at: ${filePath}`);

  autoGenerate(options);
  process.exit(0);
}

function autoDetectDialect(): Dialect {
  const env = validateEnv();
  const dialect: Dialect | undefined = env.USE_DB;
  if (!dialect) {
    console.warn(
      "No dialect specified. Defaulting to 'sqlite' for development. Use --dialect or set USE_DB in .env to specify.",
    );
    return env.NODE_ENV === "development" ? "sqlite" : "pg";
  }
  console.log(`Auto-detected dialect: ${dialect}`);
  return dialect;
}

async function autoGenerate(options: CliOptions): Promise<void> {
  const dialect = await autoDetectDialect();

  const bridgeConfig = await getBridgeConfigFromFile(
    path.join(options.rootDir, options.configPath),
  );
  await exportOrm({ ...options, dialect, bridgeConfig });
}

async function useReverseDialect(cliOptions: CliOptions, dialect: Dialect): Promise<void> {
  const reverseDialect = dialect === "pg" ? "sqlite" : "pg";
  await exportOrm({ ...cliOptions, dialect: reverseDialect });
}
async function generate(options: CliOptions): Promise<void> {
  const mainDialect = options.dialect;

  await useReverseDialect(options, mainDialect);
  await generateMigrations(options);
  await exportOrm({ ...options, dialect: mainDialect });
  await generateMigrations(options);
}

async function generateMigrations(options: CliOptions): Promise<void> {
  const result = await spawnSync("bunx", ["drizzle-kit", "generate"], {
    stdio: "inherit",
    cwd: options.rootDir,
  });

  if (result.status !== 0) {
    console.error("Failed to generate migrations:", result.stderr?.toString());
    process.exit(result.status ?? 1);
  }
}
