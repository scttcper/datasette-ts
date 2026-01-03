import { openSqlite } from "../db/sqlite/index.js";
import { introspectDatabase } from "../db/introspection.js";

import type { DatabaseSchema } from "../db/introspection.js";
import type { SqliteClient } from "../db/sqlite/types.js";

export type DatabaseConfig = {
  name: string;
  filename: string;
};

export class DatabaseRegistry {
  private configs: Map<string, DatabaseConfig>;
  private schemaCache: Map<string, DatabaseSchema>;

  constructor(configs: DatabaseConfig[]) {
    this.configs = new Map(configs.map((config) => [config.name, config]));
    this.schemaCache = new Map();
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
}
