import type { DatabaseSchema } from "../db/introspection.js";
import type { SqliteClient, SqliteRow } from "../db/sqlite/types.js";

export type TablePage = {
  rows: SqliteRow[];
  columns: string[];
  truncated: boolean;
  next: number | null;
};

const DEFAULT_PAGE_SIZE = 100;
const MAX_RETURNED_ROWS = 1000;

export async function fetchTablePage(
  client: SqliteClient,
  schema: DatabaseSchema,
  tableName: string,
  options: { size?: number; next?: number },
): Promise<TablePage> {
  const table = schema.tables[tableName];
  if (!table) {
    throw new Error(`Unknown table: ${tableName}`);
  }

  const requestedSize =
    options.size && options.size > 0 ? options.size : DEFAULT_PAGE_SIZE;
  const pageSize = Math.min(requestedSize, MAX_RETURNED_ROWS);
  const offset = options.next ?? 0;
  const orderColumns =
    table.primaryKeys.length > 0 ? table.primaryKeys : ["rowid"];
  const orderBy = orderColumns.map((col) => escapeIdentifier(col)).join(", ");
  const sql = `select * from ${escapeIdentifier(
    tableName,
  )} order by ${orderBy} limit ? offset ?`;
  const { rows, columns } = await client.execute(sql, [pageSize + 1, offset]);
  const truncated = rows.length > pageSize;
  const pageRows = truncated ? rows.slice(0, pageSize) : rows;
  const next = truncated ? offset + pageSize : null;

  return { rows: pageRows, columns, truncated, next };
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
    .map((pk) => `${escapeIdentifier(pk)} = ?`)
    .join(" and ");
  const sql = `select * from ${escapeIdentifier(
    tableName,
  )} where ${whereClause} limit 1`;
  const { rows } = await client.execute(sql, values);

  return rows[0] ?? null;
}

function escapeIdentifier(name: string): string {
  const escaped = name.replace(/"/g, '""');
  return `"${escaped}"`;
}
