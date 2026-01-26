import { runCloudflareDeploy } from "./cli/deploy-cloudflare.js";
import { runInspectCommand, runServeCommand } from "./cli/serve.js";

const argv = process.argv.slice(2);
if (argv[0] === "inspect") {
  await runInspectCommand(argv.slice(1));
  process.exit(0);
}

if (argv[0] === "deploy") {
  if (argv[1] !== "cloudflare") {
    console.error("Unknown deploy target. Try: deploy cloudflare <db-file>");
    process.exit(1);
  }
  await runCloudflareDeploy(argv.slice(2));
  process.exit(0);
}

await runServeCommand(argv);
