import type { SqliteClient, SqliteOpenOptions } from "./types.js";

type BunGlobal = {
  Bun?: unknown;
};

export async function openSqlite(
  options: SqliteOpenOptions,
): Promise<SqliteClient> {
  const isBun = typeof (globalThis as BunGlobal).Bun !== "undefined";

  if (isBun) {
    const mod = await import("./bun.js");
    return mod.openBunSqlite(options);
  }

  const mod = await import("./node.js");
  return mod.openNodeSqlite(options);
}
