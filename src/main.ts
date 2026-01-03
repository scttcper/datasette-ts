import { DatabaseRegistry } from "./core/registry.js";
import { startServer } from "./server/index.js";

const DEFAULT_DB = "data.db";

type CliOptions = {
  databases: { name: string; filename: string }[];
  port?: number;
  hostname?: string;
};

const options = parseArgs(process.argv.slice(2));
const registry = new DatabaseRegistry(options.databases);

await startServer({
  registry,
  port: options.port,
  hostname: options.hostname,
});

console.log(
  `datasette-ts running at http://${options.hostname ?? "127.0.0.1"}:${options.port ?? 8001}`,
);

function parseArgs(args: string[]): CliOptions {
  const databases: { name: string; filename: string }[] = [];
  let port: number | undefined;
  let hostname: string | undefined;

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
    databases.push({ name: deriveName(arg), filename: arg });
  }

  if (databases.length === 0) {
    databases.push({ name: deriveName(DEFAULT_DB), filename: DEFAULT_DB });
  }

  return { databases, port, hostname };
}

function deriveName(path: string): string {
  const parts = path.split(/[\\/]/);
  const last = parts[parts.length - 1] ?? path;
  const name = last.replace(/\.[^/.]+$/, "");
  return name === "" ? "db" : name;
}
