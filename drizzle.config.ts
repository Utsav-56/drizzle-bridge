import { defineConfig } from "drizzle-kit";
import path from "node:path";

export default defineConfig({
  dialect: "postgresql",
  out: "./.drizzle_migrations/pg",
  schema: path.resolve(import.meta.dir, "./database/tables/index.ts"),
});
