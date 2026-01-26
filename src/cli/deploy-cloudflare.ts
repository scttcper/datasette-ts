import { mkdir, stat, writeFile } from "node:fs/promises";
import { dirname, extname, join, relative, resolve } from "node:path";
import { fileURLToPath } from "node:url";
import { parseArgs } from "node:util";

import alchemy from "alchemy";
import { Assets, D1Database, Worker } from "alchemy/cloudflare";
import type { Bindings } from "alchemy/cloudflare";

import {
  dumpSqliteForD1,
  loadInspectDataFromFile,
  loadSchemaFromFile,
  // @ts-expect-error missing types
} from "../../scripts/cloudflare-deploy-helpers.mjs";
import { loadMetadata } from "../core/metadata.js";

type DeployOptions = {
  dbFile: string;
  dbName: string;
  workerName: string;
  d1Name: string;
  profile?: string;
  precomputeInspect: boolean;
  importsDir: string;
  metadataFile?: string;
};

const DEFAULT_IMPORTS_DIR = ".datasette-ts/imports";
const MAX_TEXT_BINDING_BYTES = 5 * 1024;
const WORKER_OVERRIDE_DIR = "worker";

export async function runCloudflareDeploy(args: string[]): Promise<void> {
  const startedAt = Date.now();
  logStep("Starting Cloudflare deploy");
  const options = parseDeployArgs(args);
  logStep(`Database: ${options.dbFile}`);
  logStep(`Worker: ${options.workerName}`);
  logStep(`D1: ${options.d1Name}`);
  await assertFileExists(options.dbFile, "SQLite database");

  const packageRoot = await resolvePackageRoot();
  logStep(`Package root: ${packageRoot}`);
  const workerEntrypoint = await resolveWorkerEntrypoint(packageRoot);
  logStep(`Worker entrypoint: ${workerEntrypoint}`);
  const assetsPath = join(packageRoot, "public");
  await assertFileExists(assetsPath, "assets directory");

  logStep("Exporting SQLite for D1 import");
  const importFile = await dumpSqliteForD1({
    dbFile: options.dbFile,
    outputDir: options.importsDir,
    outputName: options.d1Name,
    log: logStep,
  });
  logStep(`D1 import file: ${importFile}`);

  logStep("Loading schema");
  const schema = await loadSchemaFromFile(options.dbFile);
  let inspectData = null;
  if (options.precomputeInspect) {
    logStep("Precomputing inspect data");
    inspectData = await loadInspectDataFromFile(options.dbFile, options.dbName);
  }

  let metadata = null;
  if (options.metadataFile) {
    logStep("Loading metadata");
    metadata = await loadMetadata(options.metadataFile);
  }

  const schemaJson = JSON.stringify({ [options.dbName]: schema });
  const schemaSize = byteLength(schemaJson);
  let schemaBinding: string | null = null;
  let embedSchema = false;
  if (schemaSize <= MAX_TEXT_BINDING_BYTES) {
    schemaBinding = schemaJson;
  } else {
    embedSchema = true;
    logStep(`Schema JSON is ${formatBytes(schemaSize)}; embedding in worker bundle.`);
  }

  let inspectJson: string | null = null;
  let inspectBinding: string | null = null;
  let embedInspect = false;
  if (inspectData) {
    inspectJson = JSON.stringify(inspectData);
    const inspectSize = byteLength(inspectJson);
    if (inspectSize <= MAX_TEXT_BINDING_BYTES) {
      inspectBinding = inspectJson;
    } else {
      embedInspect = true;
      logStep(`Inspect data is ${formatBytes(inspectSize)}; embedding in worker bundle.`);
    }
  }

  let metadataJson: string | null = null;
  let metadataBinding: string | null = null;
  let embedMetadata = false;
  if (metadata) {
    metadataJson = JSON.stringify(metadata);
    const metadataSize = byteLength(metadataJson);
    if (metadataSize <= MAX_TEXT_BINDING_BYTES) {
      metadataBinding = metadataJson;
    } else {
      embedMetadata = true;
      logStep(`Metadata is ${formatBytes(metadataSize)}; embedding in worker bundle.`);
    }
  }

  logStep("Initializing Alchemy app");
  const app = await alchemy(options.workerName);

  let finalWorkerEntrypoint = workerEntrypoint;
  if (embedSchema || embedInspect || embedMetadata) {
    finalWorkerEntrypoint = await createEmbeddedWorkerEntrypoint({
      baseEntrypoint: workerEntrypoint,
      outputDir: options.importsDir,
      schemaJson: embedSchema ? schemaJson : null,
      inspectJson: embedInspect ? inspectJson : null,
      metadataJson: embedMetadata ? metadataJson : null,
      log: logStep,
    });
  }

  logStep("Creating D1 database");
  const db = await D1Database(`d1-${options.d1Name}`, {
    name: options.d1Name,
    importFiles: [importFile],
    profile: options.profile!,
    adopt: true,
  });

  logStep("Configuring static assets");
  const staticAssets = await Assets({
    path: assetsPath,
  });

  const bindings: Bindings = {
    DATASETTE_DB: db,
    ASSETS: staticAssets,
    DATASETTE_DB_NAME: options.dbName,
  };
  if (schemaBinding) {
    bindings.DATASETTE_SCHEMA = schemaBinding;
  }
  if (inspectBinding) {
    bindings.DATASETTE_INSPECT_DATA = inspectBinding;
  }
  if (metadataBinding) {
    bindings.DATASETTE_METADATA = metadataBinding;
  }

  logStep("Deploying worker");
  const worker = await Worker(`worker-${options.workerName}`, {
    name: options.workerName,
    entrypoint: finalWorkerEntrypoint,
    compatibilityFlags: ["nodejs_compat"],
    bundle: {
      external: ["bun:sqlite"],
    },
    bindings,
    profile: options.profile!,
    adopt: true,
  });

  console.log(`Worker deployed at: ${worker.url}`);
  logStep("Finalizing Alchemy app");
  await app.finalize();
  logStep(`Done in ${formatDuration(Date.now() - startedAt)}`);
}

function parseDeployArgs(args: string[]): DeployOptions {
  const { values, positionals } = parseArgs({
    args,
    allowPositionals: true,
    strict: false,
    options: {
      name: { type: "string", short: "n" },
      worker: { type: "string" },
      d1: { type: "string" },
      "db-name": { type: "string" },
      profile: { type: "string", short: "p" },
      "imports-dir": { type: "string" },
      metadata: { type: "string" },
      "precompute-inspect": { type: "boolean", default: true },
      "no-precompute-inspect": { type: "boolean" },
    },
  });

  const dbFile = positionals[0];
  if (!dbFile) {
    throw new Error("Missing SQLite database path.\n\nUsage: datasette-ts deploy cloudflare <db-file> [--name <name>]");
  }

  const resolvedDbFile = resolve(dbFile);
  const derivedName = deriveNameFromPath(resolvedDbFile);
  const normalizedName = normalizeResourceName(values.name ?? derivedName);

  const precomputeInspect = values["no-precompute-inspect"] ? false : values["precompute-inspect"] !== false;

  return {
    dbFile: resolvedDbFile,
    dbName: (values["db-name"] as string) ?? values.name ?? derivedName,
    workerName: (values.worker as string) ?? normalizedName,
    d1Name: (values.d1 as string) ?? normalizedName,
    profile: values.profile as string | undefined,
    precomputeInspect,
    importsDir: resolve((values["imports-dir"] as string) ?? DEFAULT_IMPORTS_DIR),
    metadataFile: values.metadata as string | undefined,
  };
}

function deriveNameFromPath(filePath: string): string {
  const base = filePath.split(/[\\/]/).pop() ?? filePath;
  const ext = extname(base);
  const name = ext ? base.slice(0, -ext.length) : base;
  return name || "db";
}

function normalizeResourceName(name: string): string {
  const normalized = name
    .trim()
    .toLowerCase()
    .replace(/[^a-z0-9-]+/g, "-")
    .replace(/-+/g, "-")
    .replace(/^-|-$/g, "");
  return normalized || "db";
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

function logStep(message: string): void {
  console.log(`[datasette-ts] ${message}`);
}

function formatDuration(ms: number): string {
  if (ms < 1000) {
    return `${ms}ms`;
  }
  const seconds = (ms / 1000).toFixed(1);
  return `${seconds}s`;
}

function byteLength(value: string): number {
  if (typeof Buffer !== "undefined") {
    return Buffer.byteLength(value, "utf8");
  }
  return new TextEncoder().encode(value).length;
}

function formatBytes(bytes: number): string {
  if (!Number.isFinite(bytes) || bytes < 0) {
    return "0 B";
  }
  const units = ["B", "KB", "MB", "GB"];
  let value = bytes;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  const rounded = index === 0 ? value.toFixed(0) : value.toFixed(1);
  return `${rounded} ${units[index]}`;
}

type EmbeddedWorkerOptions = {
  baseEntrypoint: string;
  outputDir: string;
  schemaJson: string | null;
  inspectJson: string | null;
  metadataJson: string | null;
  log: (message: string) => void;
};

async function createEmbeddedWorkerEntrypoint(
  options: EmbeddedWorkerOptions,
): Promise<string> {
  const workerDir = join(options.outputDir, WORKER_OVERRIDE_DIR);
  await mkdir(workerDir, { recursive: true });
  const entrypointPath = join(workerDir, "embedded-worker.js");
  const relativeEntrypoint = toPosixPath(relative(workerDir, options.baseEntrypoint));
  const entrypointImport = relativeEntrypoint.startsWith(".")
    ? relativeEntrypoint
    : `./${relativeEntrypoint}`;
  const schemaLiteral = options.schemaJson ? JSON.stringify(options.schemaJson) : "null";
  const inspectLiteral = options.inspectJson ? JSON.stringify(options.inspectJson) : "null";
  const metadataLiteral = options.metadataJson ? JSON.stringify(options.metadataJson) : "null";
  const contents = [
    `import worker from ${JSON.stringify(entrypointImport)};`,
    `const EMBEDDED_SCHEMA = ${schemaLiteral};`,
    `const EMBEDDED_INSPECT = ${inspectLiteral};`,
    `const EMBEDDED_METADATA = ${metadataLiteral};`,
    "",
    "export default {",
    "  fetch(request, env, ctx) {",
    "    let nextEnv = env;",
    "    if (EMBEDDED_SCHEMA || EMBEDDED_INSPECT || EMBEDDED_METADATA) {",
    "      nextEnv = {",
    "        ...env,",
    "        ...(EMBEDDED_SCHEMA ? { DATASETTE_SCHEMA: EMBEDDED_SCHEMA } : {}),",
    "        ...(EMBEDDED_INSPECT ? { DATASETTE_INSPECT_DATA: EMBEDDED_INSPECT } : {}),",
    "        ...(EMBEDDED_METADATA ? { DATASETTE_METADATA: EMBEDDED_METADATA } : {}),",
    "      };",
    "    }",
    "    return worker.fetch(request, nextEnv, ctx);",
    "  },",
    "};",
    "",
  ].join("\n");
  await writeFile(entrypointPath, contents, "utf8");
  options.log(`Embedded worker entrypoint: ${entrypointPath}`);
  return entrypointPath;
}

function toPosixPath(value: string): string {
  return value.replace(/\\/g, "/");
}
