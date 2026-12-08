#!/usr/bin/env bun

import cac from "cac";
import { z } from "zod";
import { validateBridgeConfig } from "./config";
import { exportOrm, possibleDialects } from "./exporter";

const cliOptionsSchema = z.object({
  dialect: z.enum(possibleDialects),
  rootDir: z.string().default(process.cwd()),
  outDir: z.string().default("./orm"),
  configPath: z.string().default("./drizzle-bridge.config.json"),
});

const cli = cac("db-bridge");

cli
  .command("<dialect>", `Database dialect (${possibleDialects.join(" | ")})`)
  .option("--root-dir <path>", "Project root directory")
  .option("--out-dir <path>", "Output directory relative to root-dir")
  .option("--config-path <path>", "Path to config file")
  .example("  bun db-bridge sqlite")
  .example("  bun db-bridge pg --root-dir ./src --out-dir ./orm")
  .action(async (dialect, rawOptions) => {
    const parsed = cliOptionsSchema.safeParse({ dialect, ...rawOptions });
    if (!parsed.success) {
      console.error("Invalid CLI arguments:\n", z.prettifyError(parsed.error));
      process.exit(1);
    }

    const configFile = Bun.file(parsed.data.configPath);
    if (!(await configFile.exists())) {
      console.error(`Config file not found: ${parsed.data.configPath}`);
      process.exit(1);
    }

    const bridgeConfig = validateBridgeConfig(await configFile.text());
    await exportOrm({ ...parsed.data, bridgeConfig });
  });

try {
  cli.help();
  cli.parse();
} catch (err) {
  console.error("Error:", err);
  cli.outputHelp();
  process.exit(1);
}
