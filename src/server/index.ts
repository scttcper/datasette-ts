type BunGlobal = {
  Bun?: unknown;
};

export async function startServer(options: {
  registry: import("../core/registry.js").DatabaseRegistry;
  auth: import("../core/auth.js").AuthManager;
  port?: number;
  hostname?: string;
  hashUrls?: boolean;
}): Promise<unknown> {
  const isBun = typeof (globalThis as BunGlobal).Bun !== "undefined";
  if (isBun) {
    const mod = await import("./bun.js");
    return mod.startBunServer(options);
  }

  const mod = await import("./node.js");
  return mod.startNodeServer(options);
}
