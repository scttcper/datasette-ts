import { stat } from "node:fs/promises";
import { dirname, extname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import alchemy from "alchemy";
import { Assets, D1Database, Worker } from "alchemy/cloudflare";
import type { Bindings } from "alchemy/cloudflare";

import {
  dumpSqliteForD1,
  loadInspectDataFromFile,
  loadSchemaFromFile,
  // @ts-expect-error missing types
} from "../../scripts/cloudflare-deploy-helpers.mjs";

type DeployOptions = {
  dbFile: string;
  dbName: string;
  workerName: string;
  d1Name: string;
  profile?: string;
  precomputeInspect: boolean;
  importsDir: string;
};

const DEFAULT_IMPORTS_DIR = ".datasette-ts/imports";

export async function runCloudflareDeploy(args: string[]): Promise<void> {
  const options = parseDeployArgs(args);
  await assertFileExists(options.dbFile, "SQLite database");

  const packageRoot = await resolvePackageRoot();
  const workerEntrypoint = await resolveWorkerEntrypoint(packageRoot);
  const assetsPath = join(packageRoot, "public");
  await assertFileExists(assetsPath, "assets directory");

  const app = await alchemy(options.workerName);

  let importFile: string;
  try {
    importFile = await dumpSqliteForD1({
      dbFile: options.dbFile,
      outputDir: options.importsDir,
      outputName: options.d1Name,
    });
  } catch (error) {
    if (isSqliteCliMissing(error)) {
      throw new Error(
        "sqlite3 is required to export your database. Install sqlite3 and retry.",
      );
    }
    throw error;
  }

  const schema = await loadSchemaFromFile(options.dbFile);
  const inspectData = options.precomputeInspect
    ? await loadInspectDataFromFile(options.dbFile, options.dbName)
    : null;

  const db = await D1Database(`d1-${options.d1Name}`, {
    name: options.d1Name,
    importFiles: [importFile],
    profile: options.profile!,
    adopt: true,
  });

  const staticAssets = await Assets({
    path: assetsPath,
  });

  const bindings: Bindings = {
    DATASETTE_DB: db,
    ASSETS: staticAssets,
    DATASETTE_DB_NAME: options.dbName,
    DATASETTE_SCHEMA: JSON.stringify({ [options.dbName]: schema }),
  };
  if (inspectData) {
    bindings.DATASETTE_INSPECT_DATA = JSON.stringify(inspectData);
  }

  const worker = await Worker(`worker-${options.workerName}`, {
    entrypoint: workerEntrypoint,
    compatibilityFlags: ["nodejs_compat"],
    bundle: {
      external: ["bun:sqlite"],
    },
    bindings,
    profile: options.profile!,
    adopt: true,
  });

  console.log(`Worker deployed at: ${worker.url}`);
  await app.finalize();
}

function parseDeployArgs(args: string[]): DeployOptions {
  const positional: string[] = [];
  let dbFile: string | undefined;
  let dbName: string | undefined;
  let workerName: string | undefined;
  let d1Name: string | undefined;
  let profile: string | undefined;
  let precomputeInspect = true;
  let importsDir: string | undefined;

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (!arg) {
      continue;
    }
    if (arg === "--precompute-inspect") {
      precomputeInspect = true;
      continue;
    }
    if (arg === "--no-precompute-inspect") {
      precomputeInspect = false;
      continue;
    }
    const parsedArg = parseNamedArg(arg, args[index + 1]);
    if (!parsedArg) {
      positional.push(arg);
      continue;
    }
    const { key, value } = parsedArg;
    switch (key) {
      case "db":
      case "db-file":
        dbFile = value ?? dbFile;
        if (!arg.includes("=")) {
          index += 1;
        }
        break;
      case "db-name":
        dbName = value ?? dbName;
        if (!arg.includes("=")) {
          index += 1;
        }
        break;
      case "worker":
        workerName = value ?? workerName;
        if (!arg.includes("=")) {
          index += 1;
        }
        break;
      case "d1":
        d1Name = value ?? d1Name;
        if (!arg.includes("=")) {
          index += 1;
        }
        break;
      case "profile":
        profile = value ?? profile;
        if (!arg.includes("=")) {
          index += 1;
        }
        break;
      case "imports-dir":
        importsDir = value ?? importsDir;
        if (!arg.includes("=")) {
          index += 1;
        }
        break;
      case "precompute-inspect":
        precomputeInspect = parseBooleanFlag(value, true);
        if (!arg.includes("=")) {
          index += 1;
        }
        break;
      default:
        break;
    }
  }

  if (!dbFile && positional.length > 0) {
    dbFile = positional[0];
  }
  if (!dbFile) {
    throw new Error("Missing SQLite database path.");
  }

  const resolvedDbFile = resolve(dbFile);
  const derivedDbName = deriveName(resolvedDbFile);
  const derivedResourceName = normalizeResourceName(derivedDbName);

  const resolvedImportsDir = resolve(importsDir ?? DEFAULT_IMPORTS_DIR);

  return {
    dbFile: resolvedDbFile,
    dbName: dbName ?? derivedDbName,
    workerName: workerName ?? derivedResourceName,
    d1Name: d1Name ?? derivedResourceName,
    profile,
    precomputeInspect,
    importsDir: resolvedImportsDir,
  };
}

function deriveName(path: string): string {
  const base = path.split(/[\\/]/).pop() ?? path;
  const name = base.replace(new RegExp(`${escapeRegex(extname(base))}$`), "");
  return name === "" ? "db" : name;
}

function normalizeResourceName(name: string): string {
  const normalized = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return normalized === "" ? "db" : normalized;
}

function escapeRegex(value: string): string {
  return value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");
}

function parseNamedArg(
  arg: string,
  nextValue?: string,
): { key: string; value: string | undefined } | null {
  if (!arg.startsWith("--")) {
    return null;
  }
  const [key, value] = arg.slice(2).split("=");
  if (!key) {
    return null;
  }
  if (value !== undefined) {
    return { key, value };
  }
  return { key, value: nextValue };
}

function parseBooleanFlag(value: string | undefined, defaultValue: boolean): boolean {
  if (value == null) {
    return defaultValue;
  }
  const normalized = value.trim().toLowerCase();
  if (["0", "false", "no", "off"].includes(normalized)) {
    return false;
  }
  if (["1", "true", "yes", "on"].includes(normalized)) {
    return true;
  }
  return defaultValue;
}

async function resolvePackageRoot(): Promise<string> {
  let current = dirname(fileURLToPath(import.meta.url));
  for (let depth = 0; depth < 6; depth += 1) {
    if (await fileExists(join(current, "package.json"))) {
      return current;
    }
    const parent = dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }
  return resolve(dirname(fileURLToPath(import.meta.url)), "..");
}

async function resolveWorkerEntrypoint(packageRoot: string): Promise<string> {
  const distWorker = join(packageRoot, "dist", "worker.js");
  if (await fileExists(distWorker)) {
    return distWorker;
  }
  return join(packageRoot, "src", "worker.ts");
}

async function fileExists(path: string): Promise<boolean> {
  try {
    await stat(path);
    return true;
  } catch {
    return false;
  }
}

async function assertFileExists(path: string, label: string): Promise<void> {
  try {
    await stat(path);
  } catch {
    throw new Error(`${label} not found: ${path}`);
  }
}

function isSqliteCliMissing(error: unknown): boolean {
  if (!error || typeof error !== "object") {
    return false;
  }
  return "code" in error && (error as { code?: string }).code === "ENOENT";
}
