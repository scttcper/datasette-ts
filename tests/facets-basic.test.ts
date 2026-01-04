import { beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/server/app.js";
import { createNodeAssetLoader } from "../src/http/assets-node.js";
import { DatabaseRegistry } from "../src/core/registry.js";
import { AuthManager } from "../src/core/auth.js";

const FIXTURES_PATH = new URL("../data/fixtures.db", import.meta.url).pathname;
const ASSETS_PATH = new URL("../public", import.meta.url).pathname;

describe("facets", () => {
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    const registry = new DatabaseRegistry([{ name: "fixtures", filename: FIXTURES_PATH }]);
    const assets = createNodeAssetLoader(ASSETS_PATH);
    const auth = new AuthManager();
    app = createApp(registry, assets, auth);
  });

  it("returns facet results for a column", async () => {
    // Mirrors datasette/tests/test_facets.py::test_facet
    const response = await app.request(
      "http://localhost/fixtures/attractions.json?_facet=city_id",
    );
    expect(response.status).toBe(200);
    const data = await response.json();
    expect(data.facet_results).toBeTruthy();
    expect(data.facet_results.results.city_id).toBeTruthy();
    expect(Array.isArray(data.facet_results.results.city_id.results)).toBe(true);
  });
});
