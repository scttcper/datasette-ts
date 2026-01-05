import { runInspectCommand, runServeCommand } from "./cli/serve.js";

const argv = process.argv.slice(2);
if (argv[0] === "inspect") {
  await runInspectCommand(argv.slice(1));
  process.exit(0);
}

await runServeCommand(argv);
