import type { SqliteRow } from "../db/sqlite/types.js";

export type ShapeName = "objects" | "arrays" | "array" | "arrayfirst" | "object";

export type ShapeResult = {
  body: unknown;
  isWrapped: boolean;
};

export function applyShape(options: {
  rows: SqliteRow[];
  columns: string[];
  shape: ShapeName;
  primaryKeys: string[];
}): ShapeResult {
  const { rows, columns, shape, primaryKeys } = options;

  switch (shape) {
    case "objects":
      return { body: rows, isWrapped: true };
    case "arrays":
      return {
        body: rows.map((row) => columns.map((column) => row[column])),
        isWrapped: true,
      };
    case "array":
      return { body: rows, isWrapped: false };
    case "arrayfirst":
      if (columns.length === 0) {
        return { body: [], isWrapped: false };
      }
      return {
        body: rows.map((row) => row[columns[0]!]),
        isWrapped: false,
      };
    case "object": {
      const keyed: Record<string, SqliteRow> = {};
      const keys = primaryKeys.length > 0 ? primaryKeys : ["rowid"];
      rows.forEach((row, index) => {
        const value =
          keys.length === 1
            ? row[keys[0]!]
            : keys.map((key) => row[key]).join(",");
        const key = value == null ? String(index) : String(value);
        keyed[key] = row;
      });
      return { body: keyed, isWrapped: false };
    }
    default:
      return { body: rows, isWrapped: true };
  }
}

export function parseShape(value: string | null): ShapeName {
  switch (value) {
    case "arrays":
    case "array":
    case "arrayfirst":
    case "object":
      return value;
    default:
      return "objects";
  }
}

export function applyJsonColumns(
  rows: SqliteRow[],
  jsonColumns: string[],
): SqliteRow[] {
  if (jsonColumns.length === 0) {
    return rows;
  }

  return rows.map((row) => {
    const next: SqliteRow = { ...row };
    for (const column of jsonColumns) {
      const value = next[column];
      if (typeof value === "string") {
        const parsed = tryParseJson(value);
        if (parsed !== undefined) {
          next[column] = parsed;
        }
      }
    }
    return next;
  });
}

function tryParseJson(value: string): unknown | undefined {
  try {
    return JSON.parse(value);
  } catch {
    return undefined;
  }
}
