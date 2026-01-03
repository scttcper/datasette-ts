import { createApp } from "./app.js";
import { createNodeAssetLoader } from "../http/assets-node.js";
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
  const assets = createNodeAssetLoader(new URL("../../public", import.meta.url).pathname);
  const app = createApp(registry, assets, auth);

  Bun.serve({
    port,
    hostname,
    fetch: app.fetch,
  });
}
