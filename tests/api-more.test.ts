import { beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/server/app.js";
import { createNodeAssetLoader } from "../src/http/assets-node.js";
import { DatabaseRegistry } from "../src/core/registry.js";
import { AuthManager } from "../src/core/auth.js";

const FIXTURES_PATH = new URL("../data/fixtures.db", import.meta.url).pathname;
const ASSETS_PATH = new URL("../public", import.meta.url).pathname;

describe("additional API shapes and labels", () => {
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    const registry = new DatabaseRegistry([{ name: "fixtures", filename: FIXTURES_PATH }]);
    const assets = createNodeAssetLoader(ASSETS_PATH);
    const auth = new AuthManager();
    app = createApp(registry, assets, auth);
  });

  it("returns objects shape", async () => {
    // Mirrors datasette/tests/test_table_api.py::test_table_shape_objects
    const response = await app.request(
      "http://localhost/fixtures/attractions.json?_shape=objects",
    );
    expect(response.status).toBe(200);
    const data = await response.json();
    expect(Array.isArray(data.rows)).toBe(true);
  });

  it("returns object shape keyed by primary key", async () => {
    // Mirrors datasette/tests/test_table_api.py::test_table_shape_object
    const response = await app.request(
      "http://localhost/fixtures/attractions.json?_shape=object",
    );
    expect(response.status).toBe(200);
    const data = await response.json();
    expect(typeof data).toBe("object");
    expect(data["1"]).toBeTruthy();
  });

  it("returns arrayfirst shape", async () => {
    // Mirrors datasette/tests/test_table_api.py::test_table_shape_arrayfirst
    const response = await app.request(
      "http://localhost/fixtures/attractions.json?_shape=arrayfirst",
    );
    expect(response.status).toBe(200);
    const data = await response.json();
    expect(Array.isArray(data)).toBe(true);
    expect(data.slice(0, 2)).toEqual([1, 2]);
  });

  it("expands labels when _labels=on", async () => {
    // Mirrors datasette/tests/test_table_api.py::test_table_shape_arrays (labels variant)
    const response = await app.request(
      "http://localhost/fixtures/attractions.json?_labels=on",
    );
    expect(response.status).toBe(200);
    const data = await response.json();
    expect(Array.isArray(data.expanded_columns)).toBe(true);
    expect(data.expanded_columns).toContain("city_id");
    const cityIndex = data.columns?.indexOf("city_id");
    expect(cityIndex).toBeGreaterThan(-1);
    const first = data.rows?.[0]?.[cityIndex];
    expect(first).toBeTruthy();
    expect(first.label).toBeTruthy();
  });

  it("serves SQL query JSON on database endpoint", async () => {
    // Mirrors datasette/tests/test_api.py::test_query_json
    const response = await app.request(
      "http://localhost/fixtures.json?sql=select+1+as+one",
    );
    expect(response.status).toBe(200);
    const data = await response.json();
    expect(Array.isArray(data.rows)).toBe(true);
    expect(data.rows[0]?.one).toBe(1);
  });
});
