import path from "node:path";
import { readFile } from "node:fs/promises";

import { contentTypeFor } from "./assets.js";
import type { AssetLoader, AssetResponse } from "./assets.js";

export function createNodeAssetLoader(root: string): AssetLoader {
  return {
    async get(pathname: string): Promise<AssetResponse | null> {
      const sanitized = pathname.replace(/^\/+/, "");
      const fullPath = path.join(root, sanitized);
      try {
        const data = await readFile(fullPath);
        return {
          body: data,
          contentType: contentTypeFor(pathname),
        };
      } catch {
        return null;
      }
    },
  };
}
