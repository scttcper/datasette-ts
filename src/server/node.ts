import { fileURLToPath } from "node:url";

import { serve } from "@hono/node-server";

import { createApp } from "./app.js";
import { createNodeAssetLoader } from "../http/assets-node.js";
import { computeAppCssHash } from "../http/app-css-hash-node.js";
import type { DatabaseRegistry } from "../core/registry.js";
import type { AuthManager } from "../core/auth.js";

type NodeServerOptions = {
  registry: DatabaseRegistry;
  auth: AuthManager;
  port?: number;
  hostname?: string;
};

export function startNodeServer(options: NodeServerOptions) {
  const { registry, auth, port = 8001, hostname = "127.0.0.1" } = options;
  const assetsRoot = fileURLToPath(new URL("../../public", import.meta.url));
  const assets = createNodeAssetLoader(assetsRoot);
  const appCssHash = computeAppCssHash(assetsRoot);
  const app = createApp(registry, assets, auth, { appCssHash });
  return serve({
    fetch: app.fetch,
    port,
    hostname,
  });
}
