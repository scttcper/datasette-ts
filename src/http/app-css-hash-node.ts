import path from "node:path";
import { readFileSync } from "node:fs";
import { createHash } from "node:crypto";

export function computeAppCssHash(root: string): string | null {
  try {
    const css = readFileSync(path.join(root, "app.css"));
    return createHash("sha1").update(css).digest("hex").slice(0, 6);
  } catch {
    return null;
  }
}
