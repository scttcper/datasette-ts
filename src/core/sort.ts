import type { DatabaseSchema } from "../db/introspection.js";
import type { DatabaseRegistry } from "./registry.js";

export type SortState = { column: string; desc: boolean } | null;

export function resolveSort(options: {
  registry: DatabaseRegistry;
  schema: DatabaseSchema;
  databaseName: string;
  tableName: string;
  sort: string | null;
  sortDesc: string | null;
  sortByDesc?: string | null;
}): SortState {
  const { registry, schema, databaseName, tableName, sort, sortDesc } = options;
  const table = schema.tables[tableName];
  if (!table) {
    return null;
  }

  const tableMetadata = registry.getTableMetadata(databaseName, tableName);
  const sortableColumns = tableMetadata?.sortable_columns;
  if (Array.isArray(sortableColumns) && sortableColumns.length === 0) {
    return null;
  }
  const allowedColumns = new Set(
    Array.isArray(sortableColumns) && sortableColumns.length > 0
      ? sortableColumns
      : table.columns.map((col) => col.name),
  );
  if (table.primaryKeys.length === 0) {
    allowedColumns.add("rowid");
  }

  if (sort && sortDesc) {
    throw new Error("Cannot use _sort and _sort_desc at the same time");
  }

  const sortColumn =
    sort ?? sortDesc ?? tableMetadata?.sort ?? tableMetadata?.sort_desc;
  if (!sortColumn || !allowedColumns.has(sortColumn)) {
    return null;
  }

  const desc = sortDesc
    ? true
    : Boolean(
        options.sortByDesc ||
          (!sort && !sortDesc && sortColumn === tableMetadata?.sort_desc),
      );
  return { column: sortColumn, desc };
}

export function sortableColumnsForTable(options: {
  registry: DatabaseRegistry;
  schema: DatabaseSchema;
  databaseName: string;
  tableName: string;
}): string[] {
  const table = options.schema.tables[options.tableName];
  if (!table) {
    return [];
  }
  const tableMetadata = options.registry.getTableMetadata(
    options.databaseName,
    options.tableName,
  );
  const sortableColumns = tableMetadata?.sortable_columns;
  if (Array.isArray(sortableColumns)) {
    return sortableColumns;
  }
  const columns = table.columns.map((col) => col.name);
  if (table.primaryKeys.length === 0 && !columns.includes("rowid")) {
    return ["rowid", ...columns];
  }
  return columns;
}
