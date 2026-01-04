import { stat } from "node:fs/promises";
import { join } from "node:path";

import { DatabaseRegistry } from "./core/registry.js";
import { loadInspectData } from "./core/inspect.js";
import { loadMetadata } from "./core/metadata.js";
import { AuthManager } from "./core/auth.js";
import { startServer } from "./server/index.js";

const DEFAULT_DB = "data.db";

type CliOptions = {
  databases: { name: string; filename: string; mutable?: boolean }[];
  metadata?: Awaited<ReturnType<typeof loadMetadata>> | null;
  inspectData?: Awaited<ReturnType<typeof loadInspectData>> | null;
  port?: number;
  hostname?: string;
  root?: boolean;
  mutable?: boolean;
};

const options = await parseArgs(process.argv.slice(2));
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

async function parseArgs(args: string[]): Promise<CliOptions> {
  const databasePaths: string[] = [];
  let port: number | undefined;
  let hostname: string | undefined;
  let metadataFile: string | undefined;
  let inspectFile: string | undefined;
  let root = false;
  let mutable = true;

  for (let index = 0; index < args.length; index += 1) {
    const arg = args[index];
    if (!arg) {
      continue;
    }
    if (arg === "--port") {
      const value = args[index + 1];
      if (value) {
        port = Number(value);
        index += 1;
      }
      continue;
    }
    if (arg === "--host") {
      const value = args[index + 1];
      if (value) {
        hostname = value;
        index += 1;
      }
      continue;
    }
    if (arg === "--metadata") {
      const value = args[index + 1];
      if (value) {
        metadataFile = value;
        index += 1;
      }
      continue;
    }
    if (arg === "--inspect-file") {
      const value = args[index + 1];
      if (value) {
        inspectFile = value;
        index += 1;
      }
      continue;
    }
    if (arg === "--root") {
      root = true;
      continue;
    }
    if (arg === "--immutable") {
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
    result.metadata = metadata;
  }
  if (inspectData !== undefined) {
    result.inspectData = inspectData;
  }
  return result;
}

function deriveName(path: string): string {
  const parts = path.split(/[\\/]/);
  const last = parts[parts.length - 1] ?? path;
  const name = last.replace(/\.[^/.]+$/, "");
  return name === "" ? "db" : name;
}
