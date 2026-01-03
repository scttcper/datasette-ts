import type { SqliteClient, SqliteRow } from "../db/sqlite/types.js";

export type QueryResult = {
  rows: SqliteRow[];
  columns: string[];
  truncated: boolean;
  sql: string;
  params: Record<string, string | null>;
};

const DEFAULT_MAX_ROWS = 1000;

export async function executeSelectQuery(options: {
  client: SqliteClient;
  sql: string;
  params: Record<string, string | null>;
  maxRows?: number;
}): Promise<QueryResult> {
  const trimmed = options.sql.trim();
  if (!isSafeSelect(trimmed)) {
    throw new Error("Statement must be a SELECT");
  }
  if (hasMultipleStatements(trimmed)) {
    throw new Error("Only one SQL statement is allowed");
  }
  if (containsPragma(trimmed)) {
    throw new Error("Statement contains disallowed PRAGMA");
  }

  const { sql, orderedParams, params } = replaceNamedParams(trimmed, options.params);
  const maxRows = options.maxRows ?? DEFAULT_MAX_ROWS;
  const { sql: limitedSql, params: limitedParams } = applyLimit(sql, orderedParams, maxRows);
  const { rows, columns } = await options.client.execute(limitedSql, limitedParams);
  const truncated = rows.length > maxRows;
  const sliced = truncated ? rows.slice(0, maxRows) : rows;

  return {
    rows: sliced,
    columns,
    truncated,
    sql,
    params,
  };
}

function isSafeSelect(sql: string): boolean {
  const lower = sql.toLowerCase();
  return lower.startsWith("select") || lower.startsWith("with");
}

function hasMultipleStatements(sql: string): boolean {
  const parts = sql.split(";").filter((part) => part.trim().length > 0);
  return parts.length > 1;
}

function containsPragma(sql: string): boolean {
  return /\bpragma\b/i.test(sql);
}

function replaceNamedParams(
  sql: string,
  values: Record<string, string | null>,
): { sql: string; orderedParams: (string | null)[]; params: Record<string, string | null> } {
  const names: string[] = [];
  const replaced = sql.replace(/:([a-zA-Z0-9_]+)/g, (_match, name: string) => {
    names.push(name);
    return "?";
  });
  const orderedParams = names.map((name) => values[name] ?? null);
  const params: Record<string, string | null> = {};
  names.forEach((name, index) => {
    params[name] = orderedParams[index] ?? null;
  });
  return { sql: replaced, orderedParams, params };
}

function applyLimit(
  sql: string,
  params: (string | null)[],
  maxRows: number,
): { sql: string; params: (string | null)[] } {
  if (/\blimit\b/i.test(sql)) {
    return { sql, params };
  }
  return { sql: `${sql} limit ?`, params: [...params, String(maxRows + 1)] };
}
