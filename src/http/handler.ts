import { DatabaseRegistry } from "../core/registry.js";
import { fetchRow, fetchTablePage } from "../core/table.js";
import { applyJsonColumns, applyShape, parseShape } from "./shape.js";
import { jsonResponse } from "./response.js";
import type { DatabaseSchema } from "../db/introspection.js";

export type ApiHandler = (request: Request) => Promise<Response>;

export function createApiHandler(registry: DatabaseRegistry): ApiHandler {
  return async (request) => {
    const url = new URL(request.url);
    const { basePath, isJson } = parseJsonPath(url.pathname);

    if (!isJson) {
      return jsonResponse(
        { ok: false, error: "Only .json endpoints are implemented." },
        { status: 400 },
      );
    }

    const segments = basePath.split("/").filter(Boolean).map(decodeURIComponent);
    if (segments.length === 0) {
      return jsonResponse(buildIndexJson(registry));
    }

    const [databaseName, tableName, rowId] = segments;
    const config = registry.getDatabase(databaseName);
    if (!config) {
      return jsonResponse(
        { ok: false, error: "Database not found" },
        { status: 404 },
      );
    }

    if (!tableName) {
      const schema = await registry.getSchema(databaseName);
      return jsonResponse(buildDatabaseJson(databaseName, schema));
    }

    const client = await registry.openClient(databaseName);
    try {
      const schema = await registry.getSchema(databaseName);
      const table = schema.tables[tableName];
      if (!table) {
        return jsonResponse(
          { ok: false, error: "Table not found" },
          { status: 404 },
        );
      }

      if (rowId) {
        const row = await fetchRow(client, schema, tableName, rowId);
        if (!row) {
          return jsonResponse(
            { ok: false, error: "Row not found" },
            { status: 404 },
          );
        }
        return jsonResponse({ ok: true, rows: [row] });
      }

      const shape = parseShape(url.searchParams.get("_shape"));
      const sizeParam = url.searchParams.get("_size");
      const nextParam = url.searchParams.get("_next");
      const size = sizeParam ? Number(sizeParam) : undefined;
      const next = nextParam ? Number(nextParam) : undefined;
      const jsonColumns = url.searchParams.getAll("_json");
      const page = await fetchTablePage(client, schema, tableName, {
        size,
        next: Number.isFinite(next) ? next : undefined,
      });
      const rows = applyJsonColumns(page.rows, jsonColumns);
      const { body, isWrapped } = applyShape({
        rows,
        columns: page.columns,
        shape,
        primaryKeys: table.primaryKeys,
      });

      if (isWrapped) {
        return jsonResponse({
          ok: true,
          rows: body,
          truncated: page.truncated,
          next: page.next,
        });
      }

      return jsonResponse(body);
    } finally {
      client.close();
    }
  };
}

function parseJsonPath(pathname: string): {
  basePath: string;
  isJson: boolean;
} {
  const trimmed = pathname.endsWith("/") && pathname !== "/" ? pathname.slice(0, -1) : pathname;
  const isJson = trimmed === "/.json" || trimmed.endsWith(".json");
  if (!isJson) {
    return { basePath: trimmed, isJson: false };
  }
  if (trimmed === "/.json") {
    return { basePath: "/", isJson: true };
  }
  return { basePath: trimmed.slice(0, -5), isJson: true };
}

function buildIndexJson(registry: DatabaseRegistry) {
  return {
    ok: true,
    databases: registry.listDatabases().map((db) => ({
      name: db.name,
      path: `/${encodeURIComponent(db.name)}`,
    })),
  };
}

function buildDatabaseJson(databaseName: string, schema: DatabaseSchema) {
  return {
    ok: true,
    database: databaseName,
    tables: Object.values(schema.tables).map((table) => ({
      name: table.name,
      type: table.type,
      columns: table.columns.map((col) => col.name),
      primary_keys: table.primaryKeys,
      foreign_keys: table.foreignKeys,
      is_fts: table.isFts,
    })),
  };
}
