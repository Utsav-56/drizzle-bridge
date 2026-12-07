#!/usr/bin/env bun
import path from "node:path";
import { parseArgs } from "node:util";

import { DIALECTS, exportOrm, isDialect } from "./exporter";

function printUsage(): void {
  console.log(`Usage:
  bun db-bridge <dialect> [options]

Arguments:
  dialect               Database dialect to export (${DIALECTS.join(" | ")})

Options:
  --root-dir <path>     Project root directory (default: current working directory)
  --out-dir <path>      Output directory relative to root-dir (default: ./orm)
  -h, --help            Show this help message

Examples:
  bun db-bridge sqlite
  bun db-bridge pg
  bun db-bridge sqlite --root-dir ./src --out-dir ./orm
  bun db-bridge pg --root-dir ./src --out-dir ./orm`);
}

async function main(): Promise<void> {
  let parsed;
  try {
    parsed = parseArgs({
      args: Bun.argv.slice(2),
      allowPositionals: true,
      options: {
        "root-dir": { type: "string" },
        "out-dir": { type: "string" },
        help: { type: "boolean", short: "h", default: false },
      },
    });
  } catch (error) {
    console.error(error instanceof Error ? error.message : String(error));
    printUsage();
    process.exit(1);
  }

  const { values, positionals } = parsed;

  if (values.help) {
    printUsage();
    return;
  }

  if (positionals.length > 1) {
    console.error(`Unexpected extra argument(s): ${positionals.slice(1).join(" ")}`);
    printUsage();
    process.exit(1);
  }

  const rawDialect = positionals[0];
  if (!isDialect(rawDialect)) {
    console.error(
      rawDialect
        ? `Invalid dialect "${rawDialect}". Expected one of: ${DIALECTS.join(", ")}.`
        : `Missing required <dialect> argument (${DIALECTS.join(" | ")}).`,
    );
    printUsage();
    process.exit(1);
  }

  const result = await exportOrm({
    dialect: rawDialect,
    rootDir: values["root-dir"],
    outDir: values["out-dir"],
  });

  console.log(`Exported ${result.dialect} ORM files to ${result.outDir}:`);
  for (const file of result.filesWritten) {
    console.log(`  - ${path.relative(process.cwd(), file) || file}`);
  }

  if (!result.tsconfigPath) {
    const relOut = path.relative(process.cwd(), result.outDir).replaceAll("\\", "/");
    const aliasHint =
      !relOut || relOut === "." ? "./*" : relOut.startsWith(".") ? `${relOut}/*` : `./${relOut}/*`;
    console.warn(
      `Warning: No tsconfig.json found. Add "@orm/*": ["${aliasHint}"] to your tsconfig paths manually.`,
    );
  } else if (result.tsconfigUpdated) {
    console.log(
      `Updated ${path.relative(process.cwd(), result.tsconfigPath)}: added "@orm/*": ["${result.ormAliasTarget}"]`,
    );
  } else {
    console.log(
      `Skipped tsconfig update (${path.relative(process.cwd(), result.tsconfigPath)} already defines "@orm/*": ["${result.ormAliasTarget}"])`,
    );
  }
}

await main();
