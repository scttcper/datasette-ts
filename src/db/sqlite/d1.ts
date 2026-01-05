import type { D1Database, SqliteClient, SqliteOpenOptions, SqliteRow } from "./types.js";

export function openD1Sqlite(options: SqliteOpenOptions): SqliteClient {
  if (!options.d1) {
    throw new Error("Missing D1 database binding.");
  }
  const db = options.d1;

  return {
    driver: "d1",
    readOnly: options.readOnly ?? true,
    orm: null,
    async execute(sql, params) {
      const statement = params?.length ? db.prepare(sql).bind(...params) : db.prepare(sql);
      const result = await statement.all();
      const rows = (result.results ?? []) as SqliteRow[];
      const firstRow = rows[0];
      const columns = firstRow ? Object.keys(firstRow) : [];
      return { rows, columns };
    },
    close() {
      // Cloudflare D1 connections are managed by the runtime.
    },
  };
}
