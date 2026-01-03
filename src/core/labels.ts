import type { DatabaseSchema } from "../db/introspection.js";
import type { SqliteClient, SqliteRow } from "../db/sqlite/types.js";
import type { Actor, AuthManager } from "./auth.js";
import type { DatabaseRegistry } from "./registry.js";

export type LabelExpansionResult = {
  rows: SqliteRow[];
  expandedColumns: string[];
  expandableColumns: string[];
};

type ForeignKeySpec = {
  column: string;
  otherTable: string;
  otherColumn: string;
  labelColumn: string | null;
};

export function resolveLabelExpansion(
  registry: DatabaseRegistry,
  schema: DatabaseSchema,
  databaseName: string,
  tableName: string,
  options: {
    columns: string[];
    labelColumns: string[];
    labelsOn: boolean;
    auth: AuthManager;
    actor: Actor | null;
  },
): { expandableColumns: string[]; expandedColumns: string[]; specs: ForeignKeySpec[] } {
  const table = schema.tables[tableName];
  if (!table) {
    return { expandableColumns: [], expandedColumns: [], specs: [] };
  }
  const expandableColumns = table.foreignKeys.map((fk) => fk.from);
  const requested =
    options.labelColumns.length > 0
      ? options.labelColumns
      : options.labelsOn
        ? expandableColumns
        : [];
  if (requested.length === 0) {
    return { expandableColumns, expandedColumns: [], specs: [] };
  }
  const expandedColumns: string[] = [];
  const specs: ForeignKeySpec[] = [];
  for (const fk of table.foreignKeys) {
    if (!requested.includes(fk.from)) {
      continue;
    }
    if (!options.columns.includes(fk.from)) {
      continue;
    }
    if (
      !options.auth.allowed(
        "view-table",
        { type: "table", database: databaseName, table: fk.table },
        options.actor,
      )
    ) {
      continue;
    }
    const labelColumn = labelColumnForTable(
      registry,
      schema,
      databaseName,
      fk.table,
    );
    expandedColumns.push(fk.from);
    specs.push({
      column: fk.from,
      otherTable: fk.table,
      otherColumn: fk.to,
      labelColumn,
    });
  }
  return { expandableColumns, expandedColumns, specs };
}

export async function applyLabelExpansion(
  client: SqliteClient,
  rows: SqliteRow[],
  specs: ForeignKeySpec[],
): Promise<SqliteRow[]> {
  if (specs.length === 0 || rows.length === 0) {
    return rows;
  }
  const labelMap = new Map<string, string>();
  for (const spec of specs) {
    const values = Array.from(
      new Set(
        rows
          .map((row) => row[spec.column])
          .filter((value) => value != null),
      ),
    );
    if (values.length === 0) {
      continue;
    }
    if (!spec.labelColumn) {
      values.forEach((value) => {
        labelMap.set(labelKey(spec.column, value), String(value));
      });
      continue;
    }
    const placeholders = values.map(() => "?").join(", ");
    const sql = `select ${escapeIdentifier(spec.otherColumn)} as value, ${escapeIdentifier(
      spec.labelColumn,
    )} as label from ${escapeIdentifier(
      spec.otherTable,
    )} where ${escapeIdentifier(spec.otherColumn)} in (${placeholders})`;
    const { rows: labelRows } = await client.execute(sql, values);
    for (const row of labelRows) {
      labelMap.set(labelKey(spec.column, row.value), String(row.label));
    }
  }

  return rows.map((row) => {
    const next: SqliteRow = { ...row };
    for (const spec of specs) {
      const value = row[spec.column];
      if (value == null) {
        continue;
      }
      const label = labelMap.get(labelKey(spec.column, value));
      if (label !== undefined) {
        next[spec.column] = { value, label };
      }
    }
    return next;
  });
}

function labelColumnForTable(
  registry: DatabaseRegistry,
  schema: DatabaseSchema,
  databaseName: string,
  tableName: string,
): string | null {
  const metadata = registry.getTableMetadata(databaseName, tableName);
  if (metadata?.label_column) {
    return metadata.label_column;
  }
  const table = schema.tables[tableName];
  if (!table) {
    return null;
  }
  const columns = table.columns;
  const nameOrTitle = columns.find((column) => {
    const lower = column.name.toLowerCase();
    return lower === "name" || lower === "title";
  });
  if (nameOrTitle) {
    return nameOrTitle.name;
  }
  if (
    columns.length === 2 &&
    columns.some((column) => ["id", "pk"].includes(column.name.toLowerCase()))
  ) {
    const other = columns.find(
      (column) => !["id", "pk"].includes(column.name.toLowerCase()),
    );
    if (other) {
      return other.name;
    }
  }
  const textColumn = columns.find((column) =>
    /char|text|clob/i.test(column.type),
  );
  return textColumn ? textColumn.name : null;
}

function labelKey(column: string, value: unknown): string {
  return `${column}::${String(value)}`;
}

function escapeIdentifier(name: string): string {
  const escaped = name.replace(/"/g, '""');
  return `"${escaped}"`;
}
