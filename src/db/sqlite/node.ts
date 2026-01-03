import Database from "better-sqlite3";
import { drizzle } from "drizzle-orm/better-sqlite3";

import type { SqliteClient, SqliteOpenOptions, SqliteRow } from "./types.js";

export function openNodeSqlite(options: SqliteOpenOptions): SqliteClient {
  const db = new Database(options.filename, {
    readonly: options.readOnly ?? true,
    fileMustExist: true,
  });
  const orm = drizzle(db);

  return {
    driver: "node",
    readOnly: options.readOnly ?? true,
    orm,
    async execute(sql, params) {
      const stmt = db.prepare(sql);
      const rows = stmt.all(params ?? []) as unknown as SqliteRow[];
      const columns = stmt.columns().map((column) => column.name);
      return { rows, columns };
    },
    close() {
      db.close();
    },
  };
}
