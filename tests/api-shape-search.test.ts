import { beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/server/app.js";
import { createNodeAssetLoader } from "../src/http/assets-node.js";
import { DatabaseRegistry } from "../src/core/registry.js";
import { AuthManager } from "../src/core/auth.js";

const FIXTURES_PATH = new URL("../data/fixtures.db", import.meta.url).pathname;
const ASSETS_PATH = new URL("../public", import.meta.url).pathname;

describe("table shapes and search", () => {
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    const registry = new DatabaseRegistry([{ name: "fixtures", filename: FIXTURES_PATH }]);
    const assets = createNodeAssetLoader(ASSETS_PATH);
    const auth = new AuthManager();
    app = createApp(registry, assets, auth);
  });

  it("returns array shape", async () => {
    // Mirrors datasette/tests/test_table_api.py::test_table_shape_array
    const response = await app.request(
      "http://localhost/fixtures/attractions.json?_shape=array",
    );
    expect(response.status).toBe(200);
    const data = await response.json();
    expect(Array.isArray(data)).toBe(true);
    expect(data.length).toBeGreaterThan(0);
  });

  it("returns newline-delimited JSON for _shape=array&_nl=on", async () => {
    // Mirrors datasette/tests/test_table_api.py::test_table_shape_array_nl
    const response = await app.request(
      "http://localhost/fixtures/attractions.json?_shape=array&_nl=on",
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe(
      "application/x-ndjson; charset=utf-8",
    );
    const text = await response.text();
    expect(text.trim().split("\n").length).toBeGreaterThan(0);
  });

  it("filters results with _search", async () => {
    // Mirrors datasette/tests/test_table_api.py search cases (e.g. searchable)
    const response = await app.request(
      "http://localhost/fixtures/attractions.json?_shape=arrays&_search=Hollywood",
    );
    expect(response.status).toBe(200);
    const data = await response.json();
    expect(Array.isArray(data.rows)).toBe(true);
    expect(data.rows.length).toBe(1);
  });
});
