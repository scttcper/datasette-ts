import { stat, writeFile } from "node:fs/promises";
import { join } from "node:path";

import { DatabaseRegistry } from "../core/registry.js";
import { inspectDatabases, loadInspectData } from "../core/inspect.js";
import { loadMetadata } from "../core/metadata.js";
import { AuthManager } from "../core/auth.js";
import { startServer } from "../server/index.js";

const DEFAULT_DB = "data.db";

type CliOptions = {
  databases: { name: string; filename: string; mutable?: boolean }[];
  metadata?: Awaited<ReturnType<typeof loadMetadata>> | null;
  inspectData?: Awaited<ReturnType<typeof loadInspectData>> | null;
  port?: number;
  hostname?: string;
  root?: boolean;
  mutable?: boolean;
  settings?: Record<string, string>;
};

export async function runServeCommand(args: string[]): Promise<void> {
  const options = await parseArgs(args);
  const registry = new DatabaseRegistry(
    options.databases,
    options.metadata ?? null,
    options.inspectData ?? null,
  );
  const auth = new AuthManager(
    options.root !== undefined ? { rootEnabled: options.root } : undefined,
  );
  const rootToken = options.root ? auth.enableRoot() : null;

  const serverOptions: Parameters<typeof startServer>[0] = { registry, auth };
  if (options.port !== undefined) {
    serverOptions.port = options.port;
  }
  if (options.hostname !== undefined) {
    serverOptions.hostname = options.hostname;
  }
  await startServer(serverOptions);

  console.log(
    `datasette-ts running at http://${options.hostname ?? "127.0.0.1"}:${options.port ?? 8001}`,
  );
  if (rootToken) {
    const host = options.hostname ?? "127.0.0.1";
    const port = options.port ?? 8001;
    console.log(
      `Root login URL: http://${host}:${port}/-/auth-token?token=${rootToken}`,
    );
  }
}

export async function runInspectCommand(args: string[]): Promise<void> {
  const databasePaths: string[] = [];
  let inspectFile: string | undefined;
  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (!arg) {
      continue;
    }
    const parsedArg = parseNamedArg(arg, args[index + 1]);
    if (parsedArg?.key === "inspect-file") {
      if (parsedArg.value) {
        inspectFile = parsedArg.value;
        if (!arg.includes("=")) {
          index += 1;
        }
      }
      continue;
    }
    databasePaths.push(arg);
  }

  if (databasePaths.length === 0) {
    databasePaths.push(DEFAULT_DB);
  }

  const data = await inspectDatabases(databasePaths);
  const json = JSON.stringify(data, null, 2);
  if (inspectFile) {
    await writeFile(inspectFile, json, "utf8");
    return;
  }
  process.stdout.write(`${json}\n`);
}

async function parseArgs(args: string[]): Promise<CliOptions> {
  const databasePaths: string[] = [];
  let port: number | undefined;
  let hostname: string | undefined;
  let metadataFile: string | undefined;
  let inspectFile: string | undefined;
  let root = false;
  let mutable = true;
  const settings: Record<string, string> = {};

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (!arg) {
      continue;
    }
    const parsedArg = parseNamedArg(arg, args[index + 1]);
    if (parsedArg?.key === "port") {
      if (parsedArg.value) {
        port = Number(parsedArg.value);
        if (!arg.includes("=")) {
          index += 1;
        }
      }
      continue;
    }
    if (parsedArg?.key === "host") {
      if (parsedArg.value) {
        hostname = parsedArg.value;
        if (!arg.includes("=")) {
          index += 1;
        }
      }
      continue;
    }
    if (parsedArg?.key === "metadata") {
      if (parsedArg.value) {
        metadataFile = parsedArg.value;
        if (!arg.includes("=")) {
          index += 1;
        }
      }
      continue;
    }
    if (parsedArg?.key === "inspect-file") {
      if (parsedArg.value) {
        inspectFile = parsedArg.value;
        if (!arg.includes("=")) {
          index += 1;
        }
      }
      continue;
    }
    if (parsedArg?.key === "setting") {
      const { key, value, consumed } = parseSettingArg(
        parsedArg.value,
        args,
        index,
        arg.includes("="),
      );
      if (key && value !== undefined) {
        settings[key] = value;
        index += consumed;
      }
      continue;
    }
    if (arg === "--root") {
      root = true;
      continue;
    }
    if (arg === "--immutable" || arg === "-i") {
      mutable = false;
      continue;
    }
    if (arg === "--mutable") {
      mutable = true;
      continue;
    }
    databasePaths.push(arg);
  }

  if (databasePaths.length === 0) {
    databasePaths.push(DEFAULT_DB);
  }
  const databases = databasePaths.map((filename) => ({
    name: deriveName(filename),
    filename,
    mutable,
  }));

  const metadata = await loadMetadata(metadataFile);
  const mergedMetadata = mergeSettings(metadata, settings);
  if (!inspectFile) {
    const defaultInspect = join(process.cwd(), "inspect-data.json");
    try {
      await stat(defaultInspect);
      inspectFile = defaultInspect;
    } catch {
      inspectFile = undefined;
    }
  }
  const inspectData = await loadInspectData(inspectFile);
  const result: CliOptions = { databases, root, mutable };
  if (port !== undefined) {
    result.port = port;
  }
  if (hostname !== undefined) {
    result.hostname = hostname;
  }
  if (metadata !== undefined) {
    result.metadata = mergedMetadata;
  }
  if (inspectData !== undefined) {
    result.inspectData = inspectData;
  }
  if (Object.keys(settings).length > 0) {
    result.settings = settings;
  }
  return result;
}

function deriveName(path: string): string {
  const parts = path.split(/[\\/]/);
  const last = parts[parts.length - 1] ?? path;
  const name = last.replace(/\.[^/.]+$/, "");
  return name === "" ? "db" : name;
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

function parseSettingArg(
  value: string | undefined,
  args: string[],
  index: number,
  inlineArg: boolean,
): { key: string | null; value: string | undefined; consumed: number } {
  if (!value) {
    return { key: null, value: undefined, consumed: 0 };
  }
  const inline = value.split("=");
  if (inline.length >= 2) {
    const [key, ...rest] = inline;
    return { key, value: rest.join("="), consumed: inlineArg ? 0 : 1 };
  }
  const nextValue = args[index + 2];
  return { key: value, value: nextValue, consumed: 1 };
}

function mergeSettings(
  metadata: Awaited<ReturnType<typeof loadMetadata>> | null,
  settings: Record<string, string>,
): Awaited<ReturnType<typeof loadMetadata>> | null {
  if (!metadata && Object.keys(settings).length === 0) {
    return metadata;
  }
  const result = metadata ? { ...metadata } : {};
  if (Object.keys(settings).length === 0) {
    return result;
  }
  const existingSettings =
    result.settings && typeof result.settings === "object" ? result.settings : {};
  result.settings = { ...existingSettings };
  for (const [key, value] of Object.entries(settings)) {
    result.settings[key] = coerceSettingValue(value);
  }
  return result;
}

function coerceSettingValue(value: string): number | string {
  const numberValue = Number(value);
  if (Number.isFinite(numberValue)) {
    return numberValue;
  }
  return value;
}
