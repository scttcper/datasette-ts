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
import type { D1Database, SqliteClient } from "../db/sqlite/types.js";

export type DatabaseConfig = {
  name: string;
  filename: string;
  mutable?: boolean;
  d1?: D1Database;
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
    const options = {
      filename: config.filename,
      readOnly: true,
    };
    return openSqlite({
      ...options,
      ...(config.d1 ? { d1: config.d1 } : {}),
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
    if (config.mutable || config.filename === ":memory:") {
      this.hashCache.set(name, null);
      return null;
    }
    if (config.d1) {
      this.hashCache.set(name, null);
      return null;
    }
    const inspectHash = this.inspectData?.[name]?.hash;
    if (inspectHash) {
      this.hashCache.set(name, inspectHash);
      return inspectHash;
    }
    const hash = await hashFile(config.filename);
    if (!hash) {
      this.hashCache.set(name, null);
      return null;
    }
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

async function hashFile(path: string): Promise<string | null> {
  if (!isNodeRuntime()) {
    return null;
  }
  try {
    const fs = await import("node:fs/promises");
    const data = await fs.readFile(path);
    return sha256Hex(data);
  } catch {
    return null;
  }
}

async function sha256Hex(input: ArrayBuffer | Uint8Array | string): Promise<string> {
  const buffer =
    typeof input === "string"
      ? toArrayBuffer(new TextEncoder().encode(input))
      : input instanceof ArrayBuffer
        ? input
        : toArrayBuffer(input);
  const digest = await subtleDigest(buffer);
  return bufferToHex(digest);
}

async function subtleDigest(data: ArrayBuffer): Promise<ArrayBuffer> {
  if (globalThis.crypto?.subtle) {
    return globalThis.crypto.subtle.digest("SHA-256", data);
  }
  const mod = await import("node:crypto");
  return mod.webcrypto.subtle.digest("SHA-256", data);
}

function toArrayBuffer(data: Uint8Array): ArrayBuffer {
  const copy = new Uint8Array(data.length);
  copy.set(data);
  return copy.buffer;
}

function bufferToHex(buffer: ArrayBuffer): string {
  const bytes = new Uint8Array(buffer);
  return Array.from(bytes)
    .map((value) => value.toString(16).padStart(2, "0"))
    .join("");
}

function isNodeRuntime(): boolean {
  return typeof process !== "undefined" && !!process.versions?.node;
}
