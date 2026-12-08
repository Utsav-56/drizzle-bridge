#!/usr/bin/env bun

import { type ExportOptions, possibleDialects } from "./exporter";

import cac from "cac";
import { z } from "zod";
import { validateBridgeConfig } from "./config";

const cliOptionsSchema = z.object({
  dialect: z.enum(possibleDialects),
  rootDir: z.string().default(process.cwd()),
  outDir: z.string().default("./orm"),
  configPath: z.string().default("./drizzle-bridge.config.json"),
});

type CliOptions = z.infer<typeof cliOptionsSchema>;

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

    const configOptionsText = await Bun.file(parsed.data.configPath).text();
    const configOptions = validateBridgeConfig(configOptionsText);

    const finalOptions: ExportOptions = {
      ...parsed.data,
      birdgeConfig: configOptions,
    };

    const options: CliOptions = parsed.data;
  });

cli.help();
cli.parse();
