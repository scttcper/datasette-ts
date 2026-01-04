import { Database } from "bun:sqlite";
import { drizzle } from "drizzle-orm/bun-sqlite";

import type { SqliteClient, SqliteOpenOptions, SqliteResult } from "./types.js";

type BunStatement = {
  all(params?: unknown[]): SqliteResult["rows"];
  columns?: { name: string }[];
};

export function openBunSqlite(options: SqliteOpenOptions): SqliteClient {
  const db = new Database(options.filename, {
    readonly: options.readOnly ?? true,
  });
  const orm = drizzle(db);

  return {
    driver: "bun",
    readOnly: options.readOnly ?? true,
    orm,
    async execute(sql, params) {
      try {
        const stmt = db.query(sql) as BunStatement;
        const rows = stmt.all(params ?? []);
        const columns =
          stmt.columns?.map((column) => column.name) ??
          Object.keys(rows[0] ?? {});
        return { rows, columns };
      } catch (error) {
        console.error("SQLite error", {
          sql,
          params: params ?? [],
          error,
        });
        throw error;
      }
    },
    close() {
      db.close();
    },
  };
}
