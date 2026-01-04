import { beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/server/app.js";
import { createNodeAssetLoader } from "../src/http/assets-node.js";
import { DatabaseRegistry } from "../src/core/registry.js";
import { AuthManager } from "../src/core/auth.js";

const FIXTURES_PATH = new URL("../data/fixtures.db", import.meta.url).pathname;
const ASSETS_PATH = new URL("../public", import.meta.url).pathname;

describe("basic JSON API", () => {
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    const registry = new DatabaseRegistry([{ name: "fixtures", filename: FIXTURES_PATH }]);
    const assets = createNodeAssetLoader(ASSETS_PATH);
    const auth = new AuthManager();
    app = createApp(registry, assets, auth);
  });

  it("serves the instance index", async () => {
    // Mirrors datasette/tests/test_api.py::test_homepage
    const response = await app.request("http://localhost/.json");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe(
      "application/json; charset=utf-8",
    );
    const data = await response.json();
    expect(data.ok).toBe(true);
    expect(Array.isArray(data.databases)).toBe(true);
    const fixtures = data.databases.find((db: { name: string }) => db.name === "fixtures");
    expect(fixtures).toBeDefined();
  });

  it("serves the database JSON", async () => {
    // Mirrors datasette/tests/test_api.py::test_database_page
    const response = await app.request("http://localhost/fixtures.json");
    expect(response.status).toBe(200);
    const data = await response.json();
    expect(data.database).toBe("fixtures");
    expect(Array.isArray(data.tables)).toBe(true);
  });

  it("serves a table JSON listing", async () => {
    // Mirrors datasette/tests/test_table_api.py::test_table
    // Uses the local fixtures schema (attractions) instead of simple_primary_key.
    const response = await app.request("http://localhost/fixtures/attractions.json");
    expect(response.status).toBe(200);
    const data = await response.json();
    expect(data.ok).toBe(true);
    expect(Array.isArray(data.rows)).toBe(true);
  });
});
