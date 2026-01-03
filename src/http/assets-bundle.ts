import type { AssetLoader, AssetResponse } from "./assets.js";
import { contentTypeFor } from "./assets.js";

const bundledAssets: Record<string, string> = {
  "/static/app.css": "/* replaced at bundle time */",
};

export const bundledAssetLoader: AssetLoader = {
  async get(pathname: string): Promise<AssetResponse | null> {
    const asset = bundledAssets[pathname];
    if (!asset) {
      return null;
    }
    return {
      body: asset,
      contentType: contentTypeFor(pathname),
    };
  },
};
