import type { SqliteClient } from "./sqlite/types.js";

export async function getTableDefinition(
  client: SqliteClient,
  tableName: string,
  type: "table" | "view" = "table",
): Promise<string | null> {
  const { rows } = await client.execute(
    "select sql from sqlite_master where name = ? and type = ?",
    [tableName, type],
  );
  const raw = rows[0]?.sql;
  if (!raw) {
    return null;
  }
  const bits = [`${raw};`];
  if (type === "table") {
    const { rows: indexRows } = await client.execute(
      "select sql from sqlite_master where tbl_name = ? and type = 'index' and sql is not null",
      [tableName],
    );
    for (const row of indexRows) {
      if (row.sql) {
        bits.push(`${row.sql};`);
      }
    }
  }
  return bits.join("\n");
}
