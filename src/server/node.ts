import { serve } from "@hono/node-server";

import { createApp } from "./app.js";
import { createNodeAssetLoader } from "../http/assets-node.js";
import { computeAppCssHash } from "../http/app-css-hash-node.js";
import type { DatabaseRegistry } from "../core/registry.js";
import type { AuthManager } from "../core/auth.js";
import { resolveAssetsRoot } from "./assets-root.js";

type NodeServerOptions = {
  registry: DatabaseRegistry;
  auth: AuthManager;
  port?: number;
  hostname?: string;
  hashUrls?: boolean;
};

export function startNodeServer(options: NodeServerOptions) {
  const { registry, auth, port = 8001, hostname = "127.0.0.1", hashUrls } = options;
  const assetsRoot = resolveAssetsRoot(import.meta.url);
  const assets = createNodeAssetLoader(assetsRoot);
  const appCssHash = computeAppCssHash(assetsRoot);
  const resolvedHashUrls = hashUrls ?? registry.getMetadata()?.settings?.hash_urls === true;
  const app = createApp(registry, assets, auth, { appCssHash, hashUrls: resolvedHashUrls });
  return serve({
    fetch: app.fetch,
    port,
    hostname,
  });
}
