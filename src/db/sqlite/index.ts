import type { SqliteClient, SqliteOpenOptions } from "./types.js";

type BunGlobal = {
  Bun?: unknown;
};

export async function openSqlite(
  options: SqliteOpenOptions,
): Promise<SqliteClient> {
  if (options.d1) {
    const mod = await import("./d1.js");
    return mod.openD1Sqlite(options);
  }

  const isBun = typeof (globalThis as BunGlobal).Bun !== "undefined";

  if (isBun) {
    const bunModule = "./bun.js";
    const mod = await import(bunModule);
    return mod.openBunSqlite(options);
  }

  const mod = await import("./node.js");
  return mod.openNodeSqlite(options);
}
