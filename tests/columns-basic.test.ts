import { beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/server/app.js";
import { createNodeAssetLoader } from "../src/http/assets-node.js";
import { DatabaseRegistry } from "../src/core/registry.js";
import { AuthManager } from "../src/core/auth.js";

const FIXTURES_PATH = new URL("../data/fixtures.db", import.meta.url).pathname;
const ASSETS_PATH = new URL("../public", import.meta.url).pathname;

describe("column selection", () => {
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    const registry = new DatabaseRegistry([{ name: "fixtures", filename: FIXTURES_PATH }]);
    const assets = createNodeAssetLoader(ASSETS_PATH);
    const auth = new AuthManager();
    app = createApp(registry, assets, auth);
  });

  it("limits columns with _col", async () => {
    // Mirrors datasette/tests/test_table_api.py::test_col_nocol
    const response = await app.request(
      "http://localhost/fixtures/attractions.json?_col=name&_col=rating",
    );
    expect(response.status).toBe(200);
    const data = await response.json();
    expect(data.columns).toEqual(["id", "name", "rating"]);
  });

  it("removes columns with _nocol", async () => {
    // Mirrors datasette/tests/test_table_api.py::test_col_nocol
    const response = await app.request(
      "http://localhost/fixtures/attractions.json?_nocol=city_id",
    );
    expect(response.status).toBe(200);
    const data = await response.json();
    expect(data.columns).toEqual(["id", "name", "rating"]);
  });
});
