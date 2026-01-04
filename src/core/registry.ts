import { createHash } from "node:crypto";
import { createReadStream } from "node:fs";
import { stat } from "node:fs/promises";

import { openSqlite } from "../db/sqlite/index.js";
import { introspectDatabase } from "../db/introspection.js";
import type { InspectData } from "./inspect.js";
import type {
  CannedQuery,
  DatabaseMetadata,
  Metadata,
  TableMetadata,
} from "./metadata.js";

import type { DatabaseSchema } from "../db/introspection.js";
import type { SqliteClient } from "../db/sqlite/types.js";

export type DatabaseConfig = {
  name: string;
  filename: string;
  mutable?: boolean;
};

export class DatabaseRegistry {
  private configs: Map<string, DatabaseConfig>;
  private schemaCache: Map<string, DatabaseSchema>;
  private hashCache: Map<string, string | null>;
  private metadata: Metadata | null;
  private inspectData: InspectData | null;

  constructor(
    configs: DatabaseConfig[],
    metadata?: Metadata | null,
    inspectData?: InspectData | null,
  ) {
    this.configs = new Map(configs.map((config) => [config.name, config]));
    this.schemaCache = new Map();
    this.hashCache = new Map();
    this.metadata = metadata ?? null;
    this.inspectData = inspectData ?? null;
  }

  listDatabases(): DatabaseConfig[] {
    return Array.from(this.configs.values());
  }

  getDatabase(name: string): DatabaseConfig | undefined {
    return this.configs.get(name);
  }

  async openClient(name: string): Promise<SqliteClient> {
    const config = this.getDatabase(name);
    if (!config) {
      throw new Error(`Unknown database: ${name}`);
    }
    return openSqlite({
      filename: config.filename,
      readOnly: true,
    });
  }

  async getSchema(name: string): Promise<DatabaseSchema> {
    const cached = this.schemaCache.get(name);
    if (cached) {
      return cached;
    }
    const client = await this.openClient(name);
    try {
      const schema = await introspectDatabase(client);
      this.schemaCache.set(name, schema);
      return schema;
    } finally {
      client.close();
    }
  }

  async getDatabaseColor(name: string): Promise<string> {
    const hash = await this.getDatabaseHash(name);
    if (hash) {
      return hash.slice(0, 6);
    }
    return createHash("md5").update(name).digest("hex").slice(0, 6);
  }

  async getDatabaseHash(name: string): Promise<string | null> {
    if (this.hashCache.has(name)) {
      return this.hashCache.get(name) ?? null;
    }
    const config = this.getDatabase(name);
    if (!config) {
      this.hashCache.set(name, null);
      return null;
    }
    if (config.mutable || config.filename === ":memory:") {
      this.hashCache.set(name, null);
      return null;
    }
    const inspectHash = this.inspectData?.[name]?.hash;
    if (inspectHash) {
      this.hashCache.set(name, inspectHash);
      return inspectHash;
    }
    try {
      await stat(config.filename);
    } catch {
      this.hashCache.set(name, null);
      return null;
    }
    const hash = await hashFile(config.filename);
    this.hashCache.set(name, hash);
    return hash;
  }

  getMetadata(): Metadata | null {
    return this.metadata;
  }

  getDatabaseMetadata(name: string): DatabaseMetadata | null {
    return this.metadata?.databases?.[name] ?? null;
  }

  getInspectData(name: string): InspectData[string] | null {
    return this.inspectData?.[name] ?? null;
  }

  getInspectTableCount(databaseName: string, tableName: string): number | null {
    const count = this.inspectData?.[databaseName]?.tables?.[tableName]?.count;
    return typeof count === "number" ? count : null;
  }

  getTableMetadata(databaseName: string, tableName: string): TableMetadata | null {
    return (
      this.metadata?.databases?.[databaseName]?.tables?.[tableName] ?? null
    );
  }

  getCannedQueries(databaseName: string): Record<string, CannedQuery> {
    return this.metadata?.databases?.[databaseName]?.queries ?? {};
  }

  getCannedQuery(
    databaseName: string,
    queryName: string,
  ): CannedQuery | null {
    return this.getCannedQueries(databaseName)[queryName] ?? null;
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
