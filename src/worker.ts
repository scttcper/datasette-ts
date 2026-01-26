import type { D1Database } from "./db/sqlite/types.js";
import type { DatabaseSchema } from "./db/introspection.js";
import { createApp } from "./server/app.js";
import { DatabaseRegistry } from "./core/registry.js";
import { AuthManager } from "./core/auth.js";
type Env = {
  DATASETTE_DB: D1Database;
  DATASETTE_DB_NAME?: string;
  ASSETS: AssetBinding;
  DATASETTE_SCHEMA?: string;
  DATASETTE_INSPECT_DATA?: string;
  DATASETTE_HASH_URLS?: string;
  DATASETTE_METADATA?: string;
};

let cachedApp: ReturnType<typeof createApp> | null = null;
let cachedAppCssHash: string | null | undefined = undefined;
let cachedHashUrlsEnabled: boolean | undefined = undefined;

export default {
  async fetch(request: Request, env: Env) {
    const url = new URL(request.url);
    if (url.pathname.startsWith("/static/") || url.pathname.startsWith("/-/static/")) {
      const assetPath = url.pathname.replace(/^\/-?\/?static\//, "/");
      const assetUrl = new URL(request.url);
      assetUrl.pathname = assetPath;
      const assetRequest = new Request(assetUrl, request);
      return env.ASSETS.fetch(assetRequest);
    }
    if (!cachedApp) {
      if (cachedAppCssHash === undefined) {
        cachedAppCssHash = await computeAppCssHash(env, url);
      }
      if (cachedHashUrlsEnabled === undefined) {
        cachedHashUrlsEnabled = parseBooleanEnv(env.DATASETTE_HASH_URLS, true);
      }
      const databaseName = env.DATASETTE_DB_NAME ?? "db";
      const schemaOverrides = parseSchemaOverrides(env.DATASETTE_SCHEMA);
      const inspectData = parseInspectData(env.DATASETTE_INSPECT_DATA);
      const metadata = parseMetadata(env.DATASETTE_METADATA);
      const registry = new DatabaseRegistry(
        [
          {
            name: databaseName,
            filename: ":memory:",
            d1: env.DATASETTE_DB,
          },
        ],
        metadata,
        inspectData,
        schemaOverrides,
      );
      const auth = new AuthManager();
      cachedApp = createApp(registry, undefined, auth, {
        appCssHash: cachedAppCssHash,
        hashUrls: cachedHashUrlsEnabled,
      });
    }
    return cachedApp.fetch(request, env);
  },
};

type AssetBinding = {
  fetch(request: Request): Promise<Response>;
};

function parseSchemaOverrides(raw?: string): Record<string, DatabaseSchema> | null {
  if (!raw) {
    return null;
  }
  try {
    return JSON.parse(raw) as Record<string, DatabaseSchema>;
  } catch {
    return null;
  }
}

type InspectData = Record<
  string,
  {
    hash?: string;
    size?: number;
    file?: string;
    tables?: Record<string, { count?: number }>;
  }
>;

function parseInspectData(raw?: string): InspectData | null {
  if (!raw) {
    return null;
  }
  try {
    return JSON.parse(raw) as InspectData;
  } catch {
    return null;
  }
}

function parseBooleanEnv(value: string | undefined, fallback: boolean): boolean {
  if (value === undefined) {
    return fallback;
  }
  return ["1", "true", "on", "yes"].includes(value.toLowerCase());
}

function parseMetadata(raw?: string): Record<string, unknown> | null {
  if (!raw) {
    return null;
  }
  try {
    return JSON.parse(raw) as Record<string, unknown>;
  } catch {
    return null;
  }
}

async function computeAppCssHash(env: Env, requestUrl: URL): Promise<string | null> {
  const assetUrl = new URL(requestUrl);
  assetUrl.pathname = "/app.css";
  assetUrl.search = "";
  const response = await env.ASSETS.fetch(new Request(assetUrl.toString()));
  if (!response.ok) {
    return null;
  }
  const data = await response.arrayBuffer();
  const digest = await crypto.subtle.digest("SHA-1", data);
  const hash = Array.from(new Uint8Array(digest))
    .map((byte) => byte.toString(16).padStart(2, "0"))
    .join("");
  return hash.slice(0, 6);
}
