import { stat } from "node:fs/promises";

import alchemy from "alchemy";
import { Assets, D1Database, Worker } from "alchemy/cloudflare";
import type { Bindings } from "alchemy/cloudflare";
import {
  dumpSqliteForD1,
  loadInspectDataFromFile,
  loadSchemaFromFile,
} from "./scripts/cloudflare-deploy-helpers.mjs";


const app = await alchemy("datasette-ts");

const databaseName = process.env.DATASETTE_DB_NAME ?? "fixtures";
const dbFile = process.env.DATASETTE_DB_FILE ?? "./data/fixtures.db";
const precomputeInspect = parseBooleanFlag(process.env.DATASETTE_PRECOMPUTE_INSPECT, true);
const dbFileInfo = await stat(dbFile).catch(() => null);
if (!dbFileInfo) {
  throw new Error(`DATASETTE_DB_FILE not found: ${dbFile}`);
}
const importFile = await dumpSqliteForD1({
  dbFile,
  outputDir: "./imports",
  outputName: databaseName,
});
const schema = await loadSchemaFromFile(dbFile);
const inspectData = precomputeInspect
  ? await loadInspectDataFromFile(dbFile, databaseName)
  : null;

const db = await D1Database("datasette-db", {
  name: "datasette-db",
  importFiles: [importFile],
});

const staticAssets = await Assets({
  path: "./public",
});

const bindings: Bindings = {
  DATASETTE_DB: db,
  ASSETS: staticAssets,
  DATASETTE_DB_NAME: databaseName,
  DATASETTE_SCHEMA: JSON.stringify({ [databaseName]: schema }),
};
if (inspectData) {
  bindings.DATASETTE_INSPECT_DATA = JSON.stringify(inspectData);
}

const worker = await Worker("datasette-ts", {
  entrypoint: "./src/worker.ts",
  compatibilityFlags: ["nodejs_compat"],
  bundle: {
    external: ["bun:sqlite"],
  },
  bindings,
});

console.log(`Worker deployed at: ${worker.url}`);
await app.finalize();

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
