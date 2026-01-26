import { parseArgs } from "node:util";

import { runCloudflareDeploy } from "./cli/deploy-cloudflare.js";
import { runInspectCommand, runServeCommand } from "./cli/serve.js";

const mainPromise = main();
mainPromise.catch((error) => {
  console.error(error);
  process.exitCode = 1;
});

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const parsed = parseArgs({
    args,
    allowPositionals: true,
    strict: false,
    options: {
      help: { type: "boolean", short: "h" },
    },
    tokens: true,
  });
  const [command, subcommand] = parsed.positionals;
  const positionalIndices = (parsed.tokens ?? [])
    .filter((token) => token.kind === "positional")
    .map((token) => token.index)
    .sort((a, b) => a - b);

  if (!command) {
    if (parsed.values.help) {
      printHelp();
      return;
    }
    if (hasHelpFlag(args)) {
      printServeHelp();
      return;
    }
    await runServeCommand(args);
    return;
  }

  if (command === "serve") {
    const serveArgs = dropPositionals(args, positionalIndices, 1);
    if (hasHelpFlag(serveArgs)) {
      printServeHelp();
      return;
    }
    await runServeCommand(serveArgs);
    return;
  }

  if (command === "inspect") {
    const inspectArgs = dropPositionals(args, positionalIndices, 1);
    if (hasHelpFlag(inspectArgs)) {
      printInspectHelp();
      return;
    }
    await runInspectCommand(inspectArgs);
    return;
  }

  if (command === "deploy") {
    if (subcommand !== "cloudflare") {
      printDeployHelp();
      process.exitCode = 1;
      return;
    }
    const deployArgs = dropPositionals(args, positionalIndices, 2);
    if (hasHelpFlag(deployArgs)) {
      printDeployHelp();
      return;
    }
    await runCloudflareDeploy(deployArgs);
    return;
  }

  if (command === "help") {
    printHelp();
    return;
  }

  console.error(`Unknown command: ${command}`);
  printHelp();
  process.exitCode = 1;
}

function dropPositionals(
  args: string[],
  positionalIndices: number[],
  count: number,
): string[] {
  if (count <= 0) {
    return args.slice();
  }
  const remove = new Set(positionalIndices.slice(0, count));
  if (remove.size === 0) {
    return args.slice();
  }
  return args.filter((_, index) => !remove.has(index));
}

function hasHelpFlag(args: string[]): boolean {
  const parsed = parseArgs({
    args,
    allowPositionals: true,
    strict: false,
    options: {
      help: { type: "boolean", short: "h" },
    },
  });
  return parsed.values.help === true;
}

function printHelp(): void {
  console.log(`datasette-ts

Usage:
  datasette-ts [serve] [db...] [options]
  datasette-ts inspect [db...] [options]
  datasette-ts deploy cloudflare <db-file> [options]

Run with --help after a command to see command-specific options.`);
}

function printServeHelp(): void {
  console.log(`datasette-ts serve [db...] [options]

Options:
  --port <number>         Port to listen on (default: 8001)
  --host <hostname>       Hostname to bind (default: 127.0.0.1)
  --metadata <file>       Metadata file (datasette.yaml/json)
  --inspect-file <file>   Inspect data file
  --setting <name> <value> Datasette setting override
  --root                  Enable root token login
  --immutable, -i         Open databases in read-only mode
  --mutable               Open databases in mutable mode`);
}

function printInspectHelp(): void {
  console.log(`datasette-ts inspect [db...] [options]

Options:
  --inspect-file <file>   Write inspect data to a file`);
}

function printDeployHelp(): void {
  console.log(`datasette-ts deploy cloudflare <db-file> [options]

Examples:
  datasette-ts deploy cloudflare ./data.db
  datasette-ts deploy cloudflare ./data.db --name my-app

Options:
  -n, --name <name>       Name for worker and D1 database (default: db filename)
  -p, --profile <name>    Cloudflare profile to use
  --metadata <file>       Metadata file (datasette.yaml/json)

Advanced:
  --worker <name>         Override worker name
  --d1 <name>             Override D1 database name
  --db-name <name>        Override Datasette display name
  --no-precompute-inspect Skip precomputing inspect data`);
}
