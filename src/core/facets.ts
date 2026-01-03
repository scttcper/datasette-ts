import type { DatabaseSchema } from "../db/introspection.js";
import type { SqliteClient } from "../db/sqlite/types.js";
import type { FilterCondition } from "./filters.js";
import { buildSearchClause, buildWhereClause } from "./filters.js";

export type FacetValue = {
  value: unknown;
  label: string;
  count: number;
  toggle_url: string;
  selected: boolean;
};

export type FacetResult = {
  name: string;
  results: FacetValue[];
  truncated: boolean;
};

export type FacetResults = {
  results: Record<string, FacetResult>;
};

export async function computeFacetResults(options: {
  client: SqliteClient;
  schema: DatabaseSchema;
  tableName: string;
  facetColumns: string[];
  filters: FilterCondition[];
  facetSize: number;
  baseUrl: URL;
  search?: { search: string | null; searchColumns: Record<string, string> };
  rawWhere?: string[];
}): Promise<FacetResults | null> {
  const { schema, tableName, facetColumns } = options;
  const table = schema.tables[tableName];
  if (!table || facetColumns.length === 0) {
    return null;
  }

  const columnSet = new Set(table.columns.map((col) => col.name));
  const results: Record<string, FacetResult> = {};

  for (const column of facetColumns) {
    if (!columnSet.has(column)) {
      continue;
    }
    const where = buildWhereClause(schema, tableName, options.filters);
    const search = buildSearchClause(schema, tableName, {
      search: options.search?.search ?? null,
      searchColumns: options.search?.searchColumns ?? {},
    });
    const clauses = [where.sql, search.sql, ...(options.rawWhere ?? [])]
      .filter(Boolean)
      .join(" and ");
    const whereSql = clauses ? `where ${clauses}` : "";
    const sql = `select ${escapeIdentifier(column)} as value, count(*) as count
      from ${escapeIdentifier(tableName)}
      ${whereSql}
      group by ${escapeIdentifier(column)}
      order by count desc
      limit ?`;
    const { rows } = await options.client.execute(sql, [
      ...where.params,
      ...search.params,
      options.facetSize + 1,
    ]);
    const truncated = rows.length > options.facetSize;
    const sliced = truncated ? rows.slice(0, options.facetSize) : rows;
    const columnFilters = options.filters.find((f) => f.column === column);
    const selectedValues = new Set(columnFilters?.values ?? []);

    results[column] = {
      name: column,
      truncated,
      results: sliced.map((row) => {
        const value = row.value;
        const valueKey = value == null ? "null" : String(value);
        const selected = selectedValues.has(valueKey);
        return {
          value,
          label: valueKey,
          count: Number(row.count ?? 0),
          selected,
          toggle_url: buildToggleUrl(options.baseUrl, column, valueKey, selected),
        };
      }),
    };
  }

  return Object.keys(results).length > 0 ? { results } : null;
}

function buildToggleUrl(
  baseUrl: URL,
  column: string,
  value: string,
  selected: boolean,
): string {
  const nextUrl = new URL(baseUrl.toString());
  const params = nextUrl.searchParams;
  const existing = params.getAll(column);

  params.delete(column);
  if (selected) {
    existing
      .filter((item) => item !== value)
      .forEach((item) => params.append(column, item));
  } else {
    existing.forEach((item) => params.append(column, item));
    params.append(column, value);
  }

  return nextUrl.toString();
}

function escapeIdentifier(name: string): string {
  const escaped = name.replace(/"/g, '""');
  return `"${escaped}"`;
}
