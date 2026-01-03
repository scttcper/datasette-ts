import { serve } from "@hono/node-server";

import { createApp } from "./app.js";
import { createNodeAssetLoader } from "../http/assets-node.js";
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
  const assets = createNodeAssetLoader(new URL("../../public", import.meta.url).pathname);
  const app = createApp(registry, assets, auth);
  return serve({
    fetch: app.fetch,
    port,
    hostname,
  });
}
