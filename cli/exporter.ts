import { applyEdits, modify } from "jsonc-parser";
import { existsSync } from "node:fs";
import { readdir } from "node:fs/promises";
import path from "node:path";
import { type BridgeConfig, validateTsconfig, writeJsonSchemaForBridgeConfig } from "./config";

export const possibleDialects = ["sqlite", "pg"] as const;
export type Dialect = (typeof possibleDialects)[number];

export type ExportOptions = {
  dialect: Dialect;
  rootDir: string;
  outDir: string;
  bridgeConfig: BridgeConfig;
};

export type ExportResult = {
  dialect: Dialect;
  rootDir: string;
  outDir: string;
  filesWritten: string[];
  tsconfigPath: string | null;
  tsconfigUpdated: boolean;
  ormAliasTarget: string | null;
};

const SOURCE_ROOT = path.resolve(import.meta.dir, "../src");
const DIALECT_FILES = new Set(["pg.ts", "sqlite.ts"]);

function findTsconfig(startDir: string, maxDepth = 10): string | null {
  let dir = path.resolve(startDir);
  for (let i = 0; i < maxDepth; i++) {
    const candidate = path.join(dir, "tsconfig.json");
    if (existsSync(candidate)) return candidate;
    const parent = path.dirname(dir);
    if (parent === dir) break;
    dir = parent;
  }
  return null;
}

async function ensureOrmPathAlias(tsconfigPath: string, outDir: string) {
  const rawText = await Bun.file(tsconfigPath).text();
  const { compilerOptions } = validateTsconfig(rawText);

  const baseDir = path.resolve(path.dirname(tsconfigPath), compilerOptions?.baseUrl ?? ".");
  const rel = path.relative(baseDir, outDir).replaceAll(path.sep, "/");
  const aliasTarget = rel.startsWith("..") ? `${rel}/*` : `./${rel ? `${rel}/` : ""}*`;

  const existing = compilerOptions?.paths?.["@orm/*"];
  if (existing?.length === 1 && existing[0] === aliasTarget) {
    return { updated: false, aliasTarget };
  }

  // Formatting is left empty because oxfmt handles it externally
  const edits = modify(rawText, ["compilerOptions", "paths", "@orm/*"], [aliasTarget], {});
  await Bun.write(tsconfigPath, applyEdits(rawText, edits));
  return { updated: true, aliasTarget };
}

async function copyDialectFiles(dialect: Dialect, outDir: string): Promise<string[]> {
  const written: string[] = [];
  const entries = await readdir(SOURCE_ROOT, { withFileTypes: true });
  const dialectFile = `${dialect}.ts`;
  const ignoredFiles = new Set(["index.ts"]);

  for (const entry of entries) {
    if (!entry.isDirectory()) continue;

    const srcDir = path.join(SOURCE_ROOT, entry.name);
    const files = await readdir(srcDir);
    if (!files.includes(dialectFile)) continue;

    const extraFiles = files.filter((f) => !DIALECT_FILES.has(f));
    // console.log(extraFiles);

    if (extraFiles.length === 0) {
      const dest = path.join(outDir, `${entry.name}.ts`);
      await Bun.write(dest, Bun.file(path.join(srcDir, dialectFile)));
      written.push(dest);
      continue;
    }

    const destDir = path.join(outDir, entry.name);
    const indexDest = path.join(destDir, "index.ts");
    await Bun.write(indexDest, Bun.file(path.join(srcDir, dialectFile)));
    written.push(indexDest);

    for (const file of extraFiles) {
      if (ignoredFiles.has(file)) {
        continue;
      }

      const dest = path.join(destDir, file);
      await Bun.write(dest, Bun.file(path.join(srcDir, file)));
      written.push(dest);
    }
  }

  return written;
}

async function writeDrizzleConfig({ dialect, rootDir, bridgeConfig }: ExportOptions) {
  const configPath = path.join(rootDir, "drizzle.config.ts");
  const drizzleDialect = dialect === "pg" ? "postgresql" : "sqlite";

  const content = `import { defineConfig } from "drizzle-kit";
import path from "node:path";

export default defineConfig({
  dialect: "${drizzleDialect}",
  out: "./${bridgeConfig.migrationsFolder}/${dialect}",
  schema: path.resolve(import.meta.dir, "${bridgeConfig.schemaImportPath}"),
});
`;
  await Bun.write(configPath, content);
  return configPath;
}

async function writeClientFile({ dialect, outDir, bridgeConfig }: ExportOptions) {
  const clientPath = path.join(outDir, "client.ts");
  const dbClass = dialect === "pg" ? "PgDb" : "SqliteDb";

  const content = `import * as schema from "${bridgeConfig.schemaImportAlias}";
import { ${dbClass} } from "./db";
import type { DbTransaction as Trans} from "./db/base";


const dbClient = new ${dbClass}(schema, { shouldRunMigrations: true });
await dbClient.init();

export const db = dbClient.db;

export type DbTransaction = Trans<typeof dbClient>
export type DB = typeof db
`;
  await Bun.write(clientPath, content);
  return clientPath;
}

function appendSchemaPathToJson(rawJson: string, schemaImportPath: string): string {
  const json = JSON.parse(rawJson);
  json["$schema"] = schemaImportPath;
  return JSON.stringify(json, null, 2);
}

export async function exportJsonSchema(options: ExportOptions): Promise<void> {
  const rootDir = path.resolve(options.rootDir);
  const outDir = path.resolve(rootDir, options.outDir);

  const jsonSchemaPath = path.join(outDir, "bridge-config.schema.json");
  const relativeToRootPath = path.relative(rootDir, jsonSchemaPath);

  const jsonFilePath = path.join(rootDir, "drizzle-bridge.config.json");

  const file = Bun.file(jsonFilePath);

  if (await file.exists()) {
    const rawText = await file.text();
    const updatedText = appendSchemaPathToJson(rawText, relativeToRootPath);
    await Bun.write(jsonFilePath, updatedText);
    return;
  }

  const updatedText = appendSchemaPathToJson("{}", relativeToRootPath);
  await Bun.write(jsonFilePath, updatedText);
  await writeJsonSchemaForBridgeConfig(jsonFilePath);
}

export async function exportOrm(options: ExportOptions): Promise<ExportResult> {
  const rootDir = path.resolve(options.rootDir);
  const outDir = path.resolve(rootDir, options.outDir);
  const resolved: ExportOptions = { ...options, rootDir, outDir };

  const filesWritten = [
    ...(await copyDialectFiles(options.dialect, outDir)),
    await writeDrizzleConfig(resolved),
    await writeClientFile(resolved),
  ];

  await exportJsonSchema(resolved);

  const tsconfigPath = findTsconfig(rootDir);
  const alias = tsconfigPath ? await ensureOrmPathAlias(tsconfigPath, outDir) : null;

  return {
    dialect: options.dialect,
    rootDir,
    outDir,
    filesWritten,
    tsconfigPath,
    tsconfigUpdated: alias?.updated ?? false,
    ormAliasTarget: alias?.aliasTarget ?? null,
  };
}
