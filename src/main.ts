import { DatabaseRegistry } from "./core/registry.js";
import { loadMetadata } from "./core/metadata.js";
import { AuthManager } from "./core/auth.js";
import { startServer } from "./server/index.js";

const DEFAULT_DB = "data.db";

type CliOptions = {
  databases: { name: string; filename: string }[];
  metadata?: Awaited<ReturnType<typeof loadMetadata>> | null;
  port?: number;
  hostname?: string;
  root?: boolean;
};

const options = await parseArgs(process.argv.slice(2));
const registry = new DatabaseRegistry(options.databases, options.metadata ?? null);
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
  const databases: { name: string; filename: string }[] = [];
  let port: number | undefined;
  let hostname: string | undefined;
  let metadataFile: string | undefined;
  let root = false;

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
    if (arg === "--root") {
      root = true;
      continue;
    }
    databases.push({ name: deriveName(arg), filename: arg });
  }

  if (databases.length === 0) {
    databases.push({ name: deriveName(DEFAULT_DB), filename: DEFAULT_DB });
  }

  const metadata = await loadMetadata(metadataFile);
  const result: CliOptions = { databases, root };
  if (port !== undefined) {
    result.port = port;
  }
  if (hostname !== undefined) {
    result.hostname = hostname;
  }
  if (metadata !== undefined) {
    result.metadata = metadata;
  }
  return result;
}

function deriveName(path: string): string {
  const parts = path.split(/[\\/]/);
  const last = parts[parts.length - 1] ?? path;
  const name = last.replace(/\.[^/.]+$/, "");
  return name === "" ? "db" : name;
}
