import type { DatabaseRegistry } from "../core/registry.js";
import { fetchTablePage } from "../core/table.js";
import { parseFiltersFromSearchParams, parseSearchFromSearchParams } from "./search.js";
import { resolveSelectedColumns } from "../core/columns.js";
import { resolveSort } from "../core/sort.js";
import type { AuthManager } from "../core/auth.js";
import { applyLabelExpansion, resolveLabelExpansion } from "../core/labels.js";
import { executeSelectQuery } from "../core/query.js";
import type { HashUrlContext } from "./hash-urls.js";

export type CsvHandler = (
  request: Request,
  hashContext?: HashUrlContext | null,
) => Promise<Response>;

const DEFAULT_CSV_LIMIT = 1000;

export function createCsvHandler(
  registry: DatabaseRegistry,
  auth: AuthManager,
): CsvHandler {
  return async (request, hashContext) => {
    const url = new URL(request.url);
    const { basePath, isCsv } = parseCsvPath(
      hashContext?.normalizedPathname ?? url.pathname,
    );
    if (!isCsv) {
      return new Response("Not Found", { status: 404 });
    }

    const segments = basePath.split("/").filter(Boolean).map(decodeURIComponent);
    const databaseName = segments[0];
    const tableName = segments[1];
    const rowId = segments[2];
    const sql = url.searchParams.get("sql") ?? "";
    if (!databaseName || (!tableName && !sql.trim())) {
      return new Response("CSV export requires a database and table path.", {
        status: 400,
      });
    }
    if (rowId) {
      return new Response("CSV export is not supported for single rows.", {
        status: 400,
      });
    }

    const config = registry.getDatabase(databaseName);
    if (!config) {
      return new Response("Database not found.", { status: 404 });
    }

    const client = await registry.openClient(databaseName);
    try {
      if (!tableName && sql.trim()) {
        const actor = auth.actorFromRequest(request);
        const allowed = auth.allowed(
          "execute-sql",
          { type: "database", database: databaseName },
          actor,
        );
        if (!allowed) {
          return new Response("execute-sql is not allowed.", { status: 403 });
        }
        const params = collectQueryParams(url.searchParams);
        const result = await executeSelectQuery({
          client,
          sql,
          params,
          maxRows: DEFAULT_CSV_LIMIT,
        });
        const csv = rowsToCsv(result.columns, result.rows);
        const headers = new Headers({
          "content-type": "text/csv; charset=utf-8",
        });
        if (url.searchParams.has("_dl")) {
          headers.set(
            "content-disposition",
            `attachment; filename="${databaseName}.csv"`,
          );
        }
        return new Response(csv, { headers });
      }
      if (!tableName) {
        return new Response("CSV export requires a table when no SQL is provided.", {
          status: 400,
        });
      }
      const schema = await registry.getSchema(databaseName);
      const table = schema.tables[tableName];
      if (!table) {
        return new Response("Table not found.", { status: 404 });
      }
      const actor = auth.actorFromRequest(request);

      const sizeParam = url.searchParams.get("_size");
      const size = parseSizeParam(sizeParam, DEFAULT_CSV_LIMIT);
      const filters = parseFiltersFromSearchParams(url.searchParams);
      const search = parseSearchFromSearchParams(url.searchParams);
      const cols = url.searchParams.getAll("_col");
      const noCols = url.searchParams.getAll("_nocol");
      const rawWhere = url.searchParams.getAll("_where");
      const labelColumns = url.searchParams.getAll("_label");
      const labelsOn = parseBooleanParam(url.searchParams.get("_labels"));
      const stream = parseBooleanParam(url.searchParams.get("_stream"));
      const download = url.searchParams.has("_dl");
      const sort = resolveSort({
        registry,
        schema,
        databaseName,
        tableName,
        sort: url.searchParams.get("_sort"),
        sortDesc: url.searchParams.get("_sort_desc"),
        sortByDesc: url.searchParams.get("_sort_by_desc"),
      });
      if (rawWhere.length > 0) {
        const allowed = auth.allowed(
          "execute-sql",
          { type: "table", database: databaseName, table: tableName },
          actor,
        );
        if (!allowed) {
          return new Response("_where is not allowed.", { status: 403 });
        }
      }
      const selectedColumns = resolveSelectedColumns({
        schema,
        tableName,
        cols,
        noCols,
      });
      const labelConfig = resolveLabelExpansion(
        registry,
        schema,
        databaseName,
        tableName,
        {
          columns: selectedColumns.length ? selectedColumns : table.columns.map((c) => c.name),
          labelColumns,
          labelsOn,
          auth,
          actor,
        },
      );
      if (stream) {
        if (url.searchParams.get("_next")) {
          return new Response("_next is not allowed when streaming CSV.", {
            status: 400,
          });
        }
        const streamResponse = await streamCsv({
          client,
          schema,
          tableName,
          filters,
          search,
          columns: selectedColumns,
          rawWhere,
          sort,
          size: Number.isFinite(size) ? size : DEFAULT_CSV_LIMIT,
          labelConfig,
        });
        const headers = new Headers(streamResponse.headers);
        if (download) {
          headers.set(
            "content-disposition",
            `attachment; filename="${tableName}.csv"`,
          );
        }
        return new Response(streamResponse.body, {
          headers,
        });
      }
      const page = await fetchTablePage(client, schema, tableName, {
        size: Number.isFinite(size) ? size : DEFAULT_CSV_LIMIT,
        filters,
        search,
        columns: selectedColumns,
        rawWhere,
        sort,
      });
      const labeledRows = await applyLabelExpansion(
        client,
        page.rows,
        labelConfig.specs,
      );
      const csv = rowsToCsv(page.columns, labeledRows, labelConfig.expandedColumns);
      const headers = new Headers({
        "content-type": "text/csv; charset=utf-8",
      });
      if (download) {
        headers.set(
          "content-disposition",
          `attachment; filename="${tableName}.csv"`,
        );
      }
      return new Response(csv, { headers });
    } finally {
      client.close();
    }
  };
}

function parseCsvPath(pathname: string): {
  basePath: string;
  isCsv: boolean;
} {
  const trimmed =
    pathname.endsWith("/") && pathname !== "/" ? pathname.slice(0, -1) : pathname;
  const isCsv = trimmed.endsWith(".csv");
  if (!isCsv) {
    return { basePath: trimmed, isCsv: false };
  }
  return { basePath: trimmed.slice(0, -4), isCsv: true };
}

function collectQueryParams(params: URLSearchParams): Record<string, string | null> {
  const collected: Record<string, string | null> = {};
  for (const [key, value] of params.entries()) {
    if (key === "sql" || key.startsWith("_")) {
      continue;
    }
    collected[key] = value;
  }
  return collected;
}

function rowsToCsv(
  columns: string[],
  rows: Record<string, unknown>[],
  expandedColumns: string[] = [],
): string {
  const lines: string[] = [];
  const headings = buildCsvHeadings(columns, expandedColumns);
  lines.push(headings.map((column) => csvValue(column)).join(","));
  for (const row of rows) {
    const values = csvRowWithLabels(columns, expandedColumns, row);
    lines.push(values.map((value) => csvValue(value)).join(","));
  }
  return lines.join("\n");
}

function csvValue(value: unknown): string {
  if (value == null) {
    return "";
  }
  const text = String(value);
  if (/[",\n]/.test(text)) {
    return `"${text.replace(/"/g, '""')}"`;
  }
  return text;
}

async function streamCsv(options: {
  client: Parameters<typeof fetchTablePage>[0];
  schema: Parameters<typeof fetchTablePage>[1];
  tableName: string;
  filters: ReturnType<typeof parseFiltersFromSearchParams>;
  search: ReturnType<typeof parseSearchFromSearchParams>;
  columns: string[];
  rawWhere: string[];
  sort: ReturnType<typeof resolveSort>;
  size: number;
  labelConfig: ReturnType<typeof resolveLabelExpansion>;
}): Promise<Response> {
  const encoder = new TextEncoder();
  let first = true;
  let next: number | null = null;
  const stream = new ReadableStream({
    async start(controller) {
      try {
        while (first || next !== null) {
          const pageOptions: Parameters<typeof fetchTablePage>[3] = {
            size: options.size,
            filters: options.filters,
            search: options.search,
            columns: options.columns,
            rawWhere: options.rawWhere,
            sort: options.sort,
          };
          if (next !== null) {
            pageOptions.next = next;
          }
          const page = await fetchTablePage(
            options.client,
            options.schema,
            options.tableName,
            pageOptions,
          );
          const labeledRows = await applyLabelExpansion(
            options.client,
            page.rows,
            options.labelConfig.specs,
          );
          if (first) {
            const headings = buildCsvHeadings(
              page.columns,
              options.labelConfig.expandedColumns,
            );
            controller.enqueue(
              encoder.encode(headings.map((value) => csvValue(value)).join(",") + "\n"),
            );
            first = false;
          }
          for (const row of labeledRows) {
            const values = csvRowWithLabels(
              page.columns,
              options.labelConfig.expandedColumns,
              row,
            );
            controller.enqueue(
              encoder.encode(values.map((value) => csvValue(value)).join(",") + "\n"),
            );
          }
          next = page.next;
          if (next === null) {
            break;
          }
        }
        controller.close();
      } catch (error) {
        controller.error(error);
      }
    },
  });
  return new Response(stream, {
    headers: {
      "content-type": "text/csv; charset=utf-8",
    },
  });
}

function buildCsvHeadings(columns: string[], expandedColumns: string[]): string[] {
  if (expandedColumns.length === 0) {
    return columns;
  }
  const expanded = new Set(expandedColumns);
  const headings: string[] = [];
  for (const column of columns) {
    headings.push(column);
    if (expanded.has(column)) {
      headings.push(`${column}_label`);
    }
  }
  return headings;
}

function csvRowWithLabels(
  columns: string[],
  expandedColumns: string[],
  row: Record<string, unknown>,
): unknown[] {
  if (expandedColumns.length === 0) {
    return columns.map((column) => row[column]);
  }
  const expanded = new Set(expandedColumns);
  const values: unknown[] = [];
  for (const column of columns) {
    const cell = row[column];
    if (expanded.has(column)) {
      if (cell == null) {
        values.push("", "");
      } else if (typeof cell === "object" && cell !== null) {
        const value = (cell as { value?: unknown }).value;
        const label = (cell as { label?: unknown }).label;
        values.push(value ?? "", label ?? "");
      } else {
        values.push(cell, "");
      }
    } else {
      values.push(cell);
    }
  }
  return values;
}

function parseBooleanParam(value: string | null): boolean {
  if (!value) {
    return false;
  }
  return ["1", "true", "on", "yes"].includes(value.toLowerCase());
}

function parseSizeParam(value: string | null, fallback: number): number {
  if (!value) {
    return fallback;
  }
  if (value === "max") {
    return fallback;
  }
  const parsed = Number(value);
  return Number.isFinite(parsed) ? parsed : fallback;
}
