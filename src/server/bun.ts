import { createApp } from "./app.js";
import type { DatabaseRegistry } from "../core/registry.js";

type BunServerOptions = {
  registry: DatabaseRegistry;
  port?: number;
  hostname?: string;
};

export function startBunServer(options: BunServerOptions): void {
  const { registry, port = 8001, hostname = "127.0.0.1" } = options;
  const app = createApp(registry);

  Bun.serve({
    port,
    hostname,
    fetch: app.fetch,
  });
}
