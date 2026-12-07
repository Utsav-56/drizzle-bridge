import type { Dialect } from "drizzle-orm";

import { changeDbTo, root } from "./changer";

function main() {
  console.log(`Generating the drizzle migrations for both dialects`);

  changeDbTo("sqlite");
  console.log("For SQLite...");
  generateDrizzleMigrations("sqlite");

  changeDbTo("pg");
  console.log("For PostgreSQL...");
  generateDrizzleMigrations("pg");
}

function generateDrizzleMigrations(dialect: Dialect) {
  const result = Bun.spawnSync({
    cmd: ["bun", "run", "drizzle-kit", "generate"],
    cwd: root,
    stdout: "pipe",
    stderr: "pipe",
  });

  if (result.exitCode !== 0) {
    console.error("Error generating drizzle migrations:", result.stderr.toString());
    throw new Error("Error generating drizzle migrations for " + dialect);
  }
}

main();
