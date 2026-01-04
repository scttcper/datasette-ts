import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { readFile, stat } from "node:fs/promises";
import { basename } from "node:path";

import { openSqlite } from "../db/sqlite/index.js";

export type InspectData = Record<
  string,
  {
    hash?: string;
    size?: number;
    file?: string;
    tables?: Record<string, { count?: number }>;
  }
>;

export async function loadInspectData(
  inspectFile?: string,
): Promise<InspectData | undefined> {
  if (!inspectFile) {
    return undefined;
  }
  const raw = await readFile(inspectFile, "utf8");
  return JSON.parse(raw) as InspectData;
}

export async function inspectDatabases(
  databasePaths: string[],
): Promise<InspectData> {
  const results: InspectData = {};
  for (const filename of databasePaths) {
    const name = deriveName(filename);
    results[name] = await inspectDatabase(filename);
  }
  return results;
}

async function inspectDatabase(filename: string): Promise<InspectData[string]> {
  const hash = await hashFile(filename);
  const stats = await stat(filename);
  const tables = await countTables(filename);
  return {
    hash,
    size: stats.size,
    file: basename(filename),
    tables,
  };
}

async function countTables(
  filename: string,
): Promise<Record<string, { count?: number }>> {
  const client = await openSqlite({ filename, readOnly: true });
  try {
    const { rows } = await client.execute(
      `select name from sqlite_master where type = "table"`,
    );
    const tables: Record<string, { count?: number }> = {};
    for (const row of rows) {
      const tableName = String(row.name);
      try {
        const { rows: countRows } = await client.execute(
          `select count(*) as count from ${escapeIdentifier(tableName)}`,
        );
        const countValue = countRows[0]?.count;
        const count =
          typeof countValue === "number"
            ? countValue
            : Number(countValue ?? 0);
        tables[tableName] = {
          count: Number.isNaN(count) ? 0 : count,
        };
      } catch {
        tables[tableName] = { count: 0 };
      }
    }
    return tables;
  } finally {
    client.close();
  }
}

async function hashFile(path: string): Promise<string> {
  return new Promise((resolve, reject) => {
    const hash = createHash("sha256");
    const stream = createReadStream(path, { highWaterMark: 1024 * 1024 });
    stream.on("data", (chunk) => hash.update(chunk));
    stream.on("error", reject);
    stream.on("end", () => resolve(hash.digest("hex")));
  });
}

function escapeIdentifier(name: string): string {
  const escaped = name.replace(/"/g, '""');
  return `"${escaped}"`;
}

function deriveName(path: string): string {
  const parts = path.split(/[\\/]/);
  const last = parts[parts.length - 1] ?? path;
  const name = last.replace(/\.[^/.]+$/, "");
  return name === "" ? "db" : name;
}
