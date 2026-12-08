import { mkdir } from "fs/promises";
import { applyEdits, modify } from "jsonc-parser";
import { existsSync } from "node:fs";
import path from "node:path";
import { type BridgeConfig, validateBridgeConfig, validateTsconfig } from "./config";

export const possibleDialects = ["sqlite", "pg"] as const;
export type Dialect = (typeof possibleDialects)[number];

export function isDialect(value: string | undefined | null): value is Dialect {
  if (!value) {
    return false;
  }

  return (possibleDialects as readonly string[]).includes(value);
}

// must be given by the cli even with default it can never be undefined
export type ExportOptions = {
  dialect: Dialect;
  rootDir: string;
  outDir: string;
  birdgeConfig: BridgeConfig;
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

export function walkDirForFilePath(
  startDir: string,
  targetFileName: string,
  walkLimit?: number,
): string | null {
  let currentDir = path.resolve(startDir);
  const limit = walkLimit ?? 10;

  for (let i = 0; i < limit; i++) {
    const candidate = path.join(currentDir, targetFileName);
    if (existsSync(candidate)) {
      return candidate;
    }

    const parentDir = path.dirname(currentDir);
    if (parentDir === currentDir) {
      return null;
    }
    currentDir = parentDir;
  }

  return null;
}

export function findTsconfigPath(startDir: string): string | null {
  return walkDirForFilePath(startDir, "tsconfig.json");
}

function toPosixAliasTarget(baseDir: string, outDir: string): string {
  let rel = path.relative(baseDir, outDir).split(path.sep).join("/");
  if (!rel || rel === ".") {
    return "./*";
  }
  if (!rel.startsWith(".")) {
    rel = `./${rel}`;
  }
  return `${rel}/*`;
}

export function setOrmPathInTsconfig(rawText: string, aliasTarget: string): string {
  const edits = modify(rawText, ["compilerOptions", "paths", "@orm/*"], [aliasTarget], {
    formattingOptions: {
      tabSize: 2,
      insertSpaces: true,
      eol: rawText.includes("\r\n") ? "\r\n" : "\n",
    },
  });
  return applyEdits(rawText, edits);
}

async function ensureOrmPathAlias(
  tsconfigPath: string,
  outDir: string,
): Promise<{ updated: boolean; aliasTarget: string }> {
  const rawText = await Bun.file(tsconfigPath).text();
  const parsed = validateTsconfig(rawText);

  const tsconfigDir = path.dirname(tsconfigPath);
  const baseUrl = parsed.compilerOptions?.baseUrl;
  const resolveBase = baseUrl ? path.resolve(tsconfigDir, baseUrl) : tsconfigDir;
  const aliasTarget = toPosixAliasTarget(resolveBase, outDir);

  const existing = parsed.compilerOptions?.paths?.["@orm/*"];
  if (Array.isArray(existing) && existing.length === 1 && existing[0] === aliasTarget) {
    return { updated: false, aliasTarget };
  }

  const nextText = setOrmPathInTsconfig(rawText, aliasTarget);
  await Bun.write(tsconfigPath, nextText);
  return { updated: true, aliasTarget };
}

type DirScanResult = {
  hasExtraFiles: boolean;
  extraFiles: string[];
};
type ScanResult = Map<string, DirScanResult>;

async function scanSrcDir(): Promise<ScanResult> {
  const srcDir = SOURCE_ROOT;

  const glob = new Bun.Glob("*/*");
  const filesByDir = new Map<string, string[]>();

  for await (const entry of glob.scan({
    cwd: srcDir,
    followSymlinks: false,
    onlyFiles: false,
    absolute: true,
  })) {
    const dirName = path.dirname(entry);
    const fileName = path.basename(entry);

    if (!filesByDir.has(dirName)) {
      filesByDir.set(dirName, []);
    }
    filesByDir.get(dirName)?.push(fileName);
  }

  const result: ScanResult = new Map();

  for (const [dir, files] of filesByDir) {
    const hasPgTs = files.includes("pg.ts");
    const hasSqliteTs = files.includes("sqlite.ts");

    if (!hasPgTs && !hasSqliteTs) {
      continue; // not a valid dir to scan for our purposes
    }

    const extraFiles = files.filter((f) => f !== "pg.ts" && f !== "sqlite.ts");
    if (extraFiles.length > 0) {
      result.set(dir, { hasExtraFiles: true, extraFiles });
    } else {
      result.set(dir, { hasExtraFiles: false, extraFiles: [] });
    }
  }
  return result;
}

async function copyFile(src: string, dest: string): Promise<void> {
  const content = await Bun.file(src).arrayBuffer();
  await Bun.write(dest, content);
}

async function exportFiles(options: ExportOptions): Promise<void> {
  const res = await scanSrcDir();

  for (const [dir, scanResult] of res) {
    const dirName = path.basename(dir);
    const indexFileSource = path.join(dir, `${options.dialect}.ts`);

    if (!scanResult.hasExtraFiles) {
      const dest = path.join(options.outDir, `${dirName}.ts`);
      await copyFile(indexFileSource, dest);
      continue;
    }

    // if it has extra then we need to copy the dir itself
    const destDir = path.join(options.outDir, dirName);
    await mkdir(destDir, { recursive: true });

    const indexFileDest = path.join(destDir, "index.ts");
    await copyFile(indexFileSource, indexFileDest);

    for (const extraFile of scanResult.extraFiles) {
      const source = path.join(dir, extraFile);
      const dest = path.join(destDir, extraFile);
      await copyFile(source, dest);
    }
  }
}

async function readConfig(filePath?: string): Promise<BridgeConfig> {
  const configPath = filePath ?? path.resolve(process.cwd(), "drizzle-bridge.config.json");

  const file = Bun.file(configPath);
  if (!file.exists()) {
    throw new Error(`Config file not found: ${configPath}`);
  }

  const rawText = await file.text();
  return validateBridgeConfig(rawText);
}

async function writeDrizzleConfigFile(exportConfig: ExportOptions): Promise<void> {
  const configPath = path.join(exportConfig.rootDir, "drizzle.config.json");

  let dialect;

  if (exportConfig.dialect === "pg") {
    dialect = "postgresql";
  } else if (exportConfig.dialect === "sqlite") {
    dialect = "sqlite";
  } else {
    throw new Error(`Unsupported dialect: ${exportConfig.dialect}`);
  }

  const template = `
import { defineConfig } from "drizzle-kit";
import path from "node:path";

export default defineConfig({
  dialect: "${dialect}",
  out: "./.drizzle_unseen/${exportConfig.dialect}",
  schema: path.resolve(import.meta.dir, "${exportConfig.birdgeConfig.schemaImportPath}"),
});  
`;
}

async function writeClientFile(exportConfig: ExportOptions): Promise<void> {
  const clientFilePath = path.join(exportConfig.outDir, "client.ts");
  const bridgeConfig = exportConfig.birdgeConfig;

  const clientFileContent = `
import * as schema from "${bridgeConfig.schemaImportAlias}";

// PostgreSQL
export const dbClient = new PgDb(pgSchema, { shouldRunMigrations: true, pool: {} });
await pgClient.init(); // or: const pgClient = await PgDb.create(pgSchema, { shouldRunMigrations: true });

await dbClient.init();
`;
}

// const res = await scanSrcDir();
// console.log("Scan result:", res);

// export async function exportOrm(options: ExportOptions): Promise<ExportResult> {
//   const { dialect } = options;
//   const rootDir = path.resolve(options.rootDir ?? process.cwd());
//   const outDir = path.resolve(rootDir, options.outDir ?? "./orm");

//   const fileMappings: Array<{ src: string; dest: string }> = [
//     {
//       src: path.join(SOURCE_ROOT, "core", `${dialect}.ts`),
//       dest: path.join(outDir, "core.ts"),
//     },
//     {
//       src: path.join(SOURCE_ROOT, "db", "base.ts"),
//       dest: path.join(outDir, "db", "base.ts"),
//     },
//     {
//       src: path.join(SOURCE_ROOT, "db", `${dialect}.ts`),
//       dest: path.join(outDir, "db", "index.ts"),
//     },
//     {
//       src: path.join(SOURCE_ROOT, "custom-types", "contract.ts"),
//       dest: path.join(outDir, "custom-types", "contract.ts"),
//     },
//     {
//       src: path.join(SOURCE_ROOT, "custom-types", `${dialect}.ts`),
//       dest: path.join(outDir, "custom-types", "index.ts"),
//     },
//   ];

//   const filesWritten: string[] = [];

//   for (const { src, dest } of fileMappings) {
//     if (!existsSync(src)) {
//       throw new Error(`Source template not found: ${src}`);
//     }
//     mkdirSync(path.dirname(dest), { recursive: true });
//     await Bun.write(dest, Bun.file(src));
//     filesWritten.push(dest);
//   }

//   const tsconfigPath = findTsconfigPath(rootDir);
//   let tsconfigUpdated = false;
//   let ormAliasTarget: string | null = null;

//   if (tsconfigPath) {
//     const aliasResult = await ensureOrmPathAlias(tsconfigPath, outDir);
//     tsconfigUpdated = aliasResult.updated;
//     ormAliasTarget = aliasResult.aliasTarget;
//   }

//   return {
//     dialect,
//     rootDir,
//     outDir,
//     filesWritten,
//     tsconfigPath,
//     tsconfigUpdated,
//     ormAliasTarget,
//   };
// }
