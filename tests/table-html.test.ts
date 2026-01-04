import { beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/server/app.js";
import { createNodeAssetLoader } from "../src/http/assets-node.js";
import { DatabaseRegistry } from "../src/core/registry.js";
import { AuthManager } from "../src/core/auth.js";

const FIXTURES_PATH = new URL("../data/fixtures.db", import.meta.url).pathname;
const ASSETS_PATH = new URL("../public", import.meta.url).pathname;

describe("table HTML", () => {
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    const registry = new DatabaseRegistry([{ name: "fixtures", filename: FIXTURES_PATH }]);
    const assets = createNodeAssetLoader(ASSETS_PATH);
    const auth = new AuthManager();
    app = createApp(registry, assets, auth);
  });

  it("renders table page with row links", async () => {
    // Mirrors datasette/tests/test_table_html.py::test_table_page
    const response = await app.request("http://localhost/fixtures/attractions");
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('class="rows-and-columns"');
    expect(html).toContain('/fixtures/attractions/');
  });

  it("includes View and edit SQL link", async () => {
    // Mirrors datasette/tests/test_table_html.py::test_view_and_edit_sql
    const response = await app.request("http://localhost/fixtures/attractions");
    const html = await response.text();
    expect(html).toContain("View and edit SQL");
    expect(html).toContain("/fixtures?sql=");
  });

  it("includes export links", async () => {
    // Mirrors datasette/tests/test_table_html.py::test_export_links
    const response = await app.request("http://localhost/fixtures/attractions");
    const html = await response.text();
    expect(html).toContain("This data as");
    expect(html).toContain(".json");
    expect(html).toContain(".csv");
  });
});
