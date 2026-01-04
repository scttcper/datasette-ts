import { beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/server/app.js";
import { createNodeAssetLoader } from "../src/http/assets-node.js";
import { DatabaseRegistry } from "../src/core/registry.js";
import { AuthManager } from "../src/core/auth.js";

const FIXTURES_PATH = new URL("../data/fixtures.db", import.meta.url).pathname;
const ASSETS_PATH = new URL("../public", import.meta.url).pathname;

describe("SQL HTML and CSV export", () => {
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    const registry = new DatabaseRegistry([{ name: "fixtures", filename: FIXTURES_PATH }]);
    const assets = createNodeAssetLoader(ASSETS_PATH);
    const auth = new AuthManager();
    app = createApp(registry, assets, auth);
  });

  it("renders the SQL editor from database page SQL", async () => {
    // Mirrors datasette/tests/test_table_html.py::test_view_and_edit_sql
    const response = await app.request(
      "http://localhost/fixtures?sql=select+1",
    );
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain('form class="sql core"');
    expect(html).toContain('textarea id="sql-editor"');
    expect(html).toContain('value="Run SQL"');
  });

  it("exports SQL query results as CSV", async () => {
    // Mirrors datasette/tests/test_csv.py::test_table_csv
    const response = await app.request(
      "http://localhost/fixtures.csv?sql=select+1+as+one",
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    const csv = await response.text();
    expect(csv.trim()).toBe("one\n1");
  });
});
