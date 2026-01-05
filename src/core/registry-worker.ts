import { introspectDatabase } from "../db/introspection.js";
import { openD1Sqlite } from "../db/sqlite/d1.js";
import type { DatabaseSchema } from "../db/introspection.js";
import type { D1Database, SqliteClient } from "../db/sqlite/types.js";
import type { InspectData } from "./inspect.js";
import type {
  CannedQuery,
  DatabaseMetadata,
  Metadata,
  TableMetadata,
} from "./metadata.js";

export type DatabaseConfig = {
  name: string;
  d1: D1Database;
  mutable?: boolean;
};

export class DatabaseRegistry {
  private configs: Map<string, DatabaseConfig>;
  private schemaCache: Map<string, DatabaseSchema>;
  private hashCache: Map<string, string | null>;
  private metadata: Metadata | null;
  private inspectData: InspectData | null;
  private schemaOverrides: Record<string, DatabaseSchema> | null;

  constructor(
    configs: DatabaseConfig[],
    metadata?: Metadata | null,
    inspectData?: InspectData | null,
    schemaOverrides?: Record<string, DatabaseSchema> | null,
  ) {
    this.configs = new Map(configs.map((config) => [config.name, config]));
    this.schemaCache = new Map();
    this.hashCache = new Map();
    this.metadata = metadata ?? null;
    this.inspectData = inspectData ?? null;
    this.schemaOverrides = schemaOverrides ?? null;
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
    return openD1Sqlite({
      filename: ":memory:",
      readOnly: true,
      d1: config.d1,
    });
  }

  async getSchema(name: string): Promise<DatabaseSchema> {
    const override = this.schemaOverrides?.[name];
    if (override) {
      return override;
    }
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
    const fallback = await sha256Hex(name);
    return fallback.slice(0, 6);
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
    if (config.mutable) {
      this.hashCache.set(name, null);
      return null;
    }
    const inspectHash = this.inspectData?.[name]?.hash;
    if (inspectHash) {
      this.hashCache.set(name, inspectHash);
      return inspectHash;
    }
    this.hashCache.set(name, null);
    return null;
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

async function sha256Hex(input: string): Promise<string> {
  const data = new TextEncoder().encode(input);
  const digest = await crypto.subtle.digest("SHA-256", data);
  return bufferToHex(digest);
}

function bufferToHex(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  return Array.from(bytes)
    .map((value) => value.toString(16).padStart(2, "0"))
    .join("");
}
