import { Hono } from "hono";

import { jsxRenderer } from "hono/jsx-renderer";

import { createApiHandler } from "../http/handler.js";
import { createCsvHandler } from "../http/csv.js";
import { handleHtmlRequest } from "../http/html.js";
import type { DatabaseRegistry } from "../core/registry.js";
import type { AssetLoader } from "../http/assets.js";
import { DEFAULT_ACTIONS } from "../core/auth.js";
import type { AuthManager } from "../core/auth.js";

export function createApp(
  registry: DatabaseRegistry,
  assets: AssetLoader | undefined,
  auth: AuthManager,
): Hono {
  const app = new Hono();
  const handler = createApiHandler(registry, auth);
  const csvHandler = createCsvHandler(registry, auth);

  app.use(
    "*",
    jsxRenderer(({ children }) => (
      <html>
        <head>
          <meta charSet="utf-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1" />
          <title>Datasette TS</title>
          <link rel="stylesheet" href="/static/app.css" />
        </head>
        <body>
          {children}
          <script src="/static/table.js" defer></script>
        </body>
      </html>
    )),
  );

  if (assets) {
    app.get("/static/*", async (c) => {
      const rawPath = new URL(c.req.url).pathname;
      const relativePath = rawPath.replace(/^\/static\//, "/");
      const asset = await assets.get(relativePath);
      if (!asset) {
        return c.notFound();
      }
      return new Response(asset.body as BodyInit, {
        headers: {
          "content-type": asset.contentType,
        },
      });
    });
  }

  app.get("/-/auth-token", (c) => {
    const token = c.req.query("token");
    if (!token) {
      return c.text("Missing token", 400);
    }
    const actor = auth.validateToken(token);
    if (!actor) {
      return c.text("Invalid token", 403);
    }
    const headers = new Headers();
    headers.set(
      "set-cookie",
      `ds_actor=${encodeURIComponent(token)}; Path=/; HttpOnly; SameSite=Lax`,
    );
    headers.set("location", "/");
    return new Response(null, { status: 302, headers });
  });

  app.get("/-/actor", (c) => {
    const actor = auth.actorFromRequest(c.req.raw);
    return c.json({ actor });
  });

  app.get("/-/permissions", (c) => {
    const actor = auth.actorFromRequest(c.req.raw);
    const permissions = DEFAULT_ACTIONS.map((action) => ({
      action,
      allowed: auth.allowed(action, { type: "instance" }, actor),
    }));
    return c.json({ actor, permissions });
  });

  app.all("*", async (c) => {
    const path = new URL(c.req.url).pathname;
    if (path === "/.json" || path.endsWith(".json")) {
      return handler(c.req.raw);
    }
    if (path.endsWith(".csv")) {
      return csvHandler(c.req.raw);
    }
    return handleHtmlRequest(c, registry, auth);
  });

  return app;
}
