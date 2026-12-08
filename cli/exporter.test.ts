import { afterEach, beforeEach, describe, expect, test } from "bun:test";
import { parse } from "jsonc-parser";
import { mkdirSync, mkdtempSync, rmSync } from "node:fs";
import os from "node:os";
import path from "node:path";

import { exportOrm, findTsconfigPath, setOrmPathInTsconfig } from "./exporter";

const REPO_ROOT = path.resolve(import.meta.dir, "..");

let tmpDir: string;

beforeEach(() => {
  tmpDir = mkdtempSync(path.join(os.tmpdir(), "drizzle-bridge-test-"));
});

afterEach(() => {
  rmSync(tmpDir, { recursive: true, force: true });
});

describe("exportOrm", () => {
  test("exports sqlite files to ./orm and updates JSONC tsconfig.json preserving comments", async () => {
    const tsconfigPath = path.join(tmpDir, "tsconfig.json");
    const initialTsconfig = `{
  "compilerOptions": {
    // Keep this comment
    "strict": true,
    "paths": {
      "@app/*": ["./app/*"]
    }
  }
}
`;
    await Bun.write(tsconfigPath, initialTsconfig);

    const result = await exportOrm({
      dialect: "sqlite",
      rootDir: tmpDir,
    });

    expect(result.outDir).toBe(path.join(tmpDir, "orm"));
    expect(result.tsconfigUpdated).toBe(true);
    expect(result.ormAliasTarget).toBe("./orm/*");

    const [coreOut, baseOut, dbOut, contractOut, customTypesOut] = await Promise.all([
      Bun.file(path.join(tmpDir, "orm/core.ts")).text(),
      Bun.file(path.join(tmpDir, "orm/db/base.ts")).text(),
      Bun.file(path.join(tmpDir, "orm/db/index.ts")).text(),
      Bun.file(path.join(tmpDir, "orm/custom-types/contract.ts")).text(),
      Bun.file(path.join(tmpDir, "orm/custom-types/index.ts")).text(),
    ]);

    const [coreSrc, baseSrc, dbSrc, contractSrc, customTypesSrc] = await Promise.all([
      Bun.file(path.join(REPO_ROOT, "src/core/sqlite.ts")).text(),
      Bun.file(path.join(REPO_ROOT, "src/db/base.ts")).text(),
      Bun.file(path.join(REPO_ROOT, "src/db/sqlite.ts")).text(),
      Bun.file(path.join(REPO_ROOT, "src/custom-types/contract.ts")).text(),
      Bun.file(path.join(REPO_ROOT, "src/custom-types/sqlite.ts")).text(),
    ]);

    expect(coreOut).toBe(coreSrc);
    expect(baseOut).toBe(baseSrc);
    expect(dbOut).toBe(dbSrc);
    expect(contractOut).toBe(contractSrc);
    expect(customTypesOut).toBe(customTypesSrc);

    const updatedTsconfigText = await Bun.file(tsconfigPath).text();
    expect(updatedTsconfigText).toContain("// Keep this comment");

    const parsed = parse(updatedTsconfigText) as {
      compilerOptions: { paths: Record<string, string[]> };
    };
    expect(parsed.compilerOptions.paths["@app/*"]).toEqual(["./app/*"]);
    expect(parsed.compilerOptions.paths["@orm/*"]).toEqual(["./orm/*"]);

    // Running again with the same outDir is a no-op for tsconfig.json
    const secondResult = await exportOrm({
      dialect: "pg",
      rootDir: tmpDir,
    });
    expect(secondResult.tsconfigUpdated).toBe(false);
    expect(secondResult.ormAliasTarget).toBe("./orm/*");
  });

  test("updates stale @orm/* alias when --out-dir changes", async () => {
    const tsconfigPath = path.join(tmpDir, "tsconfig.json");
    await Bun.write(
      tsconfigPath,
      JSON.stringify({ compilerOptions: { paths: { "@orm/*": ["./orm/*"] } } }, null, 2) + "\n",
    );

    const result = await exportOrm({
      dialect: "pg",
      rootDir: tmpDir,
      outDir: "./src/orm",
    });

    expect(result.tsconfigUpdated).toBe(true);
    expect(result.ormAliasTarget).toBe("./src/orm/*");

    const parsed = parse(await Bun.file(tsconfigPath).text()) as {
      compilerOptions: { paths: Record<string, string[]> };
    };
    expect(parsed.compilerOptions.paths["@orm/*"]).toEqual(["./src/orm/*"]);
  });

  test("resolves @orm/* relative to compilerOptions.baseUrl when set", async () => {
    const tsconfigPath = path.join(tmpDir, "tsconfig.json");
    await Bun.write(
      tsconfigPath,
      JSON.stringify({ compilerOptions: { baseUrl: "./src", strict: true } }, null, 2) + "\n",
    );

    const result = await exportOrm({
      dialect: "pg",
      rootDir: tmpDir,
      outDir: "./src/orm",
    });

    expect(result.tsconfigUpdated).toBe(true);
    expect(result.ormAliasTarget).toBe("./orm/*");

    const parsed = parse(await Bun.file(tsconfigPath).text()) as {
      compilerOptions: { paths: Record<string, string[]> };
    };
    expect(parsed.compilerOptions.paths["@orm/*"]).toEqual(["./orm/*"]);
  });

  test("walks upward to find tsconfig.json in monorepo/nested rootDir", async () => {
    const apiDir = path.join(tmpDir, "packages/api");
    const srcDir = path.join(apiDir, "src");
    mkdirSync(srcDir, { recursive: true });

    const apiTsconfig = path.join(apiDir, "tsconfig.json");
    await Bun.write(apiTsconfig, `{\n  "compilerOptions": {}\n}\n`);

    expect(findTsconfigPath(srcDir)).toBe(apiTsconfig);

    const result = await exportOrm({
      dialect: "pg",
      rootDir: srcDir,
      outDir: "./orm",
    });

    expect(result.tsconfigPath).toBe(apiTsconfig);
    expect(result.tsconfigUpdated).toBe(true);
    expect(result.ormAliasTarget).toBe("./src/orm/*");

    const [coreOut, dbOut, contractOut, customTypesOut] = await Promise.all([
      Bun.file(path.join(srcDir, "orm/core.ts")).text(),
      Bun.file(path.join(srcDir, "orm/db/index.ts")).text(),
      Bun.file(path.join(srcDir, "orm/custom-types/contract.ts")).text(),
      Bun.file(path.join(srcDir, "orm/custom-types/index.ts")).text(),
    ]);
    const [coreSrc, dbSrc, contractSrc, customTypesSrc] = await Promise.all([
      Bun.file(path.join(REPO_ROOT, "src/core/pg.ts")).text(),
      Bun.file(path.join(REPO_ROOT, "src/db/pg.ts")).text(),
      Bun.file(path.join(REPO_ROOT, "src/custom-types/contract.ts")).text(),
      Bun.file(path.join(REPO_ROOT, "src/custom-types/pg.ts")).text(),
    ]);
    expect(coreOut).toBe(coreSrc);
    expect(dbOut).toBe(dbSrc);
    expect(contractOut).toBe(contractSrc);
    expect(customTypesOut).toBe(customTypesSrc);
  });

  test("ignores nested compilerOptions (e.g. ts-node) and leading brace comments", () => {
    const withNested = `// { leading comment with braces }
{
  "ts-node": {
    "compilerOptions": {
      "module": "commonjs"
    }
  },
  "compilerOptions": {
    "strict": true
  }
}
`;
    const updated = setOrmPathInTsconfig(withNested, "./orm/*");
    expect(updated).toContain("// { leading comment with braces }");

    const parsed = parse(updated) as {
      "ts-node": { compilerOptions: Record<string, unknown> };
      compilerOptions: { paths: Record<string, string[]> };
    };
    expect(parsed["ts-node"].compilerOptions.paths).toBeUndefined();
    expect(parsed.compilerOptions.paths["@orm/*"]).toEqual(["./orm/*"]);

    const emptyWithComment = `// { config }\n{}\n`;
    const updatedEmpty = setOrmPathInTsconfig(emptyWithComment, "./orm/*");
    expect(updatedEmpty).toContain("// { config }");
    const parsedEmpty = parse(updatedEmpty) as {
      compilerOptions: { paths: Record<string, string[]> };
    };
    expect(parsedEmpty.compilerOptions.paths["@orm/*"]).toEqual(["./orm/*"]);
  });

  test("CLI runs via bun db-bridge, rejects invalid dialect and extra positional args", async () => {
    const tsconfigPath = path.join(tmpDir, "tsconfig.json");
    await Bun.write(tsconfigPath, `{\n  "compilerOptions": {}\n}\n`);

    const ok = Bun.spawnSync({
      cmd: ["bun", "db-bridge", "sqlite", "--root-dir", tmpDir, "--out-dir", "./orm"],
      cwd: REPO_ROOT,
      stdout: "pipe",
      stderr: "pipe",
    });

    expect(ok.exitCode).toBe(0);
    expect(await Bun.file(path.join(tmpDir, "orm/core.ts")).exists()).toBe(true);
    expect(await Bun.file(path.join(tmpDir, "orm/db/base.ts")).exists()).toBe(true);
    expect(await Bun.file(path.join(tmpDir, "orm/db/index.ts")).exists()).toBe(true);
    expect(await Bun.file(path.join(tmpDir, "orm/custom-types/contract.ts")).exists()).toBe(true);
    expect(await Bun.file(path.join(tmpDir, "orm/custom-types/index.ts")).exists()).toBe(true);

    const badDialect = Bun.spawnSync({
      cmd: ["bun", "db-bridge", "mysql"],
      cwd: REPO_ROOT,
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(badDialect.exitCode).toBe(1);
    expect(badDialect.stderr.toString()).toContain('Invalid dialect "mysql"');

    const extraPositional = Bun.spawnSync({
      cmd: ["bun", "db-bridge", "pg", "./src"],
      cwd: REPO_ROOT,
      stdout: "pipe",
      stderr: "pipe",
    });
    expect(extraPositional.exitCode).toBe(1);
    expect(extraPositional.stderr.toString()).toContain("Unexpected extra argument(s): ./src");
  });

  test("CLI init creates the bridge config", async () => {
    const configPath = "config/drizzle-bridge.config.json";
    const result = Bun.spawnSync({
      cmd: ["bun", "db-bridge", "init", "--root-dir", tmpDir, "--config-path", configPath],
      cwd: REPO_ROOT,
      stdout: "pipe",
      stderr: "pipe",
    });

    expect(result.exitCode).toBe(0);
    expect(await Bun.file(path.join(tmpDir, configPath)).exists()).toBe(true);
  });
});
