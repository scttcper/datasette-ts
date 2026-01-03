import { serve } from "@hono/node-server";

import { createApp } from "./app.js";
import type { DatabaseRegistry } from "../core/registry.js";

type NodeServerOptions = {
  registry: DatabaseRegistry;
  port?: number;
  hostname?: string;
};

export function startNodeServer(options: NodeServerOptions) {
  const { registry, port = 8001, hostname = "127.0.0.1" } = options;
  const app = createApp(registry);
  return serve({
    fetch: app.fetch,
    port,
    hostname,
  });
}
