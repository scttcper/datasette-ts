import { beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../src/server/app.js";
import { createNodeAssetLoader } from "../src/http/assets-node.js";
import { DatabaseRegistry } from "../src/core/registry.js";
import { AuthManager } from "../src/core/auth.js";

const FIXTURES_PATH = new URL("../data/fixtures.db", import.meta.url).pathname;
const ASSETS_PATH = new URL("../public", import.meta.url).pathname;

class DenySqlAuth extends AuthManager {
  allowed(
    action: Parameters<AuthManager["allowed"]>[0],
    resource: Parameters<AuthManager["allowed"]>[1],
    actor: Parameters<AuthManager["allowed"]>[2],
  ): boolean {
    if (action === "execute-sql") {
      return false;
    }
    return super.allowed(action, resource, actor);
  }
}

describe("permissions basics", () => {
  let app: ReturnType<typeof createApp>;

  beforeEach(() => {
    const registry = new DatabaseRegistry([{ name: "fixtures", filename: FIXTURES_PATH }]);
    const assets = createNodeAssetLoader(ASSETS_PATH);
    const auth = new DenySqlAuth();
    app = createApp(registry, assets, auth);
  });

  it("blocks execute-sql JSON endpoint", async () => {
    // Mirrors datasette/tests/test_permissions.py::test_execute_sql_permission
    const response = await app.request(
      "http://localhost/fixtures.json?sql=select+1",
    );
    expect(response.status).toBe(403);
  });

  it("blocks _where when execute-sql is denied", async () => {
    // Mirrors datasette/tests/test_permissions.py::test_where_sql_permission
    const response = await app.request(
      "http://localhost/fixtures/attractions.json?_where=1=1",
    );
    expect(response.status).toBe(403);
  });
});
