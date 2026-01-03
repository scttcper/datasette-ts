import type { SqliteClient, SqliteRow } from "./sqlite/types.js";

export type ColumnInfo = {
  name: string;
  type: string;
  notNull: boolean;
  defaultValue: string | null;
  primaryKey: boolean;
  primaryKeyIndex: number;
};

export type ForeignKeyInfo = {
  table: string;
  from: string;
  to: string;
  onUpdate: string;
  onDelete: string;
  match: string;
  seq: number;
  id: number;
};

export type TableInfo = {
  name: string;
  type: "table" | "view" | "virtual";
  sql: string | null;
  columns: ColumnInfo[];
  primaryKeys: string[];
  foreignKeys: ForeignKeyInfo[];
  isFts: boolean;
};

export type DatabaseSchema = {
  tables: Record<string, TableInfo>;
};

const SQLITE_INTERNAL_PREFIX = "sqlite_";

function asString(value: unknown, fallback = ""): string {
  if (typeof value === "string") {
    return value;
  }
  if (value == null) {
    return fallback;
  }
  return String(value);
}

function asNumber(value: unknown, fallback = 0): number {
  if (typeof value === "number") {
    return value;
  }
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isNaN(parsed) ? fallback : parsed;
  }
  return fallback;
}

function asNullableString(value: unknown): string | null {
  if (value == null) {
    return null;
  }
  if (typeof value === "string") {
    return value;
  }
  return String(value);
}

function isVirtualTable(sql: string | null): boolean {
  if (!sql) {
    return false;
  }
  return /create\s+virtual\s+table/i.test(sql);
}

function isFtsTable(sql: string | null): boolean {
  if (!sql) {
    return false;
  }
  return /using\s+fts/i.test(sql);
}

async function listTables(client: SqliteClient): Promise<SqliteRow[]> {
  const { rows } = await client.execute(
    "select name, type, sql from sqlite_master where type in ('table', 'view') order by name",
  );
  return rows.filter((row) => {
    const name = asString(row.name);
    return !name.startsWith(SQLITE_INTERNAL_PREFIX);
  });
}

async function tableColumns(
  client: SqliteClient,
  tableName: string,
): Promise<ColumnInfo[]> {
  const { rows } = await client.execute(
    `pragma table_info(${escapeIdentifier(tableName)})`,
  );
  return rows.map((row) => ({
    name: asString(row.name),
    type: asString(row.type),
    notNull: asNumber(row.notnull) === 1,
    defaultValue: asNullableString(row.dflt_value),
    primaryKey: asNumber(row.pk) > 0,
    primaryKeyIndex: asNumber(row.pk),
  }));
}

async function tableForeignKeys(
  client: SqliteClient,
  tableName: string,
): Promise<ForeignKeyInfo[]> {
  const { rows } = await client.execute(
    `pragma foreign_key_list(${escapeIdentifier(tableName)})`,
  );
  return rows.map((row) => ({
    table: asString(row.table),
    from: asString(row.from),
    to: asString(row.to),
    onUpdate: asString(row.on_update),
    onDelete: asString(row.on_delete),
    match: asString(row.match),
    seq: asNumber(row.seq),
    id: asNumber(row.id),
  }));
}

export async function introspectDatabase(
  client: SqliteClient,
): Promise<DatabaseSchema> {
  const rows = await listTables(client);
  const tables: Record<string, TableInfo> = {};

  for (const row of rows) {
    const name = asString(row.name);
    const type = asString(row.type);
    const sql = asNullableString(row.sql);
    const virtual = type === "table" && isVirtualTable(sql);
    const infoType: TableInfo["type"] =
      type === "view" ? "view" : virtual ? "virtual" : "table";
    const columns = await tableColumns(client, name);
    const foreignKeys = await tableForeignKeys(client, name);
    const primaryKeys = columns
      .filter((column) => column.primaryKey)
      .sort((a, b) => a.primaryKeyIndex - b.primaryKeyIndex)
      .map((column) => column.name);
    const isFts = isFtsTable(sql);

    tables[name] = {
      name,
      type: infoType,
      sql,
      columns,
      primaryKeys,
      foreignKeys,
      isFts,
    };
  }

  return { tables };
}

function escapeIdentifier(name: string): string {
  const escaped = name.replace(/"/g, '""');
  return `"${escaped}"`;
}
