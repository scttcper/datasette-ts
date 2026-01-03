import type { DatabaseSchema } from "../db/introspection.js";

export function resolveSelectedColumns(options: {
  schema: DatabaseSchema;
  tableName: string;
  cols: string[];
  noCols: string[];
}): string[] {
  const table = options.schema.tables[options.tableName];
  if (!table) {
    return [];
  }
  const allColumns = table.columns.map((col) => col.name);
  let selected = allColumns.slice();

  if (options.cols.length > 0) {
    selected = options.cols.filter((col) => allColumns.includes(col));
  } else if (options.noCols.length > 0) {
    const noCols = new Set(options.noCols);
    selected = selected.filter((col) => !noCols.has(col));
  }

  // Ensure primary keys are always included
  const primaryKeys = table.primaryKeys;
  if (primaryKeys.length === 0) {
    if (!selected.includes("rowid")) {
      selected.unshift("rowid");
    }
  } else {
    primaryKeys.forEach((pk) => {
      if (!selected.includes(pk)) {
        selected.unshift(pk);
      }
    });
  }

  return Array.from(new Set(selected));
}
