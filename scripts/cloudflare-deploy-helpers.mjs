import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { mkdir, stat, writeFile } from "node:fs/promises";
import path from "node:path";
import { pathToFileURL } from "node:url";
import { createClient } from "@libsql/client";

export async function dumpSqliteForD1(options) {
  const baseName = options.outputName ?? path.basename(options.dbFile, path.extname(options.dbFile));
  const outputPath = path.join(options.outputDir, `${baseName}.sql`);
  const log = options.log ?? null;

  await mkdir(options.outputDir, { recursive: true });

  log?.("Generating D1 import SQL");
  const db = createReadonlyClient(options.dbFile);
  try {
    const sql = await generateD1Dump(db, log);
    await writeFile(outputPath, sql, "utf8");
    const { size } = await stat(outputPath);
    log?.(`D1 import SQL ready (${formatBytes(size)})`);
  } finally {
    db.close();
  }

  return outputPath;
}

async function generateD1Dump(db, log) {
  const chunks = [];

  // Disable foreign keys during import to avoid constraint errors
  chunks.push("PRAGMA foreign_keys=OFF;");

  const objects = await executeRows(
    db,
    `SELECT type, name, sql, tbl_name
     FROM sqlite_master
     WHERE sql IS NOT NULL
       AND name NOT LIKE 'sqlite_%'
     ORDER BY
       CASE type
         WHEN 'table' THEN 1
         WHEN 'index' THEN 2
         WHEN 'trigger' THEN 3
         WHEN 'view' THEN 4
         ELSE 5
       END,
       name`
  );

  const tables = objects.filter((o) => o.type === "table" && !isVirtualTable(o.sql));
  const views = objects.filter((o) => o.type === "view");
  const indexes = objects.filter((o) => o.type === "index");
  const triggers = objects.filter((o) => o.type === "trigger");

  // Drop in reverse order (views first, then tables)
  for (const view of [...views].reverse()) {
    chunks.push(`DROP VIEW IF EXISTS ${escapeIdentifier(view.name)};`);
  }
  for (const table of [...tables].reverse()) {
    chunks.push(`DROP TABLE IF EXISTS ${escapeIdentifier(table.name)};`);
  }

  // Create tables
  for (const table of tables) {
    chunks.push(`${normalizeSql(table.sql)};`);
  }

  // Insert data
  let totalRows = 0;
  for (const table of tables) {
    const rowCount = await dumpTableData(db, table.name, chunks);
    totalRows += rowCount;
  }
  log?.(`Exported ${totalRows.toLocaleString()} rows from ${tables.length} tables`);

  // Create indexes (after data for performance)
  for (const index of indexes) {
    // Skip auto-generated indexes
    if (!index.sql) continue;
    chunks.push(`${normalizeSql(index.sql)};`);
  }

  // Create views
  for (const view of views) {
    chunks.push(`${normalizeSql(view.sql)};`);
  }

  // Create triggers
  for (const trigger of triggers) {
    chunks.push(`${normalizeSql(trigger.sql)};`);
  }

  // Re-enable foreign keys
  chunks.push("PRAGMA foreign_keys=ON;");

  return chunks.join("\n") + "\n";
}

async function dumpTableData(db, tableName, chunks) {
  const rows = await executeRows(db, `SELECT * FROM ${escapeIdentifier(tableName)}`);
  if (rows.length === 0) return 0;

  const columns = Object.keys(rows[0]);
  const columnList = columns.map(escapeIdentifier).join(", ");

  for (const row of rows) {
    const values = columns.map((col) => escapeSqlValue(row[col])).join(", ");
    chunks.push(`INSERT INTO ${escapeIdentifier(tableName)} (${columnList}) VALUES (${values});`);
  }

  return rows.length;
}

function escapeSqlValue(value) {
  if (value === null || value === undefined) {
    return "NULL";
  }
  if (typeof value === "bigint") {
    return String(value);
  }
  if (typeof value === "number") {
    return Number.isFinite(value) ? String(value) : "NULL";
  }
  if (typeof value === "boolean") {
    return value ? "1" : "0";
  }
  if (value instanceof Uint8Array || Buffer.isBuffer(value)) {
    return `X'${Buffer.from(value).toString("hex")}'`;
  }
  // String - escape single quotes by doubling them
  return `'${String(value).replace(/'/g, "''")}'`;
}

function normalizeSql(sql) {
  return sql.replace(/\s+/g, " ").trim();
}

export async function loadSchemaFromFile(dbFile) {
  const db = createReadonlyClient(dbFile);
  try {
    return await introspectDatabase(db);
  } finally {
    db.close();
  }
}

export async function loadInspectDataFromFile(dbFile, databaseName) {
  const [stats, hash, tables] = await Promise.all([
    stat(dbFile),
    hashFile(dbFile),
    countTables(dbFile),
  ]);
  return {
    [databaseName]: {
      hash,
      size: stats.size,
      file: path.basename(dbFile),
      tables,
    },
  };
}

async function introspectDatabase(db) {
  const rows = await executeRows(
    db,
    "SELECT name, type, sql FROM sqlite_master WHERE type IN ('table', 'view') ORDER BY name"
  );
  const tables = {};

  for (const row of rows) {
    const name = String(row.name ?? "");
    if (name.startsWith("sqlite_")) continue;

    const type = String(row.type ?? "");
    const sql = row.sql ? String(row.sql) : null;
    const virtual = type === "table" && isVirtualTable(sql);
    const infoType = type === "view" ? "view" : virtual ? "virtual" : "table";

    const [columns, foreignKeys] = await Promise.all([
      tableColumns(db, name),
      tableForeignKeys(db, name),
    ]);

    const primaryKeys = columns
      .filter((col) => col.primaryKey)
      .sort((a, b) => a.primaryKeyIndex - b.primaryKeyIndex)
      .map((col) => col.name);

    tables[name] = {
      name,
      type: infoType,
      sql,
      columns,
      primaryKeys,
      foreignKeys,
      isFts: isFtsTable(sql),
    };
  }

  return { tables };
}

async function tableColumns(db, tableName) {
  const rows = await executeRows(db, `PRAGMA table_info(${escapeIdentifier(tableName)})`);
  return rows.map((row) => ({
    name: String(row.name ?? ""),
    type: String(row.type ?? ""),
    notNull: Number(row.notnull) === 1,
    defaultValue: row.dflt_value != null ? String(row.dflt_value) : null,
    primaryKey: Number(row.pk) > 0,
    primaryKeyIndex: Number(row.pk),
  }));
}

async function tableForeignKeys(db, tableName) {
  const rows = await executeRows(db, `PRAGMA foreign_key_list(${escapeIdentifier(tableName)})`);
  return rows.map((row) => ({
    table: String(row.table ?? ""),
    from: String(row.from ?? ""),
    to: String(row.to ?? ""),
    onUpdate: String(row.on_update ?? ""),
    onDelete: String(row.on_delete ?? ""),
    match: String(row.match ?? ""),
    seq: Number(row.seq ?? 0),
    id: Number(row.id ?? 0),
  }));
}

function isVirtualTable(sql) {
  return sql ? /create\s+virtual\s+table/i.test(sql) : false;
}

function isFtsTable(sql) {
  return sql ? /using\s+fts/i.test(sql) : false;
}

function escapeIdentifier(name) {
  return `"${String(name).replace(/"/g, '""')}"`;
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) return "0 B";
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let i = 0;
  while (value >= 1024 && i < units.length - 1) {
    value /= 1024;
    i++;
  }
  return `${i === 0 ? value.toFixed(0) : value.toFixed(1)} ${units[i]}`;
}

async function hashFile(filePath) {
  const hash = createHash("sha256");
  const stream = createReadStream(filePath, { highWaterMark: 1024 * 1024 });
  for await (const chunk of stream) {
    hash.update(chunk);
  }
  return hash.digest("hex");
}

async function countTables(dbFile) {
  const db = createReadonlyClient(dbFile);
  try {
    const rows = await executeRows(db, "SELECT name FROM sqlite_master WHERE type = 'table'");
    const tables = {};
    await Promise.all(
      rows.map(async (row) => {
        const tableName = String(row.name ?? "");
        try {
          const [countRow] = await executeRows(
            db,
            `SELECT count(*) as count FROM ${escapeIdentifier(tableName)}`
          );
          tables[tableName] = { count: Number(countRow?.count ?? 0) };
        } catch {
          tables[tableName] = { count: 0 };
        }
      })
    );
    return tables;
  } finally {
    db.close();
  }
}

function createReadonlyClient(dbFile) {
  return createClient({
    url: pathToFileURL(dbFile).toString(),
    intMode: "bigint", // Handle integers > MAX_SAFE_INTEGER
  });
}

async function executeRows(db, sql, args = []) {
  const result = await db.execute({ sql, args });
  const rows = result?.rows ?? [];
  if (!rows.length) return [];

  // libsql returns rows as objects already in most cases
  const first = rows[0];
  if (first && typeof first === "object" && !Array.isArray(first)) {
    return rows;
  }

  // Handle array-style rows by mapping to objects
  const columns = result?.columns ?? [];
  if (!columns.length) return [];

  return rows.map((row) => {
    const values = Array.isArray(row) ? row : [];
    const obj = {};
    for (let i = 0; i < columns.length; i++) {
      const col = typeof columns[i] === "string" ? columns[i] : columns[i]?.name ?? "";
      if (col) obj[col] = values[i];
    }
    return obj;
  });
}
