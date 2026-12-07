import { existsSync, readFileSync, statSync, writeFileSync } from "node:fs";
import path from "path";

import { type Static, getSchemaValidator, t } from "elysia";

export function findGitRoot(): string {
	// git command is: git rev-parse --show-toplevel
	const res = Bun.spawnSync(["git", "rev-parse", "--show-toplevel"]);

	if (res.exitCode === 0) {
		return res.stdout.toString().trim();
	} else {
		console.error("Error finding git root:", res.stderr.toString());
		throw new Error("Error finding git root");
	}
}

function isDirectory(targetPath: string): boolean {
	try {
		return statSync(targetPath).isDirectory();
	} catch {
		return false;
	}
}

export type WorkspaceTarget = "frontend" | "backend";

export function resolveProjectRoot(
	target: WorkspaceTarget = "frontend",
	startDir: string = process.cwd(),
): string {
	let currentDir = path.resolve(startDir);
	let fallbackPackageRoot: string | null = null;

	while (true) {
		if (
			isDirectory(path.join(currentDir, "backend")) &&
			isDirectory(path.join(currentDir, "frontend"))
		) {
			return path.join(currentDir, target);
		}

		if (existsSync(path.join(currentDir, ".git"))) {
			return currentDir;
		}

		if (fallbackPackageRoot === null && existsSync(path.join(currentDir, "package.json"))) {
			fallbackPackageRoot = currentDir;
		}

		const parentDir = path.dirname(currentDir);
		if (parentDir === currentDir) break;
		currentDir = parentDir;
	}

	if (fallbackPackageRoot !== null) {
		return fallbackPackageRoot;
	}

	throw new Error(
		`Project root not found from "${startDir}". Run inside a Git repository or project directory.`,
	);
}

export const root = resolveProjectRoot("backend");

const dbConfigSchema = t.Object({
	bridgeFolder: t.String({
		description: "The path to the bridge folder (relative to the git root).",
		examples: ["./database/bridge"],
	}),
	coreFilePath: t.String({
		description: "The path to the core file (relative to the git root).",
		examples: ["./database/core.ts"],
	}),
	migrateFilePath: t.String({
		description:
			"The path to the migrations file to make the migrate method (relative to the git root).",
		examples: ["./database/migrate.ts"],
	}),

	migrationsFolder: t.String({
		description:
			"The path to the migrations folder to put in drizzle config (relative to the git root).",
		examples: ["./drizzle/sqlite", "./drizzle/pg"],
	}),

	schemasFolder: t.String({
		description: "The path to the schemas/tables folder (relative to the git root).",
		examples: ["./database/tables"],
	}),

	dbFilePath: t.String({
		description: "The path to the main db file (relative to the git root).",
		examples: ["./database/db.ts"],
	}),
});

export type DbConfig = Static<typeof dbConfigSchema>;
const configValidator = getSchemaValidator(dbConfigSchema);

export const dialects = ["pg", "sqlite"] as const;
export type Dialect = (typeof dialects)[number];

abstract class DbChanger {
	protected config: DbConfig;

	constructor() {
		this.config = this.getConfig();
	}

	// the file name must match this e.g, pg.ts in either folder (bridge/db or bridge/migrations) and even root of bridge this is not negotiable
	abstract get fileName(): string;
	abstract get dialect(): Dialect;

	getConfig(): DbConfig {
		const configFilePath = path.join(root, "db-config.json");
		const configFileContent = readFileSync(configFilePath, "utf-8");
		const config = JSON.parse(configFileContent);

		this.config = configValidator.parse(config);
		return this.config;
	}

	get dbFileContent(): string {
		const dbFilePath = path.join(this.config.bridgeFolder, "db", this.fileName);
		return readFileSync(dbFilePath, "utf-8");
	}
	get migrateFileContent(): string {
		const migrateFilePath = path.join(this.config.bridgeFolder, "migrations", this.fileName);
		return readFileSync(migrateFilePath, "utf-8");
	}
	get coreFileContent(): string {
		const coreFilePath = path.join(this.config.bridgeFolder, this.fileName);
		return readFileSync(coreFilePath, "utf-8");
	}

	get drizzleFileContent(): string {
		const outPath = path.join(this.config.migrationsFolder, this.dialect);
		const dialectName = this.dialect === "pg" ? "postgresql" : this.dialect;

		const template = `
import { defineConfig } from "drizzle-kit";

export default defineConfig({
  dialect: "${dialectName}",
  out: "./${outPath}",
  schema: "${this.config.schemasFolder}/*.ts",
});
`;

		return template;
	}

	change(): void {
		const coreFilePath = this.config.coreFilePath;
		// write the contents we get from the core file content to this path
		writeFileSync(coreFilePath, this.coreFileContent);

		// write the content of migrate file to the migrations file path
		const migrationsFilePath = this.config.migrateFilePath;
		writeFileSync(migrationsFilePath, this.migrateFileContent);

		// write the content of db file to the db file path
		const dbFilePath = this.config.dbFilePath;
		writeFileSync(dbFilePath, this.dbFileContent);

		// write the content of drizzle file to the migrations folder path
		const drizzleFilePath = path.join(root, "drizzle.config.ts");
		writeFileSync(drizzleFilePath, this.drizzleFileContent);

		this.writeJsonDeclerations();
	}

	writeJsonDeclerations(): void {
		const declerationFilePath = path.join(this.config.bridgeFolder, "db-config.schema.json");
		const declerationContent = JSON.stringify(dbConfigSchema, null, 2);
		writeFileSync(declerationFilePath, declerationContent);
	}
}

export class PgChanger extends DbChanger {
	override get fileName(): string {
		return "pg.ts";
	}
	override get dialect(): Dialect {
		return "pg";
	}
}

export class SqliteChanger extends DbChanger {
	override get fileName(): string {
		return "sqlite.ts";
	}
	override get dialect(): Dialect {
		return "sqlite";
	}
}

export function changeDbTo(dialect: Dialect): void {
	console.log(`Switching to ${dialect}...`);
	const changer = dialect === "pg" ? new PgChanger() : new SqliteChanger();
	changer.change();
}
