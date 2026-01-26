import type { DatabaseRegistry } from "../core/registry.js";
import type { Metadata } from "../core/metadata.js";
import type { HashUrlContext } from "./hash-urls.js";
import { resolveDatabaseUrlName } from "./hash-urls.js";

type RobotsConfig = {
  allow_only_index?: boolean;
  disallow?: string[];
  literal?: string;
};

export type BlockRobotsExtraLinesHook = (
  registry: DatabaseRegistry,
  request: Request,
) =>
  | string[]
  | Promise<string[]>
  | (() => Promise<string[]> | string[]);

const extraLinesHooks: BlockRobotsExtraLinesHook[] = [];

export function registerBlockRobotsExtraLines(
  hook: BlockRobotsExtraLinesHook,
): void {
  extraLinesHooks.push(hook);
}

export async function buildRobotsTxt(
  registry: DatabaseRegistry,
  hashContext: HashUrlContext | null,
  metadata: Metadata | null,
  request: Request,
): Promise<string> {
  const config = getRobotsConfig(metadata);
  if (typeof config.literal === "string") {
    return config.literal;
  }

  const lines: string[] = ["User-agent: *"];
  const disallowEntries: string[] = [];
  const seen = new Set<string>();

  if (config.allow_only_index) {
    const databases = registry.listDatabases();
    for (const database of databases) {
      const urlName = await resolveDatabaseUrlName(
        registry,
        database.name,
        hashContext?.useHashedUrls ?? false,
        hashContext?.hashLength,
      );
      const path = `/${urlName}`;
      if (!seen.has(path)) {
        seen.add(path);
        disallowEntries.push(path);
      }
    }
  }

  if (Array.isArray(config.disallow)) {
    for (const entry of config.disallow) {
      if (typeof entry !== "string") {
        continue;
      }
      const trimmed = entry.trim();
      if (!trimmed) {
        continue;
      }
      const normalized = trimmed.startsWith("/") ? trimmed : `/${trimmed}`;
      if (!seen.has(normalized)) {
        seen.add(normalized);
        disallowEntries.push(normalized);
      }
    }
  }

  const hasExplicitRules =
    config.allow_only_index === true ||
    (Array.isArray(config.disallow) && config.disallow.length > 0);
  if (disallowEntries.length === 0 && !hasExplicitRules) {
    disallowEntries.push("/");
  }

  for (const entry of disallowEntries) {
    lines.push(`Disallow: ${entry}`);
  }

  const extraLines = await collectExtraLines(registry, request);
  if (extraLines.length > 0) {
    lines.push(...extraLines);
  }

  return `${lines.join("\n")}\n`;
}

function getRobotsConfig(metadata: Metadata | null): RobotsConfig {
  const raw = metadata?.plugins?.["datasette-block-robots"];
  if (!raw || typeof raw !== "object") {
    return {};
  }
  return raw as RobotsConfig;
}

async function collectExtraLines(
  registry: DatabaseRegistry,
  request: Request,
): Promise<string[]> {
  if (extraLinesHooks.length === 0) {
    return [];
  }
  const lines: string[] = [];
  for (const hook of extraLinesHooks) {
    const result = hook(registry, request);
    const resolved = await resolveHookResult(result);
    if (Array.isArray(resolved)) {
      for (const line of resolved) {
        if (typeof line === "string" && line.trim()) {
          lines.push(line);
        }
      }
    }
  }
  return lines;
}

async function resolveHookResult(
  result:
    | string[]
    | Promise<string[]>
    | (() => Promise<string[]> | string[]),
): Promise<string[] | null> {
  if (typeof result === "function") {
    const inner = result();
    return Promise.resolve(inner);
  }
  return Promise.resolve(result);
}
