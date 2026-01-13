import { mkdir } from "node:fs/promises";

import { build } from "esbuild";

const shared = {
  bundle: true,
  minify: false,
  sourcemap: true,
  logLevel: "info",
};

const bunExternals = ["bun:sqlite"];
const alchemyExternals = ["alchemy", "alchemy/cloudflare"];
const libsqlExternals = ["@libsql/client"];
const sharedExternals = [...bunExternals, ...alchemyExternals, ...libsqlExternals];

await mkdir("dist", { recursive: true });

await build({
  ...shared,
  entryPoints: ["src/cli.ts"],
  outfile: "dist/cli.js",
  platform: "node",
  format: "esm",
  target: ["node24"],
  banner: {
    js: [
      "#!/usr/bin/env node",
      'import { createRequire } from "node:module";',
      "const require = createRequire(import.meta.url);",
      "",
    ].join("\n"),
  },
  external: sharedExternals,
});

await build({
  ...shared,
  entryPoints: ["src/worker.ts"],
  outfile: "dist/worker.js",
  platform: "neutral",
  format: "esm",
  target: ["es2022"],
  conditions: ["worker", "browser", "module", "import"],
  mainFields: ["browser", "module", "main"],
  external: ["node:*", ...sharedExternals],
});
