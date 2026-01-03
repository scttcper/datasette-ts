export type SqliteRow = Record<string, unknown>;

export type SqliteResult = {
  rows: SqliteRow[];
  columns: string[];
};

export type SqliteOpenOptions = {
  filename: string;
  readOnly?: boolean;
  immutable?: boolean;
};

export type SqliteClient = {
  driver: "bun" | "node";
  readOnly: boolean;
  orm: unknown;
  execute(sql: string, params?: unknown[]): Promise<SqliteResult>;
  close(): void;
};
