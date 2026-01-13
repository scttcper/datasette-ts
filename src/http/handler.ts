import { DatabaseRegistry } from "../core/registry.js";
import { fetchRow, fetchTablePage } from "../core/table.js";
import { computeFacetResults } from "../core/facets.js";
import { executeSelectQuery } from "../core/query.js";
import { parseFiltersFromSearchParams, parseSearchFromSearchParams } from "./search.js";
import { resolveSelectedColumns } from "../core/columns.js";
import { resolveSort } from "../core/sort.js";
import type { AuthManager } from "../core/auth.js";
import { applyJsonColumns, applyShape, parseShape } from "./shape.js";
import { jsonResponse } from "./response.js";
import type { DatabaseSchema } from "../db/introspection.js";
import { applyLabelExpansion, resolveLabelExpansion } from "../core/labels.js";
import type { HashUrlContext } from "./hash-urls.js";
import { resolveDatabaseUrlName } from "./hash-urls.js";
import { Timings } from "./timings.js";

export type ApiHandler = (
  request: Request,
  hashContext?: HashUrlContext | null,
) => Promise<Response>;

export function createApiHandler(registry: DatabaseRegistry, auth: AuthManager): ApiHandler {
  return async (request, hashContext) => {
    const url = new URL(request.url);
    const { basePath, isJson } = parseJsonPath(
      hashContext?.normalizedPathname ?? url.pathname,
    );
    const actor = auth.actorFromRequest(request);

    if (!isJson) {
      return jsonResponse(
        { ok: false, error: "Only .json endpoints are implemented." },
        { status: 400 },
      );
    }

    const segments = basePath.split("/").filter(Boolean).map(decodeURIComponent);
    if (segments.length === 0) {
      if (!auth.allowed("view-instance", { type: "instance" }, actor)) {
        return jsonResponse(
          { ok: false, error: "view-instance is not allowed" },
          { status: 403 },
        );
      }
      return jsonResponse(await buildIndexJson(registry, hashContext));
    }

    const databaseName = segments[0];
    if (!databaseName) {
      return jsonResponse(
        { ok: false, error: "Database not found" },
        { status: 404 },
      );
    }
    const tableName = segments[1];
    const rowId = segments[2];
    const config = registry.getDatabase(databaseName);
    if (!config) {
      return jsonResponse(
        { ok: false, error: "Database not found" },
        { status: 404 },
      );
    }

    if (!tableName) {
      const sql = url.searchParams.get("sql");
      if (sql && sql.trim()) {
        return handleQueryJson(registry, databaseName, url, auth, actor);
      }
      if (
        !auth.allowed(
          "view-database",
          { type: "database", database: databaseName },
          actor,
        )
      ) {
        return jsonResponse(
          { ok: false, error: "view-database is not allowed" },
          { status: 403 },
        );
      }
      const schema = await registry.getSchema(databaseName);
      return jsonResponse(buildDatabaseJson(databaseName, schema, registry));
    }

    if (tableName === "-" && rowId === "query") {
      return handleQueryJson(registry, databaseName, url, auth, actor);
    }

    const client = await registry.openClient(databaseName);
    try {
      const schema = await registry.getSchema(databaseName);
      const table = schema.tables[tableName];
      if (!table) {
        const canned = registry.getCannedQuery(databaseName, tableName);
        if (canned) {
          return handleCannedQueryJson(
            registry,
            databaseName,
            tableName,
            url,
            auth,
            actor,
          );
        }
        return jsonResponse(
          { ok: false, error: "Table not found" },
          { status: 404 },
        );
      }

      if (
        !auth.allowed(
          "view-table",
          { type: "table", database: databaseName, table: tableName },
          actor,
        )
      ) {
        return jsonResponse(
          { ok: false, error: "view-table is not allowed" },
          { status: 403 },
        );
      }

      if (rowId) {
        if (
          !auth.allowed(
            "view-row",
            { type: "table", database: databaseName, table: tableName },
            actor,
          )
        ) {
          return jsonResponse(
            { ok: false, error: "view-row is not allowed" },
            { status: 403 },
          );
        }
        const timings = new Timings();
        const row = await timings.time("row", () =>
          fetchRow(client, schema, tableName, rowId),
        );
        if (!row) {
          return jsonResponse(
            { ok: false, error: "Row not found" },
            { status: 404 },
          );
        }
        return jsonResponse({ ok: true, rows: [row], timings: timings.toJSON() });
      }

      const shapeParam = url.searchParams.get("_shape");
      const shape = shapeParam ? parseShape(shapeParam) : "arrays";
      const sizeParam = url.searchParams.get("_size");
      const nextParam = url.searchParams.get("_next");
      const size = sizeParam ? Number(sizeParam) : undefined;
      const next = nextParam ? Number(nextParam) : undefined;
      const jsonColumns = url.searchParams.getAll("_json");
      const filters = parseFiltersFromSearchParams(url.searchParams);
      const search = parseSearchFromSearchParams(url.searchParams);
      const cols = url.searchParams.getAll("_col");
      const noCols = url.searchParams.getAll("_nocol");
      const rawWhere = url.searchParams.getAll("_where");
      const labelColumns = url.searchParams.getAll("_label");
      const labelsOn = parseBooleanParam(url.searchParams.get("_labels"));
      const nl = parseBooleanParam(url.searchParams.get("_nl"));
      let sort: { column: string; desc: boolean } | null = null;
      try {
        sort = resolveSort(
          {
            registry,
            schema,
            databaseName,
            tableName,
            sort: url.searchParams.get("_sort"),
            sortDesc: url.searchParams.get("_sort_desc"),
            sortByDesc: url.searchParams.get("_sort_by_desc"),
          },
        );
      } catch (error) {
        return jsonResponse(
          { ok: false, error: error instanceof Error ? error.message : String(error) },
          { status: 400 },
        );
      }
      if (rawWhere.length > 0) {
        const allowed = auth.allowed(
          "execute-sql",
          { type: "table", database: databaseName, table: tableName },
          actor,
        );
        if (!allowed) {
          return jsonResponse(
            { ok: false, error: "_where is not allowed" },
            { status: 403 },
          );
        }
      }
      const facetColumns = [
        ...new Set([
          ...url.searchParams.getAll("_facet"),
          ...getMetadataFacets(registry, databaseName, tableName),
        ]),
      ];
      const facetSizeParam = url.searchParams.get("_facet_size");
      const facetSize = facetSizeParam ? Number(facetSizeParam) : 30;
      const selectedColumns = resolveSelectedColumns({
        schema,
        tableName,
        cols,
        noCols,
      });
      const pageOptions: Parameters<typeof fetchTablePage>[3] = {
        filters,
        search,
        columns: selectedColumns,
        rawWhere,
        sort,
      };
      if (typeof size === "number" && Number.isFinite(size)) {
        pageOptions.size = size;
      }
      if (typeof next === "number" && Number.isFinite(next)) {
        pageOptions.next = next;
      }
      const timings = new Timings();
      const page = await timings.time("rows", () =>
        fetchTablePage(client, schema, tableName, pageOptions),
      );
      const labelConfig = resolveLabelExpansion(
        registry,
        schema,
        databaseName,
        tableName,
        {
          columns: page.columns,
          labelColumns,
          labelsOn,
          auth,
          actor,
        },
      );
      const labeledRows = await timings.time("labels", () =>
        applyLabelExpansion(client, page.rows, labelConfig.specs),
      );
      const rows = applyJsonColumns(labeledRows, jsonColumns);
      const { body, isWrapped } = applyShape({
        rows,
        columns: page.columns,
        shape,
        primaryKeys: table.primaryKeys,
      });
      const facetResults = await timings.time("facets", () =>
        computeFacetResults({
          client,
          schema,
          tableName,
          facetColumns,
          filters,
          facetSize: Number.isFinite(facetSize) ? facetSize : 30,
          baseUrl: url,
          search,
          rawWhere,
        }),
      );

      if (nl && shape === "array" && Array.isArray(body)) {
        const text =
          body.map((item) => JSON.stringify(item)).join("\n") +
          (body.length ? "\n" : "");
        return new Response(text, {
          headers: {
            "content-type": "application/x-ndjson; charset=utf-8",
          },
        });
      }

      if (isWrapped) {
        const payload: Record<string, unknown> = {
          ok: true,
          rows: body,
          truncated: page.truncated,
          next: page.next,
          columns: page.columns,
          primary_keys: table.primaryKeys,
          expanded_columns: labelConfig.expandedColumns,
          expandable_columns: labelConfig.expandableColumns,
        };
        if (facetResults) {
          payload.facet_results = facetResults;
        }
        if (!timings.isEmpty()) {
          payload.timings = timings.toJSON();
        }
        return jsonResponse(payload);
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

function parseBooleanParam(value: string | null): boolean {
  if (!value) {
    return false;
  }
  return ["1", "true", "on", "yes"].includes(value.toLowerCase());
}

async function buildIndexJson(
  registry: DatabaseRegistry,
  hashContext?: HashUrlContext | null,
) {
  const useHashedUrls = hashContext?.useHashedUrls ?? false;
  const hashLength = hashContext?.hashLength;
  const databases = await Promise.all(
    registry.listDatabases().map(async (db) => ({
      name: db.name,
      path: `/${encodeURIComponent(
        await resolveDatabaseUrlName(
          registry,
          db.name,
          useHashedUrls,
          hashLength,
        ),
      )}`,
    })),
  );
  return {
    ok: true,
    metadata: registry.getMetadata() ?? {},
    databases,
  };
}

function buildDatabaseJson(
  databaseName: string,
  schema: DatabaseSchema,
  registry: DatabaseRegistry,
) {
  return {
    ok: true,
    database: databaseName,
    metadata: registry.getDatabaseMetadata(databaseName) ?? {},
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

async function handleQueryJson(
  registry: DatabaseRegistry,
  databaseName: string,
  url: URL,
  auth: AuthManager,
  actor: ReturnType<AuthManager["actorFromRequest"]>,
): Promise<Response> {
  const allowed = auth.allowed(
    "execute-sql",
    { type: "database", database: databaseName },
    actor,
  );
  if (!allowed) {
    return jsonResponse(
      { ok: false, error: "execute-sql is not allowed" },
      { status: 403 },
    );
  }
  const sql = url.searchParams.get("sql");
  if (!sql) {
    return jsonResponse(
      { ok: false, error: "Missing sql parameter" },
      { status: 400 },
    );
  }
  const params: Record<string, string | null> = {};
  for (const [key, value] of url.searchParams.entries()) {
    if (key === "sql" || key.startsWith("_")) {
      continue;
    }
    params[key] = value;
  }
  const client = await registry.openClient(databaseName);
  try {
    const timings = new Timings();
    const result = await timings.time("sql", () =>
      executeSelectQuery({ client, sql, params }),
    );
    return jsonResponse({
      ok: true,
      rows: result.rows,
      truncated: result.truncated,
      query: {
        sql: result.sql,
        params: result.params,
      },
      timings: timings.toJSON(),
    });
  } catch (error) {
    return jsonResponse(
      { ok: false, error: error instanceof Error ? error.message : String(error) },
      { status: 400 },
    );
  } finally {
    client.close();
  }
}

async function handleCannedQueryJson(
  registry: DatabaseRegistry,
  databaseName: string,
  queryName: string,
  url: URL,
  auth: AuthManager,
  actor: ReturnType<AuthManager["actorFromRequest"]>,
): Promise<Response> {
  const canned = registry.getCannedQuery(databaseName, queryName);
  if (!canned) {
    return jsonResponse(
      { ok: false, error: "Query not found" },
      { status: 404 },
    );
  }
  const allowed = auth.allowed(
    "execute-sql",
    { type: "database", database: databaseName },
    actor,
  );
  if (!allowed) {
    return jsonResponse(
      { ok: false, error: "execute-sql is not allowed" },
      { status: 403 },
    );
  }
  const params: Record<string, string | null> = {};
  for (const [key, value] of url.searchParams.entries()) {
    if (key.startsWith("_")) {
      continue;
    }
    params[key] = value;
  }
  const client = await registry.openClient(databaseName);
  try {
    const timings = new Timings();
    const result = await timings.time("sql", () =>
      executeSelectQuery({
        client,
        sql: canned.sql,
        params,
      }),
    );
    return jsonResponse({
      ok: true,
      rows: result.rows,
      truncated: result.truncated,
      query: {
        sql: result.sql,
        params: result.params,
      },
      timings: timings.toJSON(),
      title: canned.title ?? queryName,
      description: canned.description ?? null,
      description_html: canned.description_html ?? null,
    });
  } catch (error) {
    return jsonResponse(
      { ok: false, error: error instanceof Error ? error.message : String(error) },
      { status: 400 },
    );
  } finally {
    client.close();
  }
}

function getMetadataFacets(
  registry: DatabaseRegistry,
  databaseName: string,
  tableName: string,
): string[] {
  const tableMetadata = registry.getTableMetadata(databaseName, tableName);
  const facets = tableMetadata?.facets;
  if (!Array.isArray(facets)) {
    return [];
  }
  return facets.filter((facet): facet is string => typeof facet === "string");
}
