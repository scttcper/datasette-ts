import { Hono } from "hono";
import { etag } from "hono/etag";
import { jsxRenderer } from "hono/jsx-renderer";

import { createApiHandler } from "../http/handler.js";
import { createCsvHandler } from "../http/csv.js";
import { handleHtmlRequest } from "../http/html.js";
import type { DatabaseRegistry } from "../core/registry.js";
import type { AssetLoader } from "../http/assets.js";
import { DEFAULT_ACTIONS } from "../core/auth.js";
import type { AuthManager } from "../core/auth.js";
import { resolveHashUrlContext } from "../http/hash-urls.js";
import type { HashUrlContext } from "../http/hash-urls.js";
import { buildRobotsTxt } from "../http/robots.js";

type AppVariables = {
  hashContext: HashUrlContext | null;
};

type AppOptions = {
  appCssHash?: string | null;
  hashUrls?: boolean;
  hashUrlPrefixLength?: number;
  defaultCacheTtlHashedSeconds?: number;
};

export function createApp(
  registry: DatabaseRegistry,
  assets: AssetLoader | undefined,
  auth: AuthManager,
  options: AppOptions = {},
): Hono<{ Variables: AppVariables }> {
  const app = new Hono<{ Variables: AppVariables }>();
  const handler = createApiHandler(registry, auth);
  const csvHandler = createCsvHandler(registry, auth);
  const appCssHref = options.appCssHash
    ? `/-/static/app.css?${options.appCssHash}`
    : "/-/static/app.css";
  const hashConfig = {
    enabled: options.hashUrls ?? false,
    ...(options.hashUrlPrefixLength !== undefined
      ? { hashLength: options.hashUrlPrefixLength }
      : {}),
    ...(options.defaultCacheTtlHashedSeconds !== undefined
      ? { defaultCacheTtlSeconds: options.defaultCacheTtlHashedSeconds }
      : {}),
  };

  app.use("*", etag());

  app.use("*", async (c, next) => {
    const url = new URL(c.req.url);
    const resolution = await resolveHashUrlContext(registry, url, hashConfig);
    if (resolution.notFound) {
      return c.notFound();
    }
    if (resolution.redirectUrl) {
      return c.redirect(resolution.redirectUrl, 302);
    }
    c.set("hashContext", resolution.context);
    await next();
    const headers = c.res.headers;
    const ttlOverride = parseTtlOverride(url.searchParams.get("_ttl"));
    if (ttlOverride) {
      headers.set("cache-control", ttlOverride);
      return;
    }
    if (resolution.context.cacheControl && !headers.has("cache-control")) {
      headers.set("cache-control", resolution.context.cacheControl);
    }
    if (!headers.has("cache-control")) {
      const defaultTtl = resolveDefaultCacheTtl(registry.getMetadata());
      if (defaultTtl !== null) {
        headers.set("cache-control", defaultTtl);
      }
    }
  });

  app.use(
    "*",
    jsxRenderer(({ children }, c) => (
      <html>
        <head>
          <title>{c.get("title") ?? "Datasette TS"}</title>
          <link rel="stylesheet" href={appCssHref} />
          <meta
            name="viewport"
            content="width=device-width, initial-scale=1, shrink-to-fit=no"
          />
          {c.get("alternateJson") ? (
            <link
              rel="alternate"
              type="application/json+datasette"
              href={new URL(c.get("alternateJson"), c.req.url).toString()}
            />
          ) : null}
          {c.get("allowFacet") ? (
            <script>DATASETTE_ALLOW_FACET = true;</script>
          ) : null}
          {c.get("headStyle") ? (
            <style>{c.get("headStyle")}</style>
          ) : null}
        </head>
        <body class={c.get("bodyClass") ?? ""}>
          {children}
          <script
            dangerouslySetInnerHTML={{
              __html: `document.body.addEventListener("click", (ev) => {
  var target = ev.target;
  var detailsClickedWithin = null;
  while (target && target.tagName != "DETAILS") {
    target = target.parentNode;
  }
  if (target && target.tagName == "DETAILS") {
    detailsClickedWithin = target;
  }
  Array.from(document.getElementsByTagName("details"))
    .filter((details) => details.open && details != detailsClickedWithin)
    .forEach((details) => (details.open = false));
});`,
            }}
          ></script>
          {c.get("includeTableJs") ? (
            <script src="/-/static/table.js" defer></script>
          ) : null}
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
    app.get("/-/static/*", async (c) => {
      const rawPath = new URL(c.req.url).pathname;
      const relativePath = rawPath.replace(/^\/-\/static\//, "/");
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

  app.get("/robots.txt", async (c) => {
    const hashContext = c.get("hashContext");
    const body = await buildRobotsTxt(
      registry,
      hashContext,
      registry.getMetadata(),
      c.req.raw,
    );
    return c.text(body, 200, { "content-type": "text/plain; charset=utf-8" });
  });

  app.all("*", async (c) => {
    const path = new URL(c.req.url).pathname;
    const hashContext = c.get("hashContext");
    if (path === "/.json" || path.endsWith(".json")) {
      return handler(c.req.raw, hashContext);
    }
    if (path.endsWith(".csv")) {
      return csvHandler(c.req.raw, hashContext);
    }
    return handleHtmlRequest(c, registry, auth, { hashContext });
  });

  return app;
}

function parseTtlOverride(value: string | null): string | null {
  if (value == null) {
    return null;
  }
  const ttl = Number(value);
  if (!Number.isFinite(ttl) || ttl < 0) {
    return null;
  }
  if (ttl === 0) {
    return "no-store";
  }
  return `public, max-age=${Math.floor(ttl)}`;
}

function resolveDefaultCacheTtl(
  metadata: ReturnType<DatabaseRegistry["getMetadata"]>,
): string | null {
  const configured = metadata?.settings?.default_cache_ttl;
  const ttl = configured === undefined ? 5 : Number(configured);
  if (!Number.isFinite(ttl) || ttl < 0) {
    return null;
  }
  if (ttl === 0) {
    return "no-store";
  }
  return `public, max-age=${Math.floor(ttl)}`;
}
