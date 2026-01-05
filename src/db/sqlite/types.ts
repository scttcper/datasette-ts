export type SqliteRow = Record<string, unknown>;

export type SqliteResult = {
  rows: SqliteRow[];
  columns: string[];
};

export type SqliteOpenOptions = {
  filename?: string;
  url?: string;
  authToken?: string;
  readOnly?: boolean;
  immutable?: boolean;
  d1?: D1Database;
};

export type SqliteClient = {
  driver: "bun" | "node" | "d1";
  readOnly: boolean;
  orm: unknown;
  execute(sql: string, params?: unknown[]): Promise<SqliteResult>;
  close(): void;
};

export type D1Database = {
  prepare(sql: string): D1PreparedStatement;
};

export type D1PreparedStatement = {
  bind(...values: unknown[]): D1PreparedStatement;
  all(): Promise<{ results: SqliteRow[] }>;
};
