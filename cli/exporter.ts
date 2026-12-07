import { existsSync, mkdirSync } from "node:fs";
import path from "node:path";
import { applyEdits, modify, parse } from "jsonc-parser";

export const DIALECTS = ["sqlite", "pg"] as const;
export type Dialect = (typeof DIALECTS)[number];

export function isDialect(value: string | undefined): value is Dialect {
  return value !== undefined && (DIALECTS as readonly string[]).includes(value);
}

export type ExportOptions = {
  dialect: Dialect;
  rootDir?: string;
  outDir?: string;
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

type TsconfigShape = {
  compilerOptions?: {
    baseUrl?: string;
    paths?: Record<string, string[]>;
    [key: string]: unknown;
  };
  [key: string]: unknown;
};

export function findTsconfigPath(startDir: string): string | null {
  let currentDir = path.resolve(startDir);

  while (true) {
    const candidate = path.join(currentDir, "tsconfig.json");
    if (existsSync(candidate)) {
      return candidate;
    }

    const parentDir = path.dirname(currentDir);
    if (parentDir === currentDir) {
      return null;
    }
    currentDir = parentDir;
  }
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
  const parsed = (parse(rawText) ?? {}) as TsconfigShape;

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

export async function exportOrm(options: ExportOptions): Promise<ExportResult> {
  const { dialect } = options;
  const rootDir = path.resolve(options.rootDir ?? process.cwd());
  const outDir = path.resolve(rootDir, options.outDir ?? "./orm");

  const fileMappings: Array<{ src: string; dest: string }> = [
    {
      src: path.join(SOURCE_ROOT, "core", `${dialect}.ts`),
      dest: path.join(outDir, "core.ts"),
    },
    {
      src: path.join(SOURCE_ROOT, "db", "base.ts"),
      dest: path.join(outDir, "db", "base.ts"),
    },
    {
      src: path.join(SOURCE_ROOT, "db", `${dialect}.ts`),
      dest: path.join(outDir, "db", "index.ts"),
    },
    {
      src: path.join(SOURCE_ROOT, "custom-types", "contract.ts"),
      dest: path.join(outDir, "custom-types", "contract.ts"),
    },
    {
      src: path.join(SOURCE_ROOT, "custom-types", `${dialect}.ts`),
      dest: path.join(outDir, "custom-types", "index.ts"),
    },
  ];

  const filesWritten: string[] = [];

  for (const { src, dest } of fileMappings) {
    if (!existsSync(src)) {
      throw new Error(`Source template not found: ${src}`);
    }
    mkdirSync(path.dirname(dest), { recursive: true });
    await Bun.write(dest, Bun.file(src));
    filesWritten.push(dest);
  }

  const tsconfigPath = findTsconfigPath(rootDir);
  let tsconfigUpdated = false;
  let ormAliasTarget: string | null = null;

  if (tsconfigPath) {
    const aliasResult = await ensureOrmPathAlias(tsconfigPath, outDir);
    tsconfigUpdated = aliasResult.updated;
    ormAliasTarget = aliasResult.aliasTarget;
  }

  return {
    dialect,
    rootDir,
    outDir,
    filesWritten,
    tsconfigPath,
    tsconfigUpdated,
    ormAliasTarget,
  };
}
