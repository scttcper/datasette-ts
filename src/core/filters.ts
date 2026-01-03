import type { DatabaseSchema } from "../db/introspection.js";

export type FilterOp =
  | "exact"
  | "not"
  | "contains"
  | "notcontains"
  | "endswith"
  | "startswith"
  | "gt"
  | "gte"
  | "lt"
  | "lte"
  | "like"
  | "notlike"
  | "glob"
  | "in"
  | "notin"
  | "arraycontains"
  | "arraynotcontains"
  | "date"
  | "isnull"
  | "notnull"
  | "isblank"
  | "notblank";

export type FilterCondition = {
  column: string;
  op: FilterOp;
  values: string[];
};

export type WhereClause = {
  sql: string;
  params: unknown[];
};

export function buildWhereClause(
  schema: DatabaseSchema,
  tableName: string,
  filters: FilterCondition[],
): WhereClause {
  if (filters.length === 0) {
    return { sql: "", params: [] };
  }

  const table = schema.tables[tableName];
  if (!table) {
    return { sql: "", params: [] };
  }

  const columnSet = new Set(table.columns.map((col) => col.name));
  const clauses: string[] = [];
  const params: unknown[] = [];

  for (const filter of filters) {
    if (!columnSet.has(filter.column)) {
      continue;
    }
    const clause = buildFilterClause(tableName, filter, params);
    if (clause) {
      clauses.push(clause);
    }
  }

  if (clauses.length === 0) {
    return { sql: "", params: [] };
  }

  return {
    sql: `where ${clauses.join(" and ")}`,
    params,
  };
}

export function buildSearchClause(
  schema: DatabaseSchema,
  tableName: string,
  input: { search: string | null; searchColumns: Record<string, string> },
): WhereClause {
  const search = input.search?.trim() ?? "";
  const searchColumns = input.searchColumns;
  if (!search && Object.keys(searchColumns).length === 0) {
    return { sql: "", params: [] };
  }

  const table = schema.tables[tableName];
  if (!table) {
    return { sql: "", params: [] };
  }

  const ftsTable = detectFtsTable(schema, tableName);
  if (ftsTable) {
    const clauses: string[] = [];
    const params: string[] = [];
    if (search) {
      clauses.push(
        `rowid in (select rowid from ${escapeIdentifier(
          ftsTable,
        )} where ${escapeIdentifier(ftsTable)} match ?)`,
      );
      params.push(search);
    }
    for (const [column, value] of Object.entries(searchColumns)) {
      clauses.push(
        `rowid in (select rowid from ${escapeIdentifier(
          ftsTable,
        )} where ${escapeIdentifier(column)} match ?)`,
      );
      params.push(value);
    }
    if (clauses.length === 0) {
      return { sql: "", params: [] };
    }
    return { sql: `(${clauses.join(" and ")})`, params };
  }

  const textColumns = table.columns
    .filter((col) => isTextType(col.type))
    .map((col) => col.name);
  const clauses: string[] = [];
  const params: string[] = [];

  if (search) {
    clauses.push(
      textColumns.map((column) => `${escapeIdentifier(column)} like ?`).join(" or "),
    );
    textColumns.forEach(() => params.push(`%${search}%`));
  }

  for (const [column, value] of Object.entries(searchColumns)) {
    if (!textColumns.includes(column)) {
      continue;
    }
    clauses.push(`${escapeIdentifier(column)} like ?`);
    params.push(`%${value}%`);
  }

  if (clauses.length === 0) {
    return { sql: "", params: [] };
  }

  return { sql: `(${clauses.join(" and ")})`, params };
}

function isTextType(type: string): boolean {
  const normalized = type.toLowerCase();
  return (
    normalized.includes("char") ||
    normalized.includes("text") ||
    normalized.includes("clob")
  );
}

function detectFtsTable(schema: DatabaseSchema, tableName: string): string | null {
  const candidate = `${tableName}_fts`;
  const fts = schema.tables[candidate];
  if (fts?.isFts) {
    return candidate;
  }
  return null;
}

function buildFilterClause(
  tableName: string,
  filter: FilterCondition,
  params: unknown[],
): string | null {
  const columnSql = escapeIdentifier(filter.column);
  const values = filter.values;
  switch (filter.op) {
    case "exact":
      return addValueClause(`${columnSql} = ?`, values, params);
    case "not":
      return addValueClause(`${columnSql} != ?`, values, params);
    case "contains":
      return addValueClause(`${columnSql} like ?`, values, params, (v) => `%${v}%`);
    case "notcontains":
      return addValueClause(
        `${columnSql} not like ?`,
        values,
        params,
        (v) => `%${v}%`,
      );
    case "endswith":
      return addValueClause(`${columnSql} like ?`, values, params, (v) => `%${v}`);
    case "startswith":
      return addValueClause(`${columnSql} like ?`, values, params, (v) => `${v}%`);
    case "gt":
      return addValueClause(`${columnSql} > ?`, values, params);
    case "gte":
      return addValueClause(`${columnSql} >= ?`, values, params);
    case "lt":
      return addValueClause(`${columnSql} < ?`, values, params);
    case "lte":
      return addValueClause(`${columnSql} <= ?`, values, params);
    case "like":
      return addValueClause(`${columnSql} like ?`, values, params);
    case "notlike":
      return addValueClause(`${columnSql} not like ?`, values, params);
    case "glob":
      return addValueClause(`${columnSql} glob ?`, values, params);
    case "in":
      return addInClause(`${columnSql} in`, values, params);
    case "notin":
      return addInClause(`${columnSql} not in`, values, params);
    case "arraycontains":
      return addValueClause(
        `? in (select value from json_each(${escapeIdentifier(
          tableName,
        )}.${columnSql}))`,
        values,
        params,
      );
    case "arraynotcontains":
      return addValueClause(
        `? not in (select value from json_each(${escapeIdentifier(
          tableName,
        )}.${columnSql}))`,
        values,
        params,
      );
    case "date":
      return addValueClause(`date(${columnSql}) = ?`, values, params);
    case "isnull":
      return `${columnSql} is null`;
    case "notnull":
      return `${columnSql} is not null`;
    case "isblank":
      return `(${columnSql} is null or ${columnSql} = "")`;
    case "notblank":
      return `(${columnSql} is not null and ${columnSql} != "")`;
    default:
      return null;
  }
}

function addValueClause(
  sql: string,
  values: string[],
  params: unknown[],
  transform?: (value: string) => string,
): string | null {
  if (values.length === 0) {
    return null;
  }
  if (values.length === 1) {
    const value = values[0];
    if (value === undefined) {
      return null;
    }
    params.push(transform ? transform(value) : value);
    return sql;
  }
  const clauses = values.map(() => sql);
  values.forEach((value) => {
    params.push(transform ? transform(value) : value);
  });
  return `(${clauses.join(" and ")})`;
}

function addInClause(
  prefix: string,
  values: string[],
  params: unknown[],
): string | null {
  const parsed = parseListValues(values);
  if (parsed.length === 0) {
    return null;
  }
  const placeholders = parsed.map(() => "?").join(", ");
  params.push(...parsed);
  return `${prefix} (${placeholders})`;
}

function parseListValues(values: string[]): string[] {
  if (values.length === 1) {
    const rawValue = values[0];
    if (rawValue === undefined) {
      return [];
    }
    const raw = rawValue.trim();
    if (raw.startsWith("[") && raw.endsWith("]")) {
      try {
        const parsed = JSON.parse(raw);
        if (Array.isArray(parsed)) {
          return parsed.map((value) => String(value));
        }
      } catch {
        return raw.split(",").map((value) => value.trim());
      }
    }
    return raw.split(",").map((value) => value.trim());
  }
  return values.map((value) => value.trim());
}

function escapeIdentifier(name: string): string {
  const escaped = name.replace(/"/g, '""');
  return `"${escaped}"`;
}
