import { fileURLToPath } from "node:url";

import { createApp } from "./app.js";
import { createNodeAssetLoader } from "../http/assets-node.js";
import { computeAppCssHash } from "../http/app-css-hash-node.js";
import type { DatabaseRegistry } from "../core/registry.js";
import type { AuthManager } from "../core/auth.js";

type BunServerOptions = {
  registry: DatabaseRegistry;
  auth: AuthManager;
  port?: number;
  hostname?: string;
};

export function startBunServer(options: BunServerOptions): void {
  const { registry, auth, port = 8001, hostname = "127.0.0.1" } = options;
  const assetsRoot = fileURLToPath(new URL("../../public", import.meta.url));
  const assets = createNodeAssetLoader(assetsRoot);
  const appCssHash = computeAppCssHash(assetsRoot);
  const app = createApp(registry, assets, auth, { appCssHash });

  Bun.serve({
    port,
    hostname,
    fetch: app.fetch,
  });
}
