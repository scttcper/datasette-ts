import { createClient } from "@libsql/client";
import { drizzle } from "drizzle-orm/libsql";
import path from "node:path";
import { pathToFileURL } from "node:url";

import type { SqliteClient, SqliteOpenOptions, SqliteRow } from "./types.js";

type LibsqlResult = {
  rows?: unknown[];
  columns?: unknown[];
};

export function openNodeSqlite(options: SqliteOpenOptions): SqliteClient {
  const url = resolveLibsqlUrl(options);
  const client = createClient({
    url,
    authToken: options.authToken,
  });
  const orm = drizzle(client);

  return {
    driver: "node",
    readOnly: options.readOnly ?? true,
    orm,
    async execute(sql, params) {
      const result = (await client.execute({
        sql,
        args: params ?? [],
      })) as LibsqlResult;
      const rows = normalizeLibsqlRows(result) as SqliteRow[];
      const columns = normalizeLibsqlColumns(result, rows);
      return { rows, columns };
    },
    close() {
      client.close();
    },
  };
}

function resolveLibsqlUrl(options: SqliteOpenOptions): string {
  if (options.url) {
    return options.url;
  }
  if (!options.filename) {
    throw new Error("Missing sqlite filename.");
  }

  const filePath = path.resolve(options.filename);
  const fileUrl = pathToFileURL(filePath);
  return fileUrl.toString();
}

function normalizeLibsqlColumns(
  result: LibsqlResult,
  rows: SqliteRow[],
): string[] {
  if (Array.isArray(result.columns)) {
    const columns = result.columns
      .map((column) => {
        if (typeof column === "string") {
          return column;
        }
        if (column && typeof column === "object" && "name" in column) {
          return String((column as { name?: unknown }).name ?? "");
        }
        return "";
      })
      .filter((column) => column !== "");

    if (columns.length) {
      return columns;
    }
  }

  return rows[0] ? Object.keys(rows[0]) : [];
}

function normalizeLibsqlRows(result: LibsqlResult): SqliteRow[] {
  const rows = Array.isArray(result.rows) ? result.rows : [];
  if (!rows.length) {
    return [];
  }

  const firstRow = rows[0];
  if (firstRow && typeof firstRow === "object" && !Array.isArray(firstRow)) {
    return rows as SqliteRow[];
  }

  const columns = Array.isArray(result.columns)
    ? result.columns.map((column) => {
        if (typeof column === "string") {
          return column;
        }
        if (column && typeof column === "object" && "name" in column) {
          return String((column as { name?: unknown }).name ?? "");
        }
        return "";
      })
    : [];

  if (!columns.length) {
    return [];
  }

  return rows.map((row) => {
    const values = Array.isArray(row) ? row : [];
    const mapped: SqliteRow = {};
    for (let index = 0; index < columns.length; index += 1) {
      const column = columns[index];
      if (column) {
        mapped[column] = values[index];
      }
    }
    return mapped;
  });
}
