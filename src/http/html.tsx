/** @jsxImportSource hono/jsx */
import { Fragment } from "hono/jsx";
import type { Context } from "hono";

import { fetchRow, fetchTablePage } from "../core/table.js";
import type { DatabaseRegistry } from "../core/registry.js";

export async function handleHtmlRequest(
  c: Context,
  registry: DatabaseRegistry,
): Promise<Response> {
  const url = new URL(c.req.url);
  const { basePath, isJson } = parseJsonPath(url.pathname);
  if (isJson) {
    return c.render(<ErrorMessage message="JSON paths are not handled here." />, 404);
  }

  const segments = basePath.split("/").filter(Boolean).map(decodeURIComponent);
  if (segments.length === 0) {
    return c.render(<IndexView registry={registry} />);
  }

  const [databaseName, tableName, rowId] = segments;
  const config = registry.getDatabase(databaseName);
  if (!config) {
    return c.render(<ErrorMessage message="Database not found." />, 404);
  }

  if (!tableName) {
    return renderDatabase(c, registry, databaseName);
  }

  const client = await registry.openClient(databaseName);
  try {
    const schema = await registry.getSchema(databaseName);
    const table = schema.tables[tableName];
    if (!table) {
      return c.render(<ErrorMessage message="Table not found." />, 404);
    }

    if (rowId) {
      const row = await fetchRow(client, schema, tableName, rowId);
      if (!row) {
        return c.render(<ErrorMessage message="Row not found." />, 404);
      }
      return c.render(
        <RowView
          databaseName={databaseName}
          tableName={tableName}
          row={row}
        />,
      );
    }

    const sizeParam = url.searchParams.get("_size");
    const nextParam = url.searchParams.get("_next");
    const size = sizeParam ? Number(sizeParam) : undefined;
    const next = nextParam ? Number(nextParam) : undefined;
    const page = await fetchTablePage(client, schema, tableName, {
      size,
      next: Number.isFinite(next) ? next : undefined,
    });
    return c.render(
      <TableView
        databaseName={databaseName}
        tableName={tableName}
        rows={page.rows}
        columns={page.columns}
        primaryKeys={table.primaryKeys}
        next={page.next}
      />,
    );
  } finally {
    client.close();
  }
}

function IndexView(props: { registry: DatabaseRegistry }) {
  return (
    <section>
      <title>Datasette TS</title>
      <h1>Datasette TS</h1>
      <p>TypeScript-first Datasette clone (early preview).</p>
      <ul>
        {props.registry.listDatabases().map((db) => (
          <li>
            <a href={`/${encodeURIComponent(db.name)}`}>{db.name}</a>
          </li>
        ))}
      </ul>
    </section>
  );
}

async function renderDatabase(
  c: Context,
  registry: DatabaseRegistry,
  databaseName: string,
): Promise<Response> {
  const schema = await registry.getSchema(databaseName);
  const tables = Object.values(schema.tables).sort((a, b) =>
    a.name.localeCompare(b.name),
  );

  return c.render(
    <section>
      <title>{databaseName}</title>
      <header>
        <a href="/">Home</a>
      </header>
      <h1>{databaseName}</h1>
      <ul>
        {tables.map((table) => (
          <li>
            <a
              href={`/${encodeURIComponent(databaseName)}/${encodeURIComponent(
                table.name,
              )}`}
            >
              {table.name}
            </a>
          </li>
        ))}
      </ul>
    </section>,
  );
}

type TableViewProps = {
  databaseName: string;
  tableName: string;
  rows: Record<string, unknown>[];
  columns: string[];
  primaryKeys: string[];
  next: number | null;
};

function TableView(props: TableViewProps) {
  return (
    <section>
      <title>{props.tableName}</title>
      <header>
        <a href="/">Home</a>
        <span> / </span>
        <a href={`/${encodeURIComponent(props.databaseName)}`}>
          {props.databaseName}
        </a>
      </header>
      <h1>{props.tableName}</h1>
      <div class="table-wrap">
        <table>
          <thead>
            <tr>
              {props.columns.map((column) => (
                <th>{column}</th>
              ))}
            </tr>
          </thead>
          <tbody>
            {props.rows.map((row, rowIndex) => (
              <tr>
                {props.columns.map((column) => (
                  <td>{formatValue(row[column])}</td>
                ))}
                <td class="row-link">
                  {props.primaryKeys.length > 0 ? (
                    <a
                      href={`/${encodeURIComponent(
                        props.databaseName,
                      )}/${encodeURIComponent(props.tableName)}/${encodeRowId(
                        row,
                        props.primaryKeys,
                      )}`}
                    >
                      View
                    </a>
                  ) : (
                    <span>—</span>
                  )}
                </td>
              </tr>
            ))}
          </tbody>
        </table>
      </div>
      {props.next !== null ? (
        <a
          class="pager"
          href={`/${encodeURIComponent(props.databaseName)}/${encodeURIComponent(
            props.tableName,
          )}?_next=${props.next}`}
        >
          Next page
        </a>
      ) : null}
    </section>
  );
}

type RowViewProps = {
  databaseName: string;
  tableName: string;
  row: Record<string, unknown>;
};

function RowView(props: RowViewProps) {
  return (
    <section>
      <title>{props.tableName} row</title>
      <header>
        <a href="/">Home</a>
        <span> / </span>
        <a href={`/${encodeURIComponent(props.databaseName)}`}>
          {props.databaseName}
        </a>
        <span> / </span>
        <a
          href={`/${encodeURIComponent(props.databaseName)}/${encodeURIComponent(
            props.tableName,
          )}`}
        >
          {props.tableName}
        </a>
      </header>
      <h1>{props.tableName} row</h1>
      <dl>
        {Object.entries(props.row).map(([key, value]) => (
          <Fragment>
            <dt>{key}</dt>
            <dd>{formatValue(value)}</dd>
          </Fragment>
        ))}
      </dl>
    </section>
  );
}

function ErrorMessage(props: { message: string }) {
  return (
    <section>
      <title>Error</title>
      <p class="error">{props.message}</p>
    </section>
  );
}

function formatValue(value: unknown): string {
  if (value == null) {
    return "null";
  }
  if (typeof value === "object") {
    return JSON.stringify(value);
  }
  return String(value);
}

function encodeRowId(
  row: Record<string, unknown>,
  primaryKeys: string[],
): string {
  return primaryKeys
    .map((key) => encodeURIComponent(String(row[key])))
    .join(",");
}

function parseJsonPath(pathname: string): {
  basePath: string;
  isJson: boolean;
} {
  const trimmed =
    pathname.endsWith("/") && pathname !== "/" ? pathname.slice(0, -1) : pathname;
  const isJson = trimmed === "/.json" || trimmed.endsWith(".json");
  if (!isJson) {
    return { basePath: trimmed, isJson: false };
  }
  if (trimmed === "/.json") {
    return { basePath: "/", isJson: true };
  }
  return { basePath: trimmed.slice(0, -5), isJson: true };
}
