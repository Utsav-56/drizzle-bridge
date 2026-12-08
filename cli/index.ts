#!/usr/bin/env bun

import cac from "cac";
import path from "node:path";
import { z } from "zod";
import { bridgeConfigSchema, validateBridgeConfig } from "./config";
import { exportOrm, possibleDialects } from "./exporter";

const cliOptionsSchema = z.object({
  command: z.enum([...possibleDialects, "init"] as const),
  rootDir: z.string().default(process.cwd()),
  outDir: z.string().default("./orm"),
  configPath: z.string().default("./drizzle-bridge.config.json"),
});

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
    const parsed = cliOptionsSchema.safeParse({ command: dialect, ...rawOptions });
    if (!parsed.success) {
      console.error("Invalid CLI arguments:\n", z.prettifyError(parsed.error));
      process.exit(1);
    }

    if (parsed.data.command === "init") {
      console.log("Initializing bridge config...");
      const defaultConfig = bridgeConfigSchema.parse({
        schemaImportPath: "./database/tables/index.ts",
      });

      const finalConfig = {
        $schema: "./node_modules/drizzle-bridge/bridge-config.schema.json",
        ...defaultConfig,
      };

      Bun.write(
        path.join(import.meta.dir, "../bridge-config.schema.json"),
        JSON.stringify(bridgeConfigSchema.toJSONSchema(), null, 2),
      );

      const filePath = path.join(parsed.data.rootDir, parsed.data.configPath);
      await Bun.write(filePath, JSON.stringify(finalConfig, null, 2));
      console.log(`Bridge config created at: ${filePath}`);
      process.exit(0);
    }

    const configFile = Bun.file(parsed.data.configPath);
    if (!(await configFile.exists())) {
      console.error(`Config file not found: ${parsed.data.configPath}`);
      process.exit(1);
    }

    const bridgeConfig = validateBridgeConfig(await configFile.text());
    await exportOrm({ ...parsed.data, dialect: parsed.data.command, bridgeConfig });
  });

try {
  cli.help();
  cli.parse();
} catch (err) {
  console.error("Error:", err);
  cli.outputHelp();
  process.exit(1);
}
