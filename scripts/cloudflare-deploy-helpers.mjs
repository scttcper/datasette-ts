import { spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { createReadStream, createWriteStream } from "node:fs";
import { mkdir, stat, unlink } from "node:fs/promises";
import { once } from "node:events";
import path from "node:path";
import { createInterface } from "node:readline";
import { pipeline } from "node:stream/promises";
import { pathToFileURL } from "node:url";
import { createClient } from "@libsql/client";

export async function dumpSqliteForD1(options) {
  const baseName =
    options.outputName ?? path.basename(options.dbFile, path.extname(options.dbFile));
  const outputPath = path.join(options.outputDir, `${baseName}.sql`);
  const rawPath = path.join(options.outputDir, `${baseName}.raw.sql`);
  const log = typeof options.log === "function" ? options.log : null;
  const progressIntervalMs =
    typeof options.progressIntervalMs === "number" && Number.isFinite(options.progressIntervalMs)
      ? options.progressIntervalMs
      : 5000;

  await mkdir(options.outputDir, { recursive: true });
  await dumpSqliteToFile(options.dbFile, rawPath, { log, progressIntervalMs });
  try {
    await normalizeDumpFile(rawPath, outputPath, { log });
  } finally {
    await unlink(rawPath).catch(() => undefined);
  }

  return outputPath;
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
  const stats = await stat(dbFile);
  const hash = await hashFile(dbFile);
  const tables = await countTables(dbFile);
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
    "select name, type, sql from sqlite_master where type in ('table', 'view') order by name",
  );
  const tables = {};

  for (const row of rows) {
    const name = asString(row.name);
    if (name.startsWith("sqlite_")) {
      continue;
    }
    const type = asString(row.type);
    const sql = asNullableString(row.sql);
    const virtual = type === "table" && isVirtualTable(sql);
    const infoType = type === "view" ? "view" : virtual ? "virtual" : "table";
    const columns = await tableColumns(db, name);
    const foreignKeys = await tableForeignKeys(db, name);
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

async function tableColumns(db, tableName) {
  const rows = await executeRows(db, `pragma table_info(${escapeIdentifier(tableName)})`);
  return rows.map((row) => ({
    name: asString(row.name),
    type: asString(row.type),
    notNull: asNumber(row.notnull) === 1,
    defaultValue: asNullableString(row.dflt_value),
    primaryKey: asNumber(row.pk) > 0,
    primaryKeyIndex: asNumber(row.pk),
  }));
}

async function tableForeignKeys(db, tableName) {
  const rows = await executeRows(db, `pragma foreign_key_list(${escapeIdentifier(tableName)})`);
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

function asString(value, fallback = "") {
  if (typeof value === "string") {
    return value;
  }
  if (value == null) {
    return fallback;
  }
  return String(value);
}

function asNumber(value, fallback = 0) {
  if (typeof value === "number") {
    return value;
  }
  if (typeof value === "string" && value.trim() !== "") {
    const parsed = Number(value);
    return Number.isNaN(parsed) ? fallback : parsed;
  }
  return fallback;
}

function asNullableString(value) {
  if (value == null) {
    return null;
  }
  if (typeof value === "string") {
    return value;
  }
  return String(value);
}

function isVirtualTable(sql) {
  if (!sql) {
    return false;
  }
  return /create\s+virtual\s+table/i.test(sql);
}

function isFtsTable(sql) {
  if (!sql) {
    return false;
  }
  return /using\s+fts/i.test(sql);
}

function escapeIdentifier(name) {
  const escaped = String(name).replace(/"/g, '""');
  return `"${escaped}"`;
}

async function normalizeDumpFile(inputPath, outputPath, { log } = {}) {
  const tablesInOrder = [];
  const viewsInOrder = [];
  if (log) {
    log(`Normalizing D1 import SQL: ${outputPath}`);
  }
  await forEachLine(inputPath, (line) => {
    const tableMatch = line.match(/^CREATE TABLE\s+("?[^"]+"?)/i);
    if (tableMatch) {
      tablesInOrder.push(tableMatch[1].replace(/\s*\($/, ""));
      return;
    }
    const viewMatch = line.match(/^CREATE VIEW\s+("?[^"]+"?)/i);
    if (viewMatch) {
      viewsInOrder.push(viewMatch[1].replace(/\s*\($/, ""));
    }
  });

  const outputStream = createWriteStream(outputPath, { encoding: "utf8" });
  for (const viewName of viewsInOrder.reverse()) {
    await writeLine(outputStream, `DROP VIEW IF EXISTS ${viewName};`);
  }
  for (const tableName of tablesInOrder.reverse()) {
    await writeLine(outputStream, `DROP TABLE IF EXISTS ${tableName};`);
  }
  await forEachLine(inputPath, async (line) => {
    if (line === "BEGIN TRANSACTION;" || line === "COMMIT;") {
      return;
    }
    if (line.startsWith("PRAGMA foreign_keys=")) {
      return;
    }
    await writeLine(outputStream, line);
  });
  outputStream.end();
  await once(outputStream, "finish");
  if (log) {
    const { size } = await stat(outputPath);
    log(`D1 import SQL ready (${formatBytes(size)})`);
  }
}

async function dumpSqliteToFile(dbFile, outputPath, { log, progressIntervalMs } = {}) {
  if (log) {
    log(`Dumping SQLite database via sqlite3 .dump`);
  }
  const child = spawn("sqlite3", [dbFile, ".dump"], {
    stdio: ["ignore", "pipe", "pipe"],
  });
  let stderr = "";
  if (child.stderr) {
    child.stderr.setEncoding("utf8");
    child.stderr.on("data", (chunk) => {
      stderr += chunk;
    });
  }
  const stdout = child.stdout;
  if (!stdout) {
    const [error] = await once(child, "error");
    throw error ?? new Error("sqlite3 stdout is unavailable.");
  }

  const outputStream = createWriteStream(outputPath, { encoding: "utf8" });
  child.once("error", (error) => {
    stdout.destroy(error);
    outputStream.destroy(error);
  });

  const stopProgress = log
    ? startProgressLogger(outputPath, log, progressIntervalMs)
    : () => undefined;
  try {
    await pipeline(stdout, outputStream);
  } finally {
    stopProgress();
  }
  const [code, signal] = await once(child, "close");
  if (code !== 0) {
    const suffix = signal ? ` (signal ${signal})` : "";
    const message = stderr.trim() || `sqlite3 exited with code ${code ?? "unknown"}${suffix}`;
    throw new Error(message);
  }
  if (log) {
    const { size } = await stat(outputPath);
    log(`SQLite dump completed (${formatBytes(size)})`);
  }
}

async function forEachLine(filePath, handler) {
  const stream = createReadStream(filePath, { encoding: "utf8" });
  const rl = createInterface({ input: stream, crlfDelay: Infinity });
  try {
    for await (const line of rl) {
      await handler(line);
    }
  } finally {
    rl.close();
    stream.close();
  }
}

async function writeLine(stream, line) {
  if (!stream.write(`${line}\n`)) {
    await once(stream, "drain");
  }
}

function startProgressLogger(filePath, log, intervalMs) {
  const interval = setInterval(() => {
    void stat(filePath)
      .then((info) => {
        log(`Dump size: ${formatBytes(info.size)}`);
      })
      .catch(() => undefined);
  }, intervalMs);
  return () => clearInterval(interval);
}

function formatBytes(bytes) {
  if (!Number.isFinite(bytes) || bytes < 0) {
    return "0 B";
  }
  const units = ["B", "KB", "MB", "GB", "TB"];
  let value = bytes;
  let index = 0;
  while (value >= 1024 && index < units.length - 1) {
    value /= 1024;
    index += 1;
  }
  const rounded = index === 0 ? value.toFixed(0) : value.toFixed(1);
  return `${rounded} ${units[index]}`;
}

async function hashFile(filePath) {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(filePath, { highWaterMark: 1024 * 1024 });
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

async function countTables(dbFile) {
  const db = createReadonlyClient(dbFile);
  try {
    const rows = await executeRows(db, "select name from sqlite_master where type = 'table'");
    const tables = {};
    for (const row of rows) {
      const tableName = asString(row.name);
      try {
        const countRows = await executeRows(
          db,
          `select count(*) as count from ${escapeIdentifier(tableName)}`,
        );
        const countRow = countRows[0];
        const countValue = countRow?.count;
        const count = typeof countValue === "number" ? countValue : Number(countValue ?? 0);
        tables[tableName] = { count: Number.isNaN(count) ? 0 : count };
      } catch {
        tables[tableName] = { count: 0 };
      }
    }
    return tables;
  } finally {
    db.close();
  }
}

function createReadonlyClient(dbFile) {
  const fileUrl = pathToFileURL(dbFile);
  return createClient({ url: fileUrl.toString() });
}

async function executeRows(db, sql, args = []) {
  const result = await db.execute({ sql, args });
  return normalizeLibsqlRows(result);
}

function normalizeLibsqlRows(result) {
  const rows = Array.isArray(result?.rows) ? result.rows : [];
  if (!rows.length) {
    return [];
  }

  const firstRow = rows[0];
  if (firstRow && typeof firstRow === "object" && !Array.isArray(firstRow)) {
    return rows;
  }

  const columns = Array.isArray(result?.columns)
    ? result.columns.map((column) => {
        if (typeof column === "string") {
          return column;
        }
        if (column && typeof column === "object" && "name" in column) {
          return String(column.name ?? "");
        }
        return "";
      })
    : [];

  if (!columns.length) {
    return [];
  }

  return rows.map((row) => {
    const values = Array.isArray(row) ? row : [];
    const mapped = {};
    for (let index = 0; index < columns.length; index += 1) {
      const column = columns[index];
      if (column) {
        mapped[column] = values[index];
      }
    }
    return mapped;
  });
}
