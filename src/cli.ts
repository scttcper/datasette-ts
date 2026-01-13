import { runCloudflareDeploy } from "./cli/deploy-cloudflare.js";
import { runInspectCommand, runServeCommand } from "./cli/serve.js";

// Keep the event loop alive while async resource work completes.
const keepAlive = setInterval(() => {}, 1000);

const mainPromise = main();
mainPromise.catch((error) => {
  console.error(error);
  process.exitCode = 1;
});
mainPromise.finally(() => {
  clearInterval(keepAlive);
});

async function main(): Promise<void> {
  const args = process.argv.slice(2);
  const [command, subcommand] = args;

  const helpFlag = args.includes("--help") || args.includes("-h");

  if (!command || command === "serve" || command.startsWith("-")) {
    if (!command || command.startsWith("-")) {
      if (helpFlag) {
        printHelp();
        return;
      }
    }
    const serveArgs = command === "serve" ? args.slice(1) : args;
    if (serveArgs.includes("--help") || serveArgs.includes("-h")) {
      printServeHelp();
      return;
    }
    await runServeCommand(serveArgs);
    return;
  }

  if (command === "inspect") {
    const inspectArgs = args.slice(1);
    if (inspectArgs.includes("--help") || inspectArgs.includes("-h")) {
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
    const deployArgs = args.slice(2);
    if (deployArgs.includes("--help") || deployArgs.includes("-h")) {
      printDeployHelp();
      return;
    }
    await runCloudflareDeploy(deployArgs);
    return;
  }

  if (command === "help" || command === "--help" || command === "-h") {
    printHelp();
    return;
  }

  console.error(`Unknown command: ${command}`);
  printHelp();
  process.exitCode = 1;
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

Options:
  --db, --db-file <file>  SQLite database file (positional works too)
  --db-name <name>        Datasette database name (default: sqlite basename)
  --worker <name>         Worker name (default: sqlite basename)
  --d1 <name>             D1 database name (default: sqlite basename)
  --profile <name>        Alchemy/Cloudflare profile to use
  --imports-dir <dir>     Output directory for D1 import SQL
  --precompute-inspect    Precompute inspect data (default)
  --no-precompute-inspect Disable inspect precompute`);
}
