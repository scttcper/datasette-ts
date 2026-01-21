import path from "node:path";
import { existsSync } from "node:fs";
import { fileURLToPath } from "node:url";

const DEFAULT_ROOT_SEARCH_DEPTH = 6;

export function resolveAssetsRoot(importUrl: string): string {
  const startDir = path.dirname(fileURLToPath(importUrl));
  let current = startDir;
  for (let index = 0; index < DEFAULT_ROOT_SEARCH_DEPTH; index += 1) {
    const candidate = path.join(current, "package.json");
    if (existsSync(candidate)) {
      return path.join(current, "public");
    }
    const parent = path.dirname(current);
    if (parent === current) {
      break;
    }
    current = parent;
  }
  return path.join(startDir, "public");
}
