import type { FilterCondition, FilterOp } from "../core/filters.js";

export type SearchInput = {
  search: string | null;
  searchColumns: Record<string, string>;
};

const RESERVED_PREFIX = "_";

export function parseFiltersFromSearchParams(
  params: URLSearchParams,
): FilterCondition[] {
  const filters: FilterCondition[] = [];
  const adHocColumn = params.get("_filter_column");
  const adHocValue = params.get("_filter_value");
  const adHocOp = params.get("_filter_op") ?? "exact";
  if (adHocColumn && (adHocValue !== null || isNoArgOp(adHocOp))) {
    filters.push({
      column: adHocColumn,
      op: normalizeOp(adHocOp),
      values: adHocValue === null ? [] : [adHocValue],
    });
  }
  for (const [key, value] of params.entries()) {
    if (key.startsWith("_filter_column_")) {
      const suffix = key.split("_").pop() ?? "";
      const column = value;
      const op = params.get(`_filter_op_${suffix}`) ?? "exact";
      const filterValue = params.get(`_filter_value_${suffix}`);
      if (column && (filterValue !== null || isNoArgOp(op))) {
        filters.push({
          column,
          op: normalizeOp(op),
          values: filterValue === null ? [] : [filterValue],
        });
      }
    }
  }

  const filterMap = new Map<string, { op: FilterOp; values: string[] }>();
  for (const [key, value] of params.entries()) {
    if (key.startsWith(RESERVED_PREFIX) && !key.includes("__")) {
      continue;
    }
    const { column, op } = splitFilterKey(key);
    const entry = filterMap.get(`${column}__${op}`) ?? {
      op,
      values: [],
    };
    if (value !== null || isNoArgOp(entry.op)) {
      entry.values.push(value ?? "");
    }
    filterMap.set(`${column}__${op}`, entry);
  }

  for (const [key, entry] of filterMap.entries()) {
    const column = key.split("__")[0] ?? "";
    if (!column) {
      continue;
    }
    filters.push({ column, op: entry.op, values: entry.values });
  }

  return filters;
}

export function parseSearchFromSearchParams(
  params: URLSearchParams,
): SearchInput {
  const search = params.get("_search");
  const searchColumns: Record<string, string> = {};

  for (const [key, value] of params.entries()) {
    if (!key.startsWith("_search_")) {
      continue;
    }
    if (key === "_searchmode") {
      continue;
    }
    const column = key.slice("_search_".length);
    if (!column) {
      continue;
    }
    searchColumns[column] = value;
  }

  return { search, searchColumns };
}

function splitFilterKey(key: string): { column: string; op: FilterOp } {
  if (key.includes("__")) {
    const [column, op] = key.split("__", 2);
    if (!column) {
      return { column: key, op: "exact" };
    }
    if (!op) {
      return { column, op: "exact" };
    }
    return { column, op: normalizeOp(op) };
  }
  return { column: key, op: "exact" };
}

function normalizeOp(op: string): FilterOp {
  const normalized = op.endsWith("__1") ? op.slice(0, -3) : op;
  switch (normalized) {
    case "exact":
    case "not":
    case "contains":
    case "notcontains":
    case "endswith":
    case "startswith":
    case "gt":
    case "gte":
    case "lt":
    case "lte":
    case "like":
    case "notlike":
    case "glob":
    case "in":
    case "notin":
    case "arraycontains":
    case "arraynotcontains":
    case "date":
    case "isnull":
    case "notnull":
    case "isblank":
    case "notblank":
      return normalized;
    default:
      return "exact";
  }
}

function isNoArgOp(op: string): boolean {
  const normalized = op.endsWith("__1") ? op.slice(0, -3) : op;
  return (
    normalized === "isnull" ||
    normalized === "notnull" ||
    normalized === "isblank" ||
    normalized === "notblank"
  );
}
