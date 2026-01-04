import { beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/server/app.js";
import { createNodeAssetLoader } from "../src/http/assets-node.js";
import { DatabaseRegistry } from "../src/core/registry.js";
import { AuthManager } from "../src/core/auth.js";

const FIXTURES_PATH = new URL("../data/fixtures.db", import.meta.url).pathname;
const ASSETS_PATH = new URL("../public", import.meta.url).pathname;

describe("CSV export basics", () => {
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    const registry = new DatabaseRegistry([{ name: "fixtures", filename: FIXTURES_PATH }]);
    const assets = createNodeAssetLoader(ASSETS_PATH);
    const auth = new AuthManager();
    app = createApp(registry, assets, auth);
  });

  it("exports a table as CSV", async () => {
    // Mirrors datasette/tests/test_csv.py::test_table_csv
    const response = await app.request("http://localhost/fixtures/attractions.csv");
    expect(response.status).toBe(200);
    expect(response.headers.get("content-type")).toBe("text/csv; charset=utf-8");
    const csv = await response.text();
    expect(csv.startsWith("id,name,city_id,rating\n")).toBe(true);
  });

  it("exports labels when requested", async () => {
    // Mirrors datasette/tests/test_csv.py::test_table_csv_with_labels
    const response = await app.request(
      "http://localhost/fixtures/attractions.csv?_labels=1",
    );
    expect(response.status).toBe(200);
    const csv = await response.text();
    expect(csv.startsWith("id,name,city_id,city_id_label,rating\n")).toBe(true);
    expect(csv.includes("1,Golden Gate Bridge,1,San Francisco,5")).toBe(true);
  });

  it("adds attachment header when _dl is set", async () => {
    // Mirrors datasette/tests/test_csv.py::test_table_csv_download
    const response = await app.request(
      "http://localhost/fixtures/attractions.csv?_dl=1",
    );
    expect(response.status).toBe(200);
    expect(response.headers.get("content-disposition")).toBe(
      'attachment; filename="attractions.csv"',
    );
  });
});
