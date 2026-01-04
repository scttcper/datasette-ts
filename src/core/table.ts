import type { DatabaseSchema } from "../db/introspection.js";
import type { SqliteClient, SqliteRow } from "../db/sqlite/types.js";
import type { FilterCondition } from "./filters.js";
import { buildSearchClause, buildWhereClause } from "./filters.js";
import { escapeSqliteIdentifier } from "./sqlite-escape.js";

export type TablePage = {
  rows: SqliteRow[];
  columns: string[];
  truncated: boolean;
  next: number | null;
};

export type TableQuery = {
  sql: string;
  params: Record<string, string>;
  countSql: string;
};

export const COUNT_LIMIT = 10000;

const DEFAULT_PAGE_SIZE = 100;
const MAX_RETURNED_ROWS = 1000;

export function buildTableQuery(
  schema: DatabaseSchema,
  tableName: string,
  options: {
    size?: number;
    next?: number;
    filters?: FilterCondition[];
    search?: { search: string | null; searchColumns: Record<string, string> };
    columns?: string[];
    rawWhere?: string[];
    sort?: { column: string; desc: boolean } | null;
  },
): TableQuery {
  const table = schema.tables[tableName];
  if (!table) {
    throw new Error(`Unknown table: ${tableName}`);
  }

  const requestedSize =
    options.size && options.size > 0 ? options.size : DEFAULT_PAGE_SIZE;
  const pageSize = Math.min(requestedSize, MAX_RETURNED_ROWS);
  const offset = options.next ?? 0;
  const isView = table.type === "view";
  const orderColumns =
    table.primaryKeys.length > 0 ? table.primaryKeys : isView ? [] : ["rowid"];
  const sortColumn = options.sort?.column ?? null;
  const orderBy = sortColumn
    ? `${escapeSqliteIdentifier(sortColumn)}${options.sort?.desc ? " desc" : ""}`
    : orderColumns.map((col) => escapeSqliteIdentifier(col)).join(", ");
  const where = buildWhereClause(schema, tableName, options.filters ?? []);
  const search = buildSearchClause(schema, tableName, {
    search: options.search?.search ?? null,
    searchColumns: options.search?.searchColumns ?? {},
  });
  const params: Record<string, string> = {};
  let paramIndex = 0;
  const withNamedParams = (sql: string, values: unknown[]): string => {
    let valueIndex = 0;
    return sql.replace(/\?/g, () => {
      const name = `p${paramIndex}`;
      const value = values[valueIndex];
      params[name] = value == null ? "" : String(value);
      paramIndex += 1;
      valueIndex += 1;
      return `:${name}`;
    });
  };
  const namedWhere = where.sql ? withNamedParams(where.sql, where.params) : "";
  const namedSearch = search.sql ? withNamedParams(search.sql, search.params) : "";
  const extraWheres = options.rawWhere ?? [];
  const clauses = [namedWhere, namedSearch, ...extraWheres]
    .filter(Boolean)
    .join(" and ");
  const whereSql = clauses ? `where ${clauses}` : "";
  const selectedColumns = normalizeColumns(
    table,
    options.columns ?? table.columns.map((column) => column.name),
    !isView,
  );
  const selectColumns = selectedColumns
    .map((col) => escapeSqliteIdentifier(col))
    .join(", ");
  const orderBySql = orderBy ? ` order by ${orderBy}` : "";
  const offsetSql = offset > 0 ? ` offset ${offset}` : "";
  const fromSql = `from ${escapeSqliteIdentifier(tableName)}`;
  const sql = `select ${selectColumns} ${fromSql}${
    whereSql ? ` ${whereSql}` : ""
  }${orderBySql} limit ${pageSize + 1}${offsetSql}`;
  const countSql = `select count(*) ${fromSql}${whereSql ? ` ${whereSql}` : ""}`;

  return { sql, params, countSql };
}

export async function fetchTablePage(
  client: SqliteClient,
  schema: DatabaseSchema,
  tableName: string,
  options: {
    size?: number;
    next?: number;
    filters?: FilterCondition[];
    search?: { search: string | null; searchColumns: Record<string, string> };
    columns?: string[];
    rawWhere?: string[];
    sort?: { column: string; desc: boolean } | null;
  },
): Promise<TablePage> {
  const table = schema.tables[tableName];
  if (!table) {
    throw new Error(`Unknown table: ${tableName}`);
  }

  const requestedSize =
    options.size && options.size > 0 ? options.size : DEFAULT_PAGE_SIZE;
  const pageSize = Math.min(requestedSize, MAX_RETURNED_ROWS);
  const offset = options.next ?? 0;
  const isView = table.type === "view";
  const orderColumns =
    table.primaryKeys.length > 0 ? table.primaryKeys : isView ? [] : ["rowid"];
  const sortColumn = options.sort?.column ?? null;
  const orderBy = sortColumn
    ? `${escapeSqliteIdentifier(sortColumn)}${options.sort?.desc ? " desc" : ""}`
    : orderColumns.map((col) => escapeSqliteIdentifier(col)).join(", ");
  const where = buildWhereClause(schema, tableName, options.filters ?? []);
  const search = buildSearchClause(schema, tableName, {
    search: options.search?.search ?? null,
    searchColumns: options.search?.searchColumns ?? {},
  });
  const extraWheres = options.rawWhere ?? [];
  const clauses = [where.sql, search.sql, ...extraWheres]
    .filter(Boolean)
    .join(" and ");
  const whereSql = clauses ? `where ${clauses}` : "";
  const selectedColumns = normalizeColumns(
    table,
    options.columns ?? table.columns.map((column) => column.name),
    !isView,
  );
  const selectColumns = selectedColumns
    .map((col) => escapeSqliteIdentifier(col))
    .join(", ");
  const orderBySql = orderBy ? ` order by ${orderBy}` : "";
  const fromSql = `from ${escapeSqliteIdentifier(tableName)}`;
  const sql = `select ${selectColumns} ${fromSql}${
    whereSql ? ` ${whereSql}` : ""
  }${orderBySql} limit ? offset ?`;
  const { rows, columns } = await client.execute(sql, [
    ...where.params,
    ...search.params,
    pageSize + 1,
    offset,
  ]);
  const truncated = rows.length > pageSize;
  const pageRows = truncated ? rows.slice(0, pageSize) : rows;
  const next = truncated ? offset + pageSize : null;

  return {
    rows: pageRows,
    columns: selectedColumns.length ? selectedColumns : columns,
    truncated,
    next,
  };
}

export async function fetchRow(
  client: SqliteClient,
  schema: DatabaseSchema,
  tableName: string,
  rowId: string,
): Promise<SqliteRow | null> {
  const table = schema.tables[tableName];
  if (!table) {
    throw new Error(`Unknown table: ${tableName}`);
  }

  const primaryKeys =
    table.primaryKeys.length > 0 ? table.primaryKeys : ["rowid"];
  const values = rowId.split(",");
  if (values.length !== primaryKeys.length) {
    throw new Error("Invalid row identifier");
  }

  const whereClause = primaryKeys
    .map((pk) => `${escapeSqliteIdentifier(pk)} = ?`)
    .join(" and ");
  const sql = `select * from ${escapeSqliteIdentifier(
    tableName,
  )} where ${whereClause} limit 1`;
  const { rows } = await client.execute(sql, values);

  return rows[0] ?? null;
}

export async function fetchTableCount(
  client: SqliteClient,
  schema: DatabaseSchema,
  tableName: string,
  options: {
    filters?: FilterCondition[];
    search?: { search: string | null; searchColumns: Record<string, string> };
    rawWhere?: string[];
  },
): Promise<number> {
  const table = schema.tables[tableName];
  if (!table) {
    throw new Error(`Unknown table: ${tableName}`);
  }
  const where = buildWhereClause(schema, tableName, options.filters ?? []);
  const search = buildSearchClause(schema, tableName, {
    search: options.search?.search ?? null,
    searchColumns: options.search?.searchColumns ?? {},
  });
  const extraWheres = options.rawWhere ?? [];
  const clauses = [where.sql, search.sql, ...extraWheres]
    .filter(Boolean)
    .join(" and ");
  const whereSql = clauses ? `where ${clauses}` : "";
  const countFromSql = `from ${escapeSqliteIdentifier(tableName)}`;
  const sql = `select count(*) as count from (select * ${countFromSql}${
    whereSql ? ` ${whereSql}` : ""
  } limit ${COUNT_LIMIT + 1})`;
  const { rows } = await client.execute(sql, [
    ...where.params,
    ...search.params,
  ]);
  const first = rows[0];
  const count = typeof first?.count === "number" ? first.count : Number(first?.count ?? 0);
  return Number.isNaN(count) ? 0 : count;
}

function normalizeColumns(
  table: DatabaseSchema["tables"][string],
  columns: string[],
  includeRowid: boolean,
): string[] {
  const all = new Set(table.columns.map((col) => col.name));
  const primaryKeys = table.primaryKeys;
  const selected = Array.from(new Set(columns.filter((col) => all.has(col))));
  if (primaryKeys.length === 0) {
    if (includeRowid && !selected.includes("rowid")) {
      selected.unshift("rowid");
    }
  } else {
    primaryKeys.forEach((pk) => {
      if (!selected.includes(pk)) {
        selected.unshift(pk);
      }
    });
  }
  return selected;
}
