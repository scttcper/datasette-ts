/** @jsxImportSource hono/jsx */
import { Fragment } from "hono/jsx";
import type { JSX } from "hono/jsx/jsx-dev-runtime";
import type { Context } from "hono";
import type { StatusCode } from "hono/utils/http-status";
import { stat } from "node:fs/promises";

import {
  COUNT_LIMIT,
  buildTableQuery,
  fetchRow,
  fetchTableCount,
  fetchTablePage,
} from "../core/table.js";
import type { DatabaseSchema } from "../db/introspection.js";
import type { SqliteClient } from "../db/sqlite/types.js";
import type { DatabaseRegistry } from "../core/registry.js";
import type { DatabaseMetadata, Metadata, TableMetadata } from "../core/metadata.js";
import { computeFacetResults } from "../core/facets.js";
import { executeSelectQuery } from "../core/query.js";
import { resolveSelectedColumns } from "../core/columns.js";
import { resolveSort, sortableColumnsForTable } from "../core/sort.js";
import type { AuthManager } from "../core/auth.js";
import { getIncomingForeignKeys } from "../core/foreign-keys.js";
import { applyLabelExpansion, resolveLabelExpansion } from "../core/labels.js";
import type { HashUrlContext } from "./hash-urls.js";
import { resolveDatabaseUrlName } from "./hash-urls.js";
import { getTableDefinition } from "../db/definitions.js";
import {
  parseFiltersFromSearchParams,
  parseSearchFromSearchParams,
} from "./search.js";
import { Timings, type TimingEntry } from "./timings.js";

function renderPage(
  c: Context,
  node: Parameters<Context["render"]>[0],
  status?: StatusCode,
): ReturnType<Context["render"]> {
  if (status !== undefined) {
    c.status(status);
  }
  return c.render(node);
}

export async function handleHtmlRequest(
  c: Context,
  registry: DatabaseRegistry,
  auth: AuthManager,
  options: { hashContext?: HashUrlContext | null } = {},
): Promise<Response> {
  const url = new URL(c.req.url);
  const hashContext = options.hashContext ?? null;
  const { basePath, isJson } = parseJsonPath(
    hashContext?.normalizedPathname ?? url.pathname,
  );
  if (isJson) {
    return renderPage(
      c,
      <PageShell crumbs={[{ label: "home", href: "/" }]} title="Error">
        <ErrorMessage message="JSON paths are not handled here." />
      </PageShell>,
      404,
    );
  }

  const segments = basePath.split("/").filter(Boolean).map(decodeURIComponent);
  if (segments.length === 0) {
    if (!auth.allowed("view-instance", { type: "instance" }, auth.actorFromRequest(c.req.raw))) {
      return renderPage(
        c,
        <PageShell crumbs={[{ label: "home", href: "/" }]} title="Forbidden">
          <ErrorMessage message="view-instance is not allowed." />
        </PageShell>,
        403,
      );
    }
    const useHashedUrls = hashContext?.useHashedUrls ?? false;
    const hashLength = hashContext?.hashLength;
    const databases = await Promise.all(
      registry.listDatabases().map(async (db) => {
        const urlName = await resolveDatabaseUrlName(
          registry,
          db.name,
          useHashedUrls,
          hashLength,
        );
        return buildIndexDatabaseInfo(registry, db.name, urlName);
      }),
    );
    const siteTitle = registry.getMetadata()?.title ?? "Datasette TS";
    const pageTitle =
      databases.length === 1
        ? `Datasette TS: ${databases[0]?.name ?? ""}`.trim()
        : siteTitle;
    c.set("title", pageTitle);
    c.set("bodyClass", "index");
    c.set("alternateJson", "/.json");
    return renderPage(
      c,
      <IndexView
        metadata={registry.getMetadata()}
        databases={databases}
        title={siteTitle}
      />,
    );
  }

  const databaseName = segments[0];
  if (!databaseName) {
    return renderPage(
      c,
      <PageShell crumbs={[{ label: "home", href: "/" }]} title="Not Found">
        <ErrorMessage message="Database not found." />
      </PageShell>,
      404,
    );
  }
  const tableName = segments[1];
  const rowId = segments[2];
  const databaseUrlName = await resolveDatabaseUrlName(
    registry,
    databaseName,
    hashContext?.useHashedUrls ?? false,
    hashContext?.hashLength,
  );
  const config = registry.getDatabase(databaseName);
  if (!config) {
    return renderPage(
      c,
      <PageShell crumbs={[{ label: "home", href: "/" }]} title="Not Found">
        <ErrorMessage message="Database not found." />
      </PageShell>,
      404,
    );
  }

  if (!tableName) {
    const sql = url.searchParams.get("sql");
    if (sql && sql.trim()) {
      return renderQueryEditor(c, registry, databaseName, databaseUrlName, auth);
    }
    if (
      !auth.allowed(
        "view-database",
        { type: "database", database: databaseName },
        auth.actorFromRequest(c.req.raw),
      )
    ) {
      return renderPage(
        c,
        <PageShell
          crumbs={[{ label: "home", href: "/" }]}
          title="Forbidden"
        >
          <ErrorMessage message="view-database is not allowed." />
        </PageShell>,
        403,
      );
    }
    c.set("title", databaseName);
    c.set("bodyClass", `db db-${toCssClass(databaseName)}`);
    c.set("alternateJson", databaseJsonPath(databaseUrlName));
    return renderDatabase(c, registry, databaseName, databaseUrlName, auth);
  }

  if (tableName === "-" && rowId === "query") {
    return renderQueryEditor(c, registry, databaseName, databaseUrlName, auth);
  }

  const client = await registry.openClient(databaseName);
  try {
    const schema = await registry.getSchema(databaseName);
    const table = schema.tables[tableName];
    if (!table) {
      const canned = registry.getCannedQuery(databaseName, tableName);
      if (canned) {
        return renderCannedQuery(
          c,
          registry,
          databaseName,
          databaseUrlName,
          tableName,
          canned,
          auth,
        );
      }
      return renderPage(
        c,
        <PageShell
          crumbs={[
            { label: "home", href: "/" },
            { label: databaseName, href: databasePath(databaseUrlName) },
          ]}
          title="Not Found"
        >
          <ErrorMessage message="Table not found." />
        </PageShell>,
        404,
      );
    }

    if (rowId) {
      if (
        !auth.allowed(
          "view-row",
          { type: "table", database: databaseName, table: tableName },
          auth.actorFromRequest(c.req.raw),
        )
      ) {
        return renderPage(
          c,
          <PageShell
            crumbs={[
              { label: "home", href: "/" },
              { label: databaseName, href: databasePath(databaseUrlName) },
              {
                label: tableName,
                href: databaseTablePath(databaseUrlName, tableName),
              },
            ]}
            title="Forbidden"
          >
            <ErrorMessage message="view-row is not allowed." />
          </PageShell>,
          403,
        );
      }
      const timings = new Timings();
      const row = await timings.time("row", () =>
        fetchRow(client, schema, tableName, rowId),
      );
      if (!row) {
        return renderPage(c, <ErrorMessage message="Row not found." />, 404);
      }
      const table = schema.tables[tableName];
      if (!table) {
        return renderPage(c, <ErrorMessage message="Table not found." />, 404);
      }
      const rowColumns = table.columns.map((column) => column.name);
      const labelConfig = resolveLabelExpansion(
        registry,
        schema,
        databaseName,
        tableName,
        {
          columns: rowColumns,
          labelColumns: [],
          labelsOn: true,
          auth,
          actor: auth.actorFromRequest(c.req.raw),
        },
      );
      const labeledRow =
        (
          await timings.time("labels", () =>
            applyLabelExpansion(
              client,
              [row],
              labelConfig.specs,
            ),
          )
        )[0] ?? row;
      c.set("headStyle", responsiveTableStyle(rowColumns));
      c.set("title", `${databaseName}: ${tableName}`);
      const databaseColor = await registry.getDatabaseColor(databaseName);
      c.set(
        "bodyClass",
        `row db-${toCssClass(databaseName)} table-${toCssClass(tableName)}`,
      );
      c.set(
        "alternateJson",
        databaseRowJsonPath(databaseUrlName, tableName, rowId),
      );
      const foreignKeyTables = await timings.time("foreign_keys", () =>
        fetchIncomingForeignKeyTables(
          client,
          schema,
          databaseUrlName,
          tableName,
          labeledRow,
        ),
      );
      return renderPage(
        c,
        <RowView
          databaseName={databaseName}
          databaseUrlName={databaseUrlName}
          tableName={tableName}
          row={labeledRow}
          rowId={rowId}
          columns={rowColumns}
          columnDetails={table.columns}
          primaryKeys={table.primaryKeys}
          databaseColor={databaseColor}
          metadata={registry.getTableMetadata(databaseName, tableName)}
          foreignKeyTables={foreignKeyTables}
          labelSpecs={labelConfig.specs}
          timings={timings.isEmpty() ? undefined : timings.toJSON()}
        />,
      );
    }

    const sizeParam = url.searchParams.get("_size");
    const nextParam = url.searchParams.get("_next");
    const size = sizeParam ? Number(sizeParam) : undefined;
    const next = nextParam ? Number(nextParam) : undefined;
    const filters = parseFiltersFromSearchParams(url.searchParams);
    const search = parseSearchFromSearchParams(url.searchParams);
    const cols = url.searchParams.getAll("_col");
    const noCols = url.searchParams.getAll("_nocol");
    const rawWhere = url.searchParams.getAll("_where");
    const labelColumns = url.searchParams.getAll("_label");
    const labelsParam = url.searchParams.get("_labels");
    const labelsOn =
      labelsParam !== null ? parseBooleanParam(labelsParam) : true;
    const sort = resolveSort({
      registry,
      schema,
      databaseName,
      tableName,
      sort: url.searchParams.get("_sort"),
      sortDesc: url.searchParams.get("_sort_desc"),
      sortByDesc: url.searchParams.get("_sort_by_desc"),
    });
    const actor = auth.actorFromRequest(c.req.raw);
    if (
      !auth.allowed(
        "view-table",
        { type: "table", database: databaseName, table: tableName },
        actor,
      )
    ) {
      return renderPage(
        c,
        <PageShell
          crumbs={[
            { label: "home", href: "/" },
            { label: databaseName, href: databasePath(databaseUrlName) },
          ]}
          title="Forbidden"
        >
          <ErrorMessage message="view-table is not allowed." />
        </PageShell>,
        403,
      );
    }
    if (rawWhere.length > 0) {
      const allowed = auth.allowed(
        "execute-sql",
        { type: "table", database: databaseName, table: tableName },
        actor,
      );
      if (!allowed) {
        return renderPage(
          c,
          <PageShell
            crumbs={[
              { label: "home", href: "/" },
              { label: databaseName, href: databasePath(databaseUrlName) },
              {
                label: tableName,
                href: databaseTablePath(databaseUrlName, tableName),
              },
            ]}
            title="Forbidden"
          >
            <ErrorMessage message="_where is not allowed." />
          </PageShell>,
          403,
        );
      }
    }
    const facetColumns = [
      ...new Set([
        ...url.searchParams.getAll("_facet"),
        ...getMetadataFacets(registry, databaseName, tableName),
      ]),
    ];
    const facetSizeParam = url.searchParams.get("_facet_size");
    const facetSize = facetSizeParam ? Number(facetSizeParam) : 30;
    const selectedColumns = resolveSelectedColumns({
      schema,
      tableName,
      cols,
      noCols,
    });
    const pageOptions: Parameters<typeof fetchTablePage>[3] = {
      filters,
      search,
      columns: selectedColumns,
      rawWhere,
      sort,
    };
    if (typeof size === "number" && Number.isFinite(size)) {
      pageOptions.size = size;
    }
    if (typeof next === "number" && Number.isFinite(next)) {
      pageOptions.next = next;
    }
    const timings = new Timings();
    const page = await timings.time("rows", () =>
      fetchTablePage(client, schema, tableName, pageOptions),
    );
    const labelConfig = resolveLabelExpansion(
      registry,
      schema,
      databaseName,
      tableName,
      {
        columns: page.columns,
        labelColumns,
        labelsOn,
        auth,
        actor,
      },
    );
    const labeledRows = await timings.time("labels", () =>
      applyLabelExpansion(
        client,
        page.rows,
        labelConfig.specs,
      ),
    );
    const hasFilters =
      filters.length > 0 ||
      rawWhere.length > 0 ||
      Boolean(search.search);
    const isMutable = registry.getDatabase(databaseName)?.mutable ?? false;
    const inspectCount =
      !isMutable && !hasFilters
        ? registry.getInspectTableCount(databaseName, tableName)
        : null;
    const count =
      inspectCount ??
      (await timings.time("count", () =>
        fetchTableCount(client, schema, tableName, {
          filters,
          search,
          rawWhere,
        }),
      ));
    const rowSummaryForTitle = formatRowSummary({
      count,
      filters,
      sort,
      displayLimitAsGreater: false,
    });
    c.set("title", `${databaseName}: ${tableName}: ${rowSummaryForTitle}`);
    const databaseColor = await registry.getDatabaseColor(databaseName);
    c.set(
      "bodyClass",
      `table db-${toCssClass(databaseName)} table-${toCssClass(tableName)}`,
    );
    c.set(
      "alternateJson",
      databaseTableJsonPath(databaseUrlName, tableName),
    );
    c.set("includeTableJs", true);
    c.set("allowFacet", true);
    const displayColumns =
      table.primaryKeys.length !== 1 ? ["Link", ...page.columns] : page.columns;
    c.set("headStyle", responsiveTableStyle(displayColumns));
    const facetResults = await timings.time("facets", () =>
      computeFacetResults({
        client,
        schema,
        tableName,
        facetColumns,
        filters,
        facetSize: Number.isFinite(facetSize) ? facetSize : 30,
        baseUrl: url,
        search,
        rawWhere,
      }),
    );
    const allowExecuteSql = auth.allowed(
      "execute-sql",
      { type: "table", database: databaseName, table: tableName },
      actor,
    );
    const tableDefinition =
      table.type !== "view"
        ? await getTableDefinition(client, tableName, "table")
        : null;
    const viewDefinition =
      table.type === "view"
        ? await getTableDefinition(client, tableName, "view")
        : null;
    let viewSql: TableViewProps["viewSql"] = null;
    let countSql: TableViewProps["countSql"] = null;
    if (allowExecuteSql) {
      const queryOptions: Parameters<typeof buildTableQuery>[2] = {
        ...pageOptions,
        columns: selectedColumns,
      };
      if (typeof size === "number" && Number.isFinite(size)) {
        queryOptions.size = size;
      }
      if (typeof next === "number" && Number.isFinite(next)) {
        queryOptions.next = next;
      }
      const query = buildTableQuery(schema, tableName, queryOptions);
      viewSql = { sql: query.sql, params: query.params };
      countSql = query.countSql;
    }
    return renderPage(
      c,
      <TableView
        databaseName={databaseName}
        databaseUrlName={databaseUrlName}
        tableName={tableName}
        tableDefinition={tableDefinition}
        viewDefinition={viewDefinition}
        allowExecuteSql={allowExecuteSql}
        rows={labeledRows}
        columns={page.columns}
        allColumns={table.columns.map((col) => col.name)}
        columnDetails={table.columns}
        sortableColumns={sortableColumnsForTable({
          registry,
          schema,
          databaseName,
          tableName,
        })}
        primaryKeys={table.primaryKeys}
        databaseColor={databaseColor}
        next={page.next}
        count={count}
        countSql={countSql}
        metadata={registry.getTableMetadata(databaseName, tableName)}
        facetResults={facetResults}
        filters={filters}
        requestUrl={url.toString()}
        persistedParamsForSearch={collectPersistedParams(url, { includeSearch: false })}
        persistedParamsForFilters={collectPersistedParams(url, { includeSearch: true })}
        exportParams={collectExportParams(url)}
        exportLabelsOn={labelConfig.expandableColumns.length > 0}
        exportLabelsChecked={labelsOn && labelConfig.expandableColumns.length > 0}
        expandableColumns={labelConfig.expandableColumns}
        expandedColumns={labelConfig.expandedColumns}
        labelSpecs={labelConfig.specs}
        search={search.search ?? ""}
        rawWhere={rawWhere}
        sort={sort}
        viewSql={viewSql}
        timings={timings.isEmpty() ? undefined : timings.toJSON()}
      />,
    );
  } finally {
    client.close();
  }
}

function IndexView(props: {
  metadata: Metadata | null;
  databases: Array<{
    name: string;
    urlName: string;
    tablesCount: number;
    tablesAndViewsTruncated: string[];
    tablesAndViewsMore: boolean;
    color: string;
  }>;
  title: string;
}) {
  return (
    <PageShell crumbs={[{ label: "home", href: "/" }]} title={props.title}>
      <h1>{props.title}</h1>
      {props.databases.map((db) => {
        return (
          <Fragment>
            <h2
              style={`padding-left: 10px; border-left: 10px solid #${db.color}`}
            >
              <a href={databasePath(db.urlName)}>{db.name}</a>
            </h2>
            <p>
              {formatCount(db.tablesCount)} table
              {db.tablesCount === 1 ? "" : "s"}
            </p>
            {db.tablesCount > 0 ? (
              <p>
                {db.tablesAndViewsTruncated.map((tableName, index) => (
                  <Fragment>
                    <a
                      href={databaseTablePath(db.urlName, tableName)}
                    >
                      {tableName}
                    </a>
                    {index < db.tablesAndViewsTruncated.length - 1 ? ", " : null}
                  </Fragment>
                ))}
                {db.tablesAndViewsMore ? (
                  <Fragment>
                    ,{" "}
                    <a href={databasePath(db.urlName)}>...</a>
                  </Fragment>
                ) : null}
              </p>
            ) : null}
          </Fragment>
        );
      })}
    </PageShell>
  );
}

async function renderDatabase(
  c: Context,
  registry: DatabaseRegistry,
  databaseName: string,
  databaseUrlName: string,
  auth: AuthManager,
): Promise<Response> {
  const schema = await registry.getSchema(databaseName);
  const metadata = registry.getDatabaseMetadata(databaseName);
  const cannedQueries = registry.getCannedQueries(databaseName);
  const databaseColor = await registry.getDatabaseColor(databaseName);
  const tables = Object.values(schema.tables).sort((a, b) =>
    a.name.localeCompare(b.name),
  );
  const allowExecuteSql = auth.allowed(
    "execute-sql",
    { type: "database", database: databaseName },
    auth.actorFromRequest(c.req.raw),
  );
  const editorSchemaJson = JSON.stringify(buildEditorSchema(schema));
  const defaultSql =
    tables.length > 0
      ? `select * from ${escapeSqliteIdentifier(tables[0]?.name ?? "")}`
      : "select sqlite_version()";

  return renderPage(
    c,
    <PageShell
      crumbs={[
        { label: "home", href: "/" },
        { label: databaseName, href: databasePath(databaseUrlName) },
      ]}
      title={metadata?.title ?? databaseName}
    >
      <div
        class="page-header"
        style={`border-color: #${databaseColor}`}
      >
        <h1>{metadata?.title ?? databaseName}</h1>
      </div>
      <p class="table-actions">
        <a href={databaseJsonPath(databaseUrlName)}>View JSON</a>
        <span> · </span>
        <a href={databaseQueryPath(databaseUrlName)}>SQL</a>
      </p>
      <MetadataDescription metadata={metadata} />
      {allowExecuteSql ? (
        <form
          class="sql core"
          method="get"
          action={databasePath(databaseUrlName)}
        >
          <h3>Custom SQL query</h3>
          <p>
            <textarea
              id="sql-editor"
              name="sql"
              rows={sqlTextRows(defaultSql, 6)}
              style={`height: ${sqlTextRows(defaultSql, 6)}em`}
            >
              {defaultSql}
            </textarea>
          </p>
          <p>
            <button id="sql-format" type="button" hidden>Format SQL</button>{" "}
            <input type="submit" value="Run SQL" />
          </p>
          <script
            id="sql-schema"
            type="application/json"
            dangerouslySetInnerHTML={{ __html: editorSchemaJson }}
          ></script>
          <script src="/-/static/sql-formatter-2.3.3.min.js" defer></script>
          <script src="/-/static/cm-editor-6.0.1.bundle.js"></script>
          <script
            dangerouslySetInnerHTML={{
              __html: `window.addEventListener("DOMContentLoaded", () => {
  const schemaEl = document.getElementById("sql-schema");
  const schema = schemaEl ? JSON.parse(schemaEl.textContent || "{}") : {};
  const sqlFormat = document.querySelector("button#sql-format");
  const sqlInput = document.querySelector("textarea#sql-editor");
  if (sqlFormat) {
    sqlFormat.hidden = false;
  }
  if (sqlInput && window.cm && typeof window.cm.editorFromTextArea === "function") {
    const editor = (window.editor = window.cm.editorFromTextArea(sqlInput, {
      schema,
    }));
    if (sqlFormat && window.sqlFormatter) {
      sqlFormat.addEventListener("click", () => {
        const formatted = window.sqlFormatter.format(editor.state.doc.toString());
        editor.dispatch({
          changes: {
            from: 0,
            to: editor.state.doc.length,
            insert: formatted,
          },
        });
      });
    }
  }
});`,
            }}
          ></script>
          <style>
            {`.cm-editor {
  resize: both;
  overflow: hidden;
  width: 80%;
  border: 1px solid #ddd;
}
.cm-completionIcon {
  box-sizing: content-box;
}`}
          </style>
        </form>
      ) : null}
      {Object.keys(cannedQueries).length > 0 ? (
        <div class="db-table">
          <h2>Queries</h2>
          <ul class="bullets">
            {Object.entries(cannedQueries).map(([name, query]) => (
              <li>
                <a href={databaseQueryPathName(databaseUrlName, name)}>
                  {query.title ?? name}
                </a>
              </li>
            ))}
          </ul>
        </div>
      ) : null}
      <ul class="bullets">
        {tables.map((table) => (
          <li>
            <a
              href={databaseTablePath(databaseUrlName, table.name)}
            >
              {table.name}
            </a>
          </li>
        ))}
      </ul>
    </PageShell>,
  );
}

type TableViewProps = {
  databaseName: string;
  databaseUrlName: string;
  tableName: string;
  tableDefinition: string | null;
  viewDefinition: string | null;
  allowExecuteSql: boolean;
  rows: Record<string, unknown>[];
  columns: string[];
  allColumns: string[];
  columnDetails: { name: string; type: string; notNull: boolean }[];
  sortableColumns: string[];
  primaryKeys: string[];
  databaseColor: string;
  next: number | null;
  count: number;
  countSql: string | null;
  metadata: TableMetadata | null;
  facetResults: Awaited<ReturnType<typeof computeFacetResults>> | null;
  filters: ReturnType<typeof parseFiltersFromSearchParams>;
  requestUrl: string;
  persistedParamsForSearch: Array<{ key: string; value: string }>;
  persistedParamsForFilters: Array<{ key: string; value: string }>;
  exportParams: Array<{ key: string; value: string }>;
  exportLabelsOn: boolean;
  exportLabelsChecked: boolean;
  expandableColumns: string[];
  expandedColumns: string[];
  labelSpecs: ReturnType<typeof resolveLabelExpansion>["specs"];
  search: string;
  rawWhere: string[];
  sort: ReturnType<typeof resolveSort>;
  viewSql: { sql: string; params: Record<string, string> } | null;
  timings?: TimingEntry[];
};

function TableView(props: TableViewProps) {
  const labelSpecByColumn = new Map(
    props.labelSpecs.map((spec) => [spec.column, spec]),
  );
  const columnDetailByName = new Map(
    props.columnDetails.map((detail) => [detail.name, detail]),
  );
  const rowSummaryForTitle = formatRowSummary({
    count: props.count,
    filters: props.filters,
    sort: props.sort,
    displayLimitAsGreater: false,
  });
  const rowSummaryForDisplay = formatRowSummary({
    count: props.count,
    filters: props.filters,
    sort: props.sort,
    displayLimitAsGreater: true,
  });
  const pageTitle = `${props.databaseName}: ${props.tableName}: ${rowSummaryForTitle}`;
  const countAllLink =
    props.allowExecuteSql &&
    props.countSql &&
    props.count === COUNT_LIMIT + 1 &&
    props.viewSql ? (
      <a
        class="count-sql"
        href={buildSqlLink(props.databaseUrlName, props.countSql, props.viewSql.params)}
      >
        count all
      </a>
    ) : null;
  const showLinkColumn = props.primaryKeys.length !== 1;
  const displayColumns = showLinkColumn ? ["Link", ...props.columns] : props.columns;
  const linkKeys =
    props.primaryKeys.length > 0 ? props.primaryKeys : ["rowid"];
  return (
    <PageShell
      crumbs={[
        { label: "home", href: "/" },
        { label: props.databaseName, href: databasePath(props.databaseUrlName) },
        {
          label: props.tableName,
          href: databaseTablePath(props.databaseUrlName, props.tableName),
        },
      ]}
      title={pageTitle}
      timings={props.timings}
    >
      <div
        class="page-header"
        style={`border-color: #${props.databaseColor}`}
      >
        <h1>{props.metadata?.title ?? props.tableName}</h1>
      </div>
      <h3>
        {rowSummaryForDisplay}
        {countAllLink ? <span> {countAllLink}</span> : null}
      </h3>
      <form
        class="filters"
        action={databaseTablePath(props.databaseUrlName, props.tableName)}
        method="get"
      >
        {supportsSearchForColumns(props.columnDetails) ? (
          <div class="search-row">
            <label for="_search">Search:</label>
            <input id="_search" type="search" name="_search" value={props.search} />
          </div>
        ) : null}
        {props.filters.map((filter, index) => (
          <div class="filter-row">
            <div class="select-wrapper">
              <select name={`_filter_column_${index + 1}`}>
                <option value="">- remove filter -</option>
                {filterColumns(props.allColumns).map((column) => (
                  <option value={column} selected={column === filter.column}>
                    {column}
                  </option>
                ))}
              </select>
            </div>
            <div class="select-wrapper filter-op">
              <select name={`_filter_op_${index + 1}`}>
                {FILTER_OPERATORS.map((op) => (
                  <option value={op.value} selected={op.value === filter.op}>
                    {op.label}
                  </option>
                ))}
              </select>
            </div>
            <input
              type="text"
              name={`_filter_value_${index + 1}`}
              class="filter-value"
              value={filter.values[0] ?? ""}
            />
          </div>
        ))}
        <div class="filter-row">
          <div class="select-wrapper">
            <select name="_filter_column">
              <option value="">- column -</option>
              {filterColumns(props.allColumns).map((column) => (
                <option value={column}>{column}</option>
              ))}
            </select>
          </div>
          <div class="select-wrapper filter-op">
            <select name="_filter_op">
              {FILTER_OPERATORS.map((op) => (
                <option value={op.value}>{op.label}</option>
              ))}
            </select>
          </div>
          <input type="text" name="_filter_value" class="filter-value" />
        </div>
        <div class="filter-row">
          {props.sortableColumns.length > 0 ? (
            <Fragment>
              <div class="select-wrapper small-screen-only">
                <select name="_sort" id="sort_by">
                  <option value="">Sort...</option>
                  {props.sortableColumns.map((column) => (
                    <option
                      value={column}
                      selected={props.sort?.column === column}
                    >
                      Sort by {column}
                    </option>
                  ))}
                </select>
              </div>
              <label class="sort_by_desc small-screen-only">
                <input
                  type="checkbox"
                  name="_sort_by_desc"
                  checked={Boolean(props.sort?.desc)}
                />{" "}
                descending
              </label>
            </Fragment>
          ) : null}
          {props.persistedParamsForFilters.map((param) => (
            <input type="hidden" name={param.key} value={param.value} />
          ))}
          <input type="submit" value="Apply" />
        </div>
      </form>
      {props.allowExecuteSql && props.viewSql ? (
        <p>
          <a
            class="not-underlined"
            title={props.viewSql.sql}
            href={buildSqlLink(
              props.databaseUrlName,
              props.viewSql.sql,
              props.viewSql.params,
            )}
          >
            &#x270e; <span class="underlined">View and edit SQL</span>
          </a>
        </p>
      ) : null}
      <p class="export-links">
        This data as{" "}
        <a
          href={toPathOnly(
            exportUrl(
              props.requestUrl,
              props.databaseUrlName,
              props.tableName,
              "json",
              { _shape: null, _labels: props.exportLabelsOn ? "on" : null },
            ),
          )}
        >
          json
        </a>
        ,{" "}
        <a
          href={toPathOnly(
            exportUrl(
              props.requestUrl,
              props.databaseUrlName,
              props.tableName,
              "csv",
              { _labels: props.exportLabelsOn ? "on" : null, _size: "max" },
            ),
          )}
        >
          CSV
        </a>{" "}
        (<a href="#export">advanced</a>)
      </p>
      {props.filters.length > 0 || props.rawWhere.length > 0 ? (
        <ul class="bullets">
          {props.filters.flatMap((filter) =>
            filter.values.map((value) => (
              <li>
                {filter.column} {formatOperator(filter.op)}
                {isNoArgOperator(filter.op) ? null : ` ${value}`}{" "}
                <a href={removeFilterUrl(props.requestUrl, filter, value)}>
                  remove
                </a>
              </li>
            )),
          )}
          {props.rawWhere.map((clause) => (
            <li>
              where {clause}{" "}
              <a href={removeWhereUrl(props.requestUrl, clause)}>remove</a>
            </li>
          ))}
        </ul>
      ) : null}
      <div class="table-layout">
        <div class="table-wrapper">
          <table class="rows-and-columns">
            <thead>
              <tr>
                {displayColumns.map((column) => {
                  const detail =
                    column === "Link" ? undefined : columnDetailByName.get(column);
                  const columnDescription = props.metadata?.columns?.[column];
                  return (
                  <th
                    class={`col-${toCssClass(column)}`}
                    scope="col"
                    data-column={column}
                    data-is-pk={props.primaryKeys.includes(column) ? "1" : "0"}
                    data-column-type={detail?.type?.toLowerCase() ?? ""}
                    data-column-not-null={detail?.notNull ? "1" : "0"}
                    data-column-description={columnDescription ?? undefined}
                  >
                    {column !== "Link" && props.sortableColumns.includes(column) ? (
                      <a
                        href={sortUrl(
                          props.requestUrl,
                          column,
                          props.sort,
                        )}
                        rel="nofollow"
                      >
                        {column}
                        {props.sort?.column === column
                          ? props.sort.desc
                            ? " ▼"
                            : " ▲"
                          : ""}
                      </a>
                    ) : (
                      column
                    )}
                  </th>
                );
                })}
              </tr>
            </thead>
            <tbody>
              {props.rows.map((row) => (
                <tr>
                  {displayColumns.map((column, index) => (
                    <td
                      class={`col-${toCssClass(column)} type-${
                        column === "Link"
                          ? "pk"
                          : index === 0 &&
                            (props.primaryKeys.length > 0 || column === "rowid")
                          ? "pk"
                          : valueTypeClass(row[column])
                      }${index === 0 ? " row-link" : ""}`}
                    >
                      {column === "Link" ? (
                        <a
                          href={`/${encodeURIComponent(
                            props.databaseUrlName,
                          )}/${encodeURIComponent(props.tableName)}/${encodeRowId(
                            row,
                            linkKeys,
                          )}`}
                        >
                          {linkKeys.map((key) => formatValue(row[key])).join(", ")}
                        </a>
                      ) : index === 0 &&
                        (props.primaryKeys.length > 0 || column === "rowid") ? (
                        <a
                          href={`/${encodeURIComponent(
                            props.databaseUrlName,
                          )}/${encodeURIComponent(props.tableName)}/${encodeRowId(
                            row,
                            props.primaryKeys.length > 0
                              ? props.primaryKeys
                              : ["rowid"],
                          )}`}
                        >
                          {formatValue(row[column])}
                        </a>
                      ) : (
                        renderForeignKeyValue({
                          databaseUrlName: props.databaseUrlName,
                          column,
                          labelSpecByColumn,
                          value: row[column],
                        })
                      )}
                    </td>
                  ))}
                </tr>
              ))}
            </tbody>
          </table>
        </div>
        <FacetPanel facetResults={props.facetResults} />
      </div>
      {props.next !== null ? (
        <p>
          <a href={nextPageUrl(props.requestUrl, props.next)}>Next page</a>
        </p>
      ) : null}
      <div id="export" class="advanced-export">
        <h3>Advanced export</h3>
        <p>
          JSON shape:{" "}
          <a
            href={exportUrl(
              props.requestUrl,
              props.databaseUrlName,
              props.tableName,
              "json",
              { _shape: null, _labels: props.exportLabelsOn ? "on" : null },
            )}
          >
            default
          </a>
          ,{" "}
          <a
            href={exportUrl(
              props.requestUrl,
              props.databaseUrlName,
              props.tableName,
              "json",
              { _shape: "array", _labels: props.exportLabelsOn ? "on" : null },
            )}
          >
            array
          </a>
          ,{" "}
          <a
            href={exportUrl(
              props.requestUrl,
              props.databaseUrlName,
              props.tableName,
              "json",
              {
                _shape: "array",
                _nl: "on",
                _labels: props.exportLabelsOn ? "on" : null,
              },
            )}
          >
            newline-delimited
          </a>
          {props.primaryKeys.length > 0 ? (
            <Fragment>
              ,{" "}
              <a
                href={exportUrl(
                  props.requestUrl,
                  props.databaseUrlName,
                  props.tableName,
                  "json",
                  { _shape: "object", _labels: props.exportLabelsOn ? "on" : null },
                )}
              >
                object
              </a>
            </Fragment>
          ) : null}
        </p>
        <form
          class="core"
          action={exportUrl(
            props.requestUrl,
            props.databaseUrlName,
            props.tableName,
            "csv",
            { _labels: null, _size: null, _stream: null, _dl: null },
          )}
          method="get"
        >
          <p>
            CSV options:{" "}
            <label>
              <input type="checkbox" name="_dl" /> download file
            </label>
            {props.expandableColumns.length > 0 ? (
              <label>
                <input
                  type="checkbox"
                  name="_labels"
                  checked={props.exportLabelsChecked}
                />{" "}
                expand labels
              </label>
            ) : null}
            {props.next !== null ? (
              <label>
                <input type="checkbox" name="_stream" /> stream all rows
              </label>
            ) : null}
            <input type="submit" value="Export CSV" />
            {props.exportParams.map((param) => (
              <input type="hidden" name={param.key} value={param.value} />
            ))}
          </p>
        </form>
      </div>
      {props.tableDefinition ? (
        <pre class="wrapped-sql">{props.tableDefinition}</pre>
      ) : null}
      {props.viewDefinition ? (
        <pre class="wrapped-sql">{props.viewDefinition}</pre>
      ) : null}
    </PageShell>
  );
}

type RowViewProps = {
  databaseName: string;
  databaseUrlName: string;
  tableName: string;
  row: Record<string, unknown>;
  rowId: string;
  columns: string[];
  columnDetails: { name: string; type: string; notNull: boolean }[];
  primaryKeys: string[];
  databaseColor: string;
  metadata: TableMetadata | null;
  foreignKeyTables: {
    otherTable: string;
    column: string;
    otherColumn: string;
    count: number;
    link: string;
  }[];
  labelSpecs: ReturnType<typeof resolveLabelExpansion>["specs"];
  timings?: TimingEntry[];
};

function RowView(props: RowViewProps) {
  const labelSpecByColumn = new Map(
    props.labelSpecs.map((spec) => [spec.column, spec]),
  );
  const columnDetailByName = new Map(
    props.columnDetails.map((detail) => [detail.name, detail]),
  );
  const rowHeading = formatRowHeading({
    tableName: props.tableName,
    primaryKeys: props.primaryKeys,
    row: props.row,
    rowId: props.rowId,
  });
  return (
    <PageShell
      crumbs={[
        { label: "home", href: "/" },
        { label: props.databaseName, href: databasePath(props.databaseUrlName) },
        {
          label: props.tableName,
          href: databaseTablePath(props.databaseUrlName, props.tableName),
        },
      ]}
      title={`${props.databaseName}: ${props.tableName}`}
      timings={props.timings}
    >
      <div
        class="page-header"
        style={`border-color: #${props.databaseColor}`}
      >
        <h1>{rowHeading}</h1>
      </div>
      <div class="table-wrapper">
        <table class="rows-and-columns">
          <thead>
            <tr>
              {props.columns.map((column) => {
                const detail = columnDetailByName.get(column);
                const columnDescription = props.metadata?.columns?.[column];
                return (
                  <th
                    class={`col-${toCssClass(column)}`}
                    scope="col"
                    data-column={column}
                    data-is-pk={props.primaryKeys.includes(column) ? "1" : "0"}
                    data-column-type={detail?.type?.toLowerCase() ?? ""}
                    data-column-not-null={detail?.notNull ? "1" : "0"}
                    data-column-description={columnDescription ?? undefined}
                  >
                    {column}
                  </th>
                );
              })}
            </tr>
          </thead>
          <tbody>
            <tr>
              {props.columns.map((column) => (
                <td
                  class={`col-${toCssClass(column)} type-${valueTypeClass(
                    props.row[column],
                  )}`}
                >
                  {renderForeignKeyValue({
                    databaseUrlName: props.databaseUrlName,
                    column,
                    labelSpecByColumn,
                    value: props.row[column],
                  })}
                </td>
              ))}
            </tr>
          </tbody>
        </table>
      </div>
      {props.foreignKeyTables.length > 0 ? (
        <section>
          <h2>Links from other tables</h2>
          <ul>
            {props.foreignKeyTables.map((entry) => (
              <li>
                <a href={entry.link}>
                  {formatCount(entry.count)} row{entry.count === 1 ? "" : "s"}
                </a>{" "}
                from {entry.otherColumn} in {entry.otherTable}
              </li>
            ))}
          </ul>
        </section>
      ) : null}
    </PageShell>
  );
}

async function renderCannedQuery(
  c: Context,
  registry: DatabaseRegistry,
  databaseName: string,
  databaseUrlName: string,
  queryName: string,
  canned: {
    sql: string;
    title?: string;
    description?: string;
    description_html?: string;
  },
  auth: AuthManager,
): Promise<Response> {
  const actor = auth.actorFromRequest(c.req.raw);
  const allowed = auth.allowed(
    "execute-sql",
    { type: "database", database: databaseName },
    actor,
  );
  if (!allowed) {
    return renderPage(
      c,
      <PageShell
        crumbs={[
          { label: "home", href: "/" },
          { label: databaseName, href: databasePath(databaseUrlName) },
          { label: queryName, href: databaseQueryPathName(databaseUrlName, queryName) },
        ]}
        title="Forbidden"
      >
        <ErrorMessage message="execute-sql is not allowed." />
      </PageShell>,
      403,
    );
  }
  const sql = canned.sql;
  const client = await registry.openClient(databaseName);
  try {
    const timings = new Timings();
    const params = collectQueryParams(c.req.url);
    const namedParams = extractNamedParams(sql);
    const exportParams = buildQueryExportParams({ params });
    const exportJsonUrl = buildQueryExportUrl(
      databaseQueryJsonPath(databaseUrlName, queryName),
      exportParams,
    );
    const exportCsvUrl = buildQueryExportUrl(
      databaseQueryCsvPath(databaseUrlName, queryName),
      exportParams,
    );
    let result: Awaited<ReturnType<typeof executeSelectQuery>> | null = null;
    let error: string | null = null;
    try {
      result = await timings.time("sql", () =>
        executeSelectQuery({ client, sql, params }),
      );
    } catch (err) {
      error = err instanceof Error ? err.message : String(err);
    }
    return renderPage(
      c,
      <PageShell
        crumbs={[
          { label: "home", href: "/" },
          { label: databaseName, href: databasePath(databaseUrlName) },
          { label: queryName, href: databaseQueryPathName(databaseUrlName, queryName) },
        ]}
        title={canned.title ?? queryName}
        timings={timings.isEmpty() ? undefined : timings.toJSON()}
      >
        <div class="page-header">
          <h1>{canned.title ?? queryName}</h1>
        </div>
        {canned.description_html ? (
          <div
            class="metadata-description"
            dangerouslySetInnerHTML={{ __html: canned.description_html }}
          />
        ) : canned.description ? (
          <p class="metadata-description">{canned.description}</p>
        ) : null}
        <form
          class="sql core"
          method="get"
          action={databaseQueryPathName(databaseUrlName, queryName)}
        >
          <h3>
            Custom SQL query
            {result ? ` returning ${formatCount(result.rows.length)} row${result.rows.length === 1 ? "" : "s"}` : ""}
            {result?.truncated ? " (truncated)" : ""}
          </h3>
          {namedParams.length > 0 ? (
            <div class="query-params">
              <h3>Query parameters</h3>
              {namedParams.map((name, index) => (
                <p>
                  <label for={`qp${index + 1}`}>{name}</label>{" "}
                  <input
                    type="text"
                    id={`qp${index + 1}`}
                    name={name}
                    value={params[name] ?? ""}
                  />
                </p>
              ))}
            </div>
          ) : null}
          <p>
            <input type="submit" value="Run SQL" />
          </p>
        </form>
        {result ? (
          <p class="export-links">
            This data as{" "}
            <a href={exportJsonUrl}>json</a>
            ,{" "}
            <a href={exportCsvUrl}>CSV</a>
          </p>
        ) : null}
        {error ? <p class="error">{error}</p> : null}
        {result ? (
          <div class="table-wrapper">
            <table class="rows-and-columns">
              <thead>
                <tr>
                  {result.columns.map((column) => (
                    <th
                      class={`col-${toCssClass(column)}`}
                      scope="col"
                      data-column={column}
                      data-is-pk="0"
                      data-column-type=""
                      data-column-not-null="0"
                    >
                      {column}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {result.rows.map((row) => (
                  <tr>
                    {result.columns.map((column) => (
                      <td
                        class={`col-${toCssClass(column)} type-${valueTypeClass(
                          row[column],
                        )}`}
                      >
                        {renderQueryCell(row[column])}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
      </PageShell>,
    );
  } finally {
    client.close();
  }
}

async function renderQueryEditor(
  c: Context,
  registry: DatabaseRegistry,
  databaseName: string,
  databaseUrlName: string,
  auth: AuthManager,
): Promise<Response> {
  const actor = auth.actorFromRequest(c.req.raw);
  const allowed = auth.allowed(
    "execute-sql",
    { type: "database", database: databaseName },
    actor,
  );
  if (!allowed) {
    return renderPage(
      c,
        <PageShell
          crumbs={[
            { label: "home", href: "/" },
            { label: databaseName, href: databasePath(databaseUrlName) },
          ]}
          title="Forbidden"
        >
        <ErrorMessage message="execute-sql is not allowed." />
      </PageShell>,
      403,
    );
  }
  const sql = c.req.query("sql") ?? "";
  const sqlRows = sqlTextRows(sql, 6);
  const url = new URL(c.req.url);
  const hideSql = url.searchParams.get("_hide_sql") === "1";
  const showHideUrl = new URL(url.toString());
  if (hideSql) {
    showHideUrl.searchParams.delete("_hide_sql");
  } else {
    showHideUrl.searchParams.set("_hide_sql", "1");
  }
  const showHideLink = `${showHideUrl.pathname}${showHideUrl.search}${showHideUrl.hash}`;
  const client = await registry.openClient(databaseName);
  try {
    const timings = new Timings();
    const params = collectQueryParams(c.req.url);
    const namedParams = extractNamedParams(sql);
    const schema = await registry.getSchema(databaseName);
    const editorSchema = buildEditorSchema(schema);
    const editorSchemaJson = JSON.stringify(editorSchema);
    const metadata = registry.getDatabaseMetadata(databaseName);
    const databaseColor = await registry.getDatabaseColor(databaseName);
    const exportParams = buildQueryExportParams({ sql, params });
    const exportJsonUrl = buildQueryExportUrl(
      databaseJsonPath(databaseUrlName),
      exportParams,
    );
    const exportCsvUrl = buildQueryExportUrl(
      databaseCsvPath(databaseUrlName),
      exportParams,
    );
    let result: Awaited<ReturnType<typeof executeSelectQuery>> | null = null;
    let error: string | null = null;
    if (sql.trim()) {
      try {
        result = await timings.time("sql", () =>
          executeSelectQuery({ client, sql, params }),
        );
      } catch (err) {
        error = err instanceof Error ? err.message : String(err);
      }
    }
    return renderPage(
      c,
      <PageShell
        crumbs={[
          { label: "home", href: "/" },
          { label: databaseName, href: databasePath(databaseUrlName) },
        ]}
        title="SQL"
        timings={timings.isEmpty() ? undefined : timings.toJSON()}
      >
        <div
          class="page-header"
          style={`border-color: #${databaseColor}`}
        >
          <h1>{metadata?.title ?? databaseName}</h1>
        </div>
        <form
          class="sql core"
          method="get"
          action={databasePath(databaseUrlName)}
        >
          <h3>
            Custom SQL query
            {result ? ` returning ${formatCount(result.rows.length)} row${result.rows.length === 1 ? "" : "s"}` : ""}
            {result?.truncated ? " (truncated)" : ""}{" "}
            <span class="show-hide-sql">
              (<a href={showHideLink}>{hideSql ? "show" : "hide"}</a>)
            </span>
          </h3>
          {hideSql ? (
            <input type="hidden" name="sql" value={sql} />
          ) : (
            <p>
              <textarea
                id="sql-editor"
                name="sql"
                rows={sqlRows}
                style={`height: ${sqlRows}em`}
              >
                {sql}
              </textarea>
            </p>
          )}
          {namedParams.length > 0 ? (
            <div class="query-params">
              <h3>Query parameters</h3>
              {namedParams.map((name, index) => (
                <p>
                  <label for={`qp${index + 1}`}>{name}</label>{" "}
                  <input
                    type="text"
                    id={`qp${index + 1}`}
                    name={name}
                    value={params[name] ?? ""}
                  />
                </p>
              ))}
            </div>
          ) : null}
          <p>
            {!hideSql ? (
              <Fragment><button id="sql-format" type="button" hidden>Format SQL</button>{" "}</Fragment>
            ) : null}
            <input type="submit" value="Run SQL" />
            {hideSql ? <input type="hidden" name="_hide_sql" value="1" /> : null}
          </p>
        </form>
        {result ? (
          <p class="export-links">
            This data as{" "}
            <a href={exportJsonUrl}>json</a>
            ,{" "}
            <a href={exportCsvUrl}>CSV</a>
          </p>
        ) : null}
        {error ? <p class="error">{error}</p> : null}
        {result ? (
          <div class="table-wrapper">
            <table class="rows-and-columns">
              <thead>
                <tr>
                  {result.columns.map((column) => (
                    <th
                      class={`col-${toCssClass(column)}`}
                      scope="col"
                      data-column={column}
                      data-is-pk="0"
                      data-column-type=""
                      data-column-not-null="0"
                    >
                      {column}
                    </th>
                  ))}
                </tr>
              </thead>
              <tbody>
                {result.rows.map((row) => (
                  <tr>
                    {result.columns.map((column) => (
                      <td
                        class={`col-${toCssClass(column)} type-${valueTypeClass(
                          row[column],
                        )}`}
                      >
                        {renderQueryCell(row[column])}
                      </td>
                    ))}
                  </tr>
                ))}
              </tbody>
            </table>
          </div>
        ) : null}
        <style>
          {`.cm-editor {
  resize: both;
  overflow: hidden;
  width: 80%;
  border: 1px solid #ddd;
}
.cm-completionIcon {
  box-sizing: content-box;
}`}
        </style>
        <script src="/-/static/sql-formatter-2.3.3.min.js" defer></script>
        <script src="/-/static/cm-editor-6.0.1.bundle.js"></script>
        <script
          id="sql-schema"
          type="application/json"
          dangerouslySetInnerHTML={{ __html: editorSchemaJson }}
        ></script>
        <script
          dangerouslySetInnerHTML={{
            __html: `window.addEventListener("DOMContentLoaded", () => {
  const schemaEl = document.getElementById("sql-schema");
  const schema = schemaEl ? JSON.parse(schemaEl.textContent || "{}") : {};
  const sqlFormat = document.querySelector("button#sql-format");
  const readOnly = document.querySelector("pre#sql-query");
  const sqlInput = document.querySelector("textarea#sql-editor");
  if (sqlFormat && !readOnly) {
    sqlFormat.hidden = false;
  }
  if (sqlInput && window.cm && typeof window.cm.editorFromTextArea === "function") {
    const editor = (window.editor = window.cm.editorFromTextArea(sqlInput, {
      schema,
    }));
    if (sqlFormat && window.sqlFormatter) {
      sqlFormat.addEventListener("click", () => {
        const formatted = window.sqlFormatter.format(editor.state.doc.toString());
        editor.dispatch({
          changes: {
            from: 0,
            to: editor.state.doc.length,
            insert: formatted,
          },
        });
      });
    }
  }
  if (sqlFormat && readOnly && window.sqlFormatter) {
    const formatted = window.sqlFormatter.format(readOnly.innerHTML);
    if (formatted !== readOnly.innerHTML) {
      sqlFormat.hidden = false;
      sqlFormat.addEventListener("click", () => {
        readOnly.innerHTML = formatted;
      });
    }
  }
});`,
          }}
        ></script>
      </PageShell>,
    );
  } finally {
    client.close();
  }
}

function ErrorMessage(props: { message: string }) {
  return (
    <section>
      <p class="error">{props.message}</p>
    </section>
  );
}

function formatValue(value: unknown): string {
  if (value == null) {
    return "null";
  }
  if (isExpandedLabel(value)) {
    return String(value.label);
  }
  if (typeof value === "object") {
    return JSON.stringify(value);
  }
  return String(value);
}

function renderQueryCell(value: unknown): string | JSX.Element {
  if (isHttpUrl(value)) {
    const url = String(value);
    return (
      <a href={url} rel="nofollow">
        {truncateUrl(url, URL_TRUNCATE_AT)}
      </a>
    );
  }
  return formatValue(value);
}

function isHttpUrl(value: unknown): boolean {
  return typeof value === "string" && /^https?:\/\//i.test(value);
}

function truncateUrl(url: string, length: number): string {
  if (!length || url.length <= length) {
    return url;
  }
  const bits = url.split(".");
  const ext = bits.length > 1 ? bits[bits.length - 1] : "";
  if (ext && ext.length <= 4 && !ext.includes("/")) {
    const rest = url.slice(0, url.length - (ext.length + 1));
    return `${rest.slice(0, Math.max(0, length - 1 - ext.length))}….${ext}`;
  }
  return `${url.slice(0, Math.max(0, length - 1))}…`;
}

function buildQueryExportParams(input: {
  sql?: string;
  params: Record<string, string | null>;
}): string {
  const search = new URLSearchParams();
  if (input.sql !== undefined) {
    search.set("sql", input.sql);
  }
  for (const [key, value] of Object.entries(input.params)) {
    if (value == null) {
      continue;
    }
    search.set(key, value);
  }
  return search.toString();
}

function buildQueryExportUrl(base: string, params: string): string {
  if (!params) {
    return base;
  }
  return `${base}?${params}`;
}

function escapeSqliteIdentifier(value: string): string {
  const escaped = value.replace(/"/g, '""');
  return `"${escaped}"`;
}

function valueTypeClass(value: unknown): string {
  const raw = isExpandedLabel(value) ? value.value : value;
  if (raw == null) {
    return "none";
  }
  if (typeof raw === "number") {
    return Number.isInteger(raw) ? "int" : "float";
  }
  if (typeof raw === "string") {
    return "str";
  }
  if (typeof raw === "boolean") {
    return "bool";
  }
  if (Array.isArray(raw)) {
    return "array";
  }
  return "json";
}

function formatRowSummary(input: {
  count: number;
  filters: ReturnType<typeof parseFiltersFromSearchParams>;
  sort: ReturnType<typeof resolveSort>;
  displayLimitAsGreater: boolean;
}): string {
  const parts: string[] = [];
  parts.push(formatRowSummaryCount(input.count, input.displayLimitAsGreater));
  const filterText = formatFilterSummary(input.filters);
  if (filterText) {
    parts.push(`where ${filterText}`);
  }
  if (input.sort?.column) {
    parts.push(
      `sorted by ${input.sort.column}${input.sort.desc ? " descending" : ""}`,
    );
  }
  return parts.join(" ");
}

function formatRowSummaryCount(count: number, displayLimitAsGreater: boolean): string {
  if (displayLimitAsGreater && count === COUNT_LIMIT + 1) {
    return `>${formatCount(COUNT_LIMIT)} rows`;
  }
  return `${formatCount(count)} row${count === 1 ? "" : "s"}`;
}

function formatFilterSummary(
  filters: ReturnType<typeof parseFiltersFromSearchParams>,
): string {
  const clauses: string[] = [];
  for (const filter of filters) {
    const values = filter.values.length > 0 ? filter.values : [""];
    for (const value of values) {
      const clause = formatFilterClause(filter.column, filter.op, value);
      if (clause) {
        clauses.push(clause);
      }
    }
  }
  return clauses.join(" and ");
}

function formatFilterClause(
  column: string,
  op: string,
  rawValue: string,
): string {
  switch (op) {
    case "exact":
      return `${column} = ${formatFilterValue(rawValue)}`;
    case "not":
      return `${column} != ${formatFilterValue(rawValue)}`;
    case "contains":
      return `${column} contains ${formatFilterValue(rawValue)}`;
    case "notcontains":
      return `${column} does not contain ${formatFilterValue(rawValue)}`;
    case "endswith":
      return `${column} ends with ${formatFilterValue(rawValue)}`;
    case "startswith":
      return `${column} starts with ${formatFilterValue(rawValue)}`;
    case "gt":
      return `${column} > ${formatFilterValue(rawValue)}`;
    case "gte":
      return `${column} >= ${formatFilterValue(rawValue)}`;
    case "lt":
      return `${column} < ${formatFilterValue(rawValue)}`;
    case "lte":
      return `${column} <= ${formatFilterValue(rawValue)}`;
    case "like":
      return `${column} like ${formatFilterValue(rawValue)}`;
    case "notlike":
      return `${column} not like ${formatFilterValue(rawValue)}`;
    case "glob":
      return `${column} glob ${formatFilterValue(rawValue)}`;
    case "in":
      return `${column} in ${formatFilterValue(rawValue)}`;
    case "notin":
      return `${column} not in ${formatFilterValue(rawValue)}`;
    case "arraycontains":
      return `${column} contains ${formatFilterValue(rawValue)}`;
    case "arraynotcontains":
      return `${column} does not contain ${formatFilterValue(rawValue)}`;
    case "date":
      return `${column} date ${formatFilterValue(rawValue)}`;
    case "isnull":
      return `${column} is null`;
    case "notnull":
      return `${column} is not null`;
    case "isblank":
      return `${column} is blank`;
    case "notblank":
      return `${column} is not blank`;
    default:
      return "";
  }
}

function formatFilterValue(value: string): string {
  if (value === "") {
    return '""';
  }
  const num = Number(value);
  if (!Number.isNaN(num) && value.trim() !== "") {
    return value;
  }
  return JSON.stringify(value);
}

function supportsSearchForColumns(
  columns: { name: string; type: string; notNull: boolean }[],
): boolean {
  return columns.some((column) => isTextType(column.type));
}

function filterColumns(columns: string[]): string[] {
  const deduped = new Set(columns);
  if (!deduped.has("rowid")) {
    return ["rowid", ...columns];
  }
  return columns;
}

function databasePath(databaseUrlName: string): string {
  return `/${encodeURIComponent(databaseUrlName)}`;
}

function databaseJsonPath(databaseUrlName: string): string {
  return `${databasePath(databaseUrlName)}.json`;
}

function databaseCsvPath(databaseUrlName: string): string {
  return `${databasePath(databaseUrlName)}.csv`;
}

function databaseQueryPath(databaseUrlName: string): string {
  return `${databasePath(databaseUrlName)}/-/query`;
}

function databaseQueryPathName(
  databaseUrlName: string,
  queryName: string,
): string {
  return `${databasePath(databaseUrlName)}/${encodeURIComponent(queryName)}`;
}

function databaseQueryJsonPath(
  databaseUrlName: string,
  queryName: string,
): string {
  return `${databaseQueryPathName(databaseUrlName, queryName)}.json`;
}

function databaseQueryCsvPath(
  databaseUrlName: string,
  queryName: string,
): string {
  return `${databaseQueryPathName(databaseUrlName, queryName)}.csv`;
}

function databaseTablePath(databaseUrlName: string, tableName: string): string {
  return `${databasePath(databaseUrlName)}/${encodeURIComponent(tableName)}`;
}

function databaseTableJsonPath(
  databaseUrlName: string,
  tableName: string,
): string {
  return `${databaseTablePath(databaseUrlName, tableName)}.json`;
}

function databaseRowPath(
  databaseUrlName: string,
  tableName: string,
  rowId: string,
): string {
  return `${databaseTablePath(databaseUrlName, tableName)}/${encodeURIComponent(
    rowId,
  )}`;
}

function databaseRowJsonPath(
  databaseUrlName: string,
  tableName: string,
  rowId: string,
): string {
  return `${databaseRowPath(databaseUrlName, tableName, rowId)}.json`;
}

function buildSqlLink(
  databaseUrlName: string,
  sql: string,
  params: Record<string, string>,
): string {
  const search = new URLSearchParams();
  search.set("sql", sql);
  for (const [key, value] of Object.entries(params)) {
    search.set(key, value);
  }
  return `${databasePath(databaseUrlName)}?${search.toString()}`;
}

function extractNamedParams(sql: string): string[] {
  const names: string[] = [];
  const seen = new Set<string>();
  const regex = /:([a-zA-Z0-9_]+)/g;
  let match: RegExpExecArray | null = null;
  while ((match = regex.exec(sql)) !== null) {
    const name = match[1];
    if (!name || seen.has(name)) {
      continue;
    }
    seen.add(name);
    names.push(name);
  }
  return names;
}

function sqlTextRows(sql: string, minRows: number): number {
  const rows = sql.trim().length > 0 ? sql.split("\n").length + 2 : minRows;
  return Math.max(minRows, rows);
}

function buildEditorSchema(schema: DatabaseSchema): Record<string, string[]> {
  const editorSchema: Record<string, string[]> = {};
  for (const table of Object.values(schema.tables)) {
    editorSchema[table.name] = table.columns.map((column) => column.name);
  }
  return editorSchema;
}

function toPathOnly(url: string): string {
  const parsed = new URL(url);
  return `${parsed.pathname}${parsed.search}${parsed.hash}`;
}

function isTextType(type: string): boolean {
  const normalized = type.toLowerCase();
  return (
    normalized.includes("char") ||
    normalized.includes("text") ||
    normalized.includes("clob")
  );
}

function formatRowHeading(input: {
  tableName: string;
  primaryKeys: string[];
  row: Record<string, unknown>;
  rowId: string;
}): string {
  const values =
    input.primaryKeys.length > 0
      ? input.primaryKeys.map((key) => formatRowHeadingValue(input.row[key]))
      : input.rowId.split(",");
  return `${input.tableName}: ${values.join(", ")}`;
}

function formatRowHeadingValue(value: unknown): string {
  const raw = isExpandedLabel(value) ? value.value : value;
  if (raw == null) {
    return "null";
  }
  return String(raw);
}

function responsiveTableStyle(columns: string[]): string {
  const lines = columns.map(
    (column, index) =>
      `    .rows-and-columns td:nth-of-type(${index + 1}):before { content: "${escapeCssString(
        column,
      )}"; }`,
  );
  return `@media only screen and (max-width: 576px) {\n${lines.join("\n")}\n}`;
}

function escapeCssString(value: string): string {
  return value
    .replace(/\\/g, "\\\\")
    .replace(/"/g, '\\"')
    .replace(/\n/g, " ");
}

const INDEX_TRUNCATE_AT = 5;
const URL_TRUNCATE_AT = 50;

async function buildIndexDatabaseInfo(
  registry: DatabaseRegistry,
  databaseName: string,
  databaseUrlName: string,
): Promise<{
  name: string;
  urlName: string;
  tablesCount: number;
  tablesAndViewsTruncated: string[];
  tablesAndViewsMore: boolean;
  color: string;
}> {
  const schema = await registry.getSchema(databaseName);
  const tables = Object.values(schema.tables).filter((table) => table.type !== "view");
  const incomingCounts = collectIncomingForeignKeyCounts(schema);
  const isMutable = registry.getDatabase(databaseName)?.mutable ?? false;
  const hasInspectCounts =
    !isMutable &&
    tables.every(
      (table) => registry.getInspectTableCount(databaseName, table.name) !== null,
    );
  const countsEnabled = hasInspectCounts
    ? true
    : await shouldComputeTableCounts(registry, databaseName);
  const client =
    !hasInspectCounts && countsEnabled ? await registry.openClient(databaseName) : null;
  try {
    const tableRows = await Promise.all(
      tables.map(async (table) => {
        const inspectCount = registry.getInspectTableCount(databaseName, table.name);
        const count =
          inspectCount ??
          (countsEnabled && client ? await countTableRows(client, table.name) : null);
        const outgoing = filterSimpleForeignKeys(table.foreignKeys).length;
        const incoming = incomingCounts.get(table.name) ?? 0;
        return {
          name: table.name,
          count,
          relationships: incoming + outgoing,
        };
      }),
    );
    const sorted = tableRows
      .map((row) => ({
        ...row,
        relationships: countsEnabled ? 0 : row.relationships,
      }))
      .sort(
        (a, b) =>
          b.relationships - a.relationships ||
          (Number(b.count ?? 0) - Number(a.count ?? 0)) ||
          b.name.localeCompare(a.name),
      )
      .slice(0, INDEX_TRUNCATE_AT)
      .map((table) => table.name);
  return {
    name: databaseName,
    urlName: databaseUrlName,
    tablesCount: tables.length,
    tablesAndViewsTruncated: sorted,
    tablesAndViewsMore: tables.length > INDEX_TRUNCATE_AT,
    color: await registry.getDatabaseColor(databaseName),
  };
  } finally {
    client?.close();
  }
}

function collectIncomingForeignKeyCounts(schema: DatabaseSchema): Map<string, number> {
  const counts = new Map<string, number>();
  for (const table of Object.values(schema.tables)) {
    const outgoing = filterSimpleForeignKeys(table.foreignKeys);
    for (const fk of outgoing) {
      counts.set(fk.table, (counts.get(fk.table) ?? 0) + 1);
    }
  }
  return counts;
}

function filterSimpleForeignKeys(
  foreignKeys: DatabaseSchema["tables"][string]["foreignKeys"],
): DatabaseSchema["tables"][string]["foreignKeys"] {
  const idCounts = new Map<number, number>();
  for (const fk of foreignKeys) {
    idCounts.set(fk.id, (idCounts.get(fk.id) ?? 0) + 1);
  }
  return foreignKeys.filter((fk) => idCounts.get(fk.id) === 1);
}

async function shouldComputeTableCounts(
  registry: DatabaseRegistry,
  databaseName: string,
): Promise<boolean> {
  const config = registry.getDatabase(databaseName);
  if (!config) {
    return false;
  }
  try {
    const stats = await stat(config.filename);
    return stats.size < 100 * 1024 * 1024;
  } catch {
    return false;
  }
}

async function countTableRows(
  client: SqliteClient,
  tableName: string,
): Promise<number> {
  try {
    const { rows } = await client.execute(
      `select count(*) as count from (select * from ${escapeIdentifier(
        tableName,
      )} limit 10001)`,
    );
    const value = rows[0]?.count;
    const parsed = typeof value === "number" ? value : Number(value ?? 0);
    return Number.isNaN(parsed) ? 0 : parsed;
  } catch {
    return 0;
  }
}

async function fetchIncomingForeignKeyTables(
  client: SqliteClient,
  schema: DatabaseSchema,
  databaseUrlName: string,
  tableName: string,
  row: Record<string, unknown>,
): Promise<
  Array<{
    otherTable: string;
    column: string;
    otherColumn: string;
    count: number;
    link: string;
  }>
> {
  const table = schema.tables[tableName];
  if (!table) {
    return [];
  }
  const primaryKeys =
    table.primaryKeys.length > 0 ? table.primaryKeys : ["rowid"];
  if (primaryKeys.length !== 1) {
    return [];
  }
  const pk = primaryKeys[0];
  if (!pk) {
    return [];
  }
  const pkValue = row[pk];
  if (pkValue == null) {
    return [];
  }
  const incoming = getIncomingForeignKeys(schema, tableName);
  if (incoming.length === 0) {
    return [];
  }
  const selectSql = incoming
    .map(
      (fk) =>
        `(select count(*) from ${escapeIdentifier(
          fk.otherTable,
        )} where ${escapeIdentifier(fk.otherColumn)} = ?)`,
    )
    .join(", ");
  try {
    const { rows, columns } = await client.execute(
      `select ${selectSql}`,
      incoming.map(() => pkValue),
    );
    const firstRow = rows[0];
    const rowValues = firstRow
      ? columns.map((column) => firstRow[column])
      : [];
    return incoming.map((fk, index) => {
      const countValue = Number(rowValues[index] ?? 0);
      const key = fk.otherColumn.startsWith("_")
        ? `${fk.otherColumn}__exact`
        : fk.otherColumn;
      const link = `${databaseTablePath(
        databaseUrlName,
        fk.otherTable,
      )}?${encodeURIComponent(key)}=${encodeURIComponent(String(pkValue))}`;
      return {
        ...fk,
        count: Number.isNaN(countValue) ? 0 : countValue,
        link,
      };
    });
  } catch {
    return [];
  }
}

function renderForeignKeyValue(props: {
  databaseUrlName: string;
  column: string;
  labelSpecByColumn: Map<
    string,
    ReturnType<typeof resolveLabelExpansion>["specs"][number]
  >;
  value: unknown;
}): string | JSX.Element {
  const spec = props.labelSpecByColumn.get(props.column);
  if (!spec) {
    if (isHttpUrl(props.value)) {
      const url = String(props.value);
      return (
        <a href={url} rel="nofollow">
          {truncateUrl(url, URL_TRUNCATE_AT)}
        </a>
      );
    }
    return formatValue(props.value);
  }
  if (props.value == null) {
    return formatValue(props.value);
  }
  const rawValue = isExpandedLabel(props.value)
    ? props.value.value
    : props.value;
  if (rawValue == null) {
    return formatValue(props.value);
  }
  const href = databaseRowPath(
    props.databaseUrlName,
    spec.otherTable,
    String(rawValue),
  );
  if (isExpandedLabel(props.value)) {
    return (
      <span>
        <a href={href}>{String(props.value.label)}</a>
        {"\u00A0"}
        <em>{String(props.value.value)}</em>
      </span>
    );
  }
  return <a href={href}>{formatValue(props.value)}</a>;
}

function MetadataDescription(props: {
  metadata: Metadata | DatabaseMetadata | TableMetadata | null;
}) {
  const metadata = props.metadata;
  if (!metadata) {
    return null;
  }
  if (metadata.description_html) {
    return (
      <div
        dangerouslySetInnerHTML={{ __html: metadata.description_html }}
        class="metadata-description"
      />
    );
  }
  if (metadata.description) {
    return <p class="metadata-description">{metadata.description}</p>;
  }
  return null;
}

function encodeRowId(
  row: Record<string, unknown>,
  primaryKeys: string[],
): string {
  return primaryKeys
    .map((key) => {
      const value = row[key];
      if (isExpandedLabel(value)) {
        return encodeURIComponent(String(value.value));
      }
      return encodeURIComponent(String(value));
    })
    .join(",");
}

function isExpandedLabel(
  value: unknown,
): value is { value: unknown; label: unknown } {
  return (
    typeof value === "object" &&
    value !== null &&
    "value" in value &&
    "label" in value
  );
}

function FacetPanel(props: {
  facetResults: Awaited<ReturnType<typeof computeFacetResults>> | null;
}) {
  if (!props.facetResults) {
    return null;
  }
  const facets = Object.values(props.facetResults.results);
  if (facets.length === 0) {
    return null;
  }
  return (
    <aside class="facets">
      <h2>Facets</h2>
      {facets.map((facet) => (
        <div class="facet facet-info" data-column={facet.name}>
          <h3 class="facet-title">{facet.name}</h3>
          <ul class="facet-values">
            {facet.results.map((result) => (
              <li>
                <a href={result.toggle_url} class={result.selected ? "selected" : ""}>
                  {result.label} ({result.count})
                </a>
              </li>
            ))}
          </ul>
        </div>
      ))}
    </aside>
  );
}

function getMetadataFacets(
  registry: DatabaseRegistry,
  databaseName: string,
  tableName: string,
): string[] {
  const tableMetadata = registry.getTableMetadata(databaseName, tableName);
  const facets = tableMetadata?.facets;
  if (!Array.isArray(facets)) {
    return [];
  }
  return facets.filter((facet): facet is string => typeof facet === "string");
}

type Crumb = { label: string; href: string };

function PageShell(props: {
  title: string;
  crumbs: Crumb[];
  children: unknown;
  timings?: TimingEntry[];
}) {
  const timingEntries = props.timings ?? [];
  const timingSummary = buildTimingSummary(timingEntries);
  return (
    <Fragment>
      <div class="not-footer">
        <header class="hd">
          <nav>
            <p class="crumbs">
              {props.crumbs.map((crumb, index) => (
                <Fragment>
                  <a href={crumb.href}>{crumb.label}</a>
                  {index < props.crumbs.length - 1 ? " / " : null}
                </Fragment>
              ))}
            </p>
          </nav>
        </header>
        <section class="content">
          {props.children}
        </section>
      </div>
      <footer class="ft">
        <p>
          datasette-ts
          {timingSummary ? ` · ${timingSummary}` : ""}
        </p>
      </footer>
    </Fragment>
  );
}

function buildTimingSummary(entries: TimingEntry[]): string | null {
  if (entries.length === 0) {
    return null;
  }
  const total = entries.reduce((sum, entry) => sum + entry.time_ms, 0);
  return `Queries took ${formatTimingMs(total)}`;
}

function formatTimingMs(value: number): string {
  if (value < 1) {
    return `${value.toFixed(3)}ms`;
  }
  if (value < 1000) {
    return `${value.toFixed(1)}ms`;
  }
  return `${(value / 1000).toFixed(2)}s`;
}

function collectQueryParams(url: string): Record<string, string | null> {
  const params: Record<string, string | null> = {};
  const parsed = new URL(url);
  for (const [key, value] of parsed.searchParams.entries()) {
    if (key === "sql" || key.startsWith("_")) {
      continue;
    }
    params[key] = value;
  }
  return params;
}

function collectPersistedParams(
  url: URL,
  options: { includeSearch: boolean },
): Array<{ key: string; value: string }> {
  const params: Array<{ key: string; value: string }> = [];
  for (const [key, value] of url.searchParams.entries()) {
    if (key.startsWith("_filter_")) {
      continue;
    }
    if (key === "sql") {
      continue;
    }
    if (key === "_sort" || key === "_sort_desc" || key === "_sort_by_desc") {
      continue;
    }
    if (!options.includeSearch && key === "_search") {
      continue;
    }
    if (key.startsWith("_")) {
      params.push({ key, value });
    }
  }
  return params;
}

function collectExportParams(url: URL): Array<{ key: string; value: string }> {
  const params: Array<{ key: string; value: string }> = [];
  for (const [key, value] of url.searchParams.entries()) {
    if (
      key === "_next" ||
      key === "_shape" ||
      key === "_size" ||
      key === "_labels" ||
      key === "_label" ||
      key === "_stream" ||
      key === "_dl" ||
      key === "_nl" ||
      key === "_facet"
    ) {
      continue;
    }
    params.push({ key, value });
  }
  return params;
}

const FILTER_OPERATORS = [
  { value: "exact", label: "=" },
  { value: "not", label: "!=" },
  { value: "contains", label: "contains" },
  { value: "endswith", label: "ends with" },
  { value: "startswith", label: "starts with" },
  { value: "gt", label: ">" },
  { value: "gte", label: "≥" },
  { value: "lt", label: "<" },
  { value: "lte", label: "≤" },
  { value: "like", label: "like" },
  { value: "notlike", label: "not like" },
  { value: "glob", label: "glob" },
  { value: "in", label: "in" },
  { value: "notin", label: "not in" },
  { value: "arraycontains", label: "array contains" },
  { value: "arraynotcontains", label: "array does not contain" },
  { value: "date", label: "date" },
  { value: "isnull__1", label: "is null" },
  { value: "notnull__1", label: "is not null" },
  { value: "isblank__1", label: "is blank" },
  { value: "notblank__1", label: "is not blank" },
];

function removeFilterUrl(
  requestUrl: string,
  filter: ReturnType<typeof parseFiltersFromSearchParams>[number],
  value: string,
): string {
  const url = new URL(requestUrl);
  const key = `${filter.column}__${filter.op}`;
  const existing = url.searchParams.getAll(key);
  url.searchParams.delete(key);
  existing
    .filter((item) => item !== value)
    .forEach((item) => url.searchParams.append(key, item));
  return url.toString();
}

function removeWhereUrl(requestUrl: string, clause: string): string {
  const url = new URL(requestUrl);
  const existing = url.searchParams.getAll("_where");
  url.searchParams.delete("_where");
  existing
    .filter((item) => item !== clause)
    .forEach((item) => url.searchParams.append("_where", item));
  return url.toString();
}

function sortUrl(
  requestUrl: string,
  column: string,
  sort: ReturnType<typeof resolveSort>,
): string {
  const url = new URL(requestUrl);
  url.searchParams.delete("_next");
  if (sort?.column === column) {
    if (sort.desc) {
      url.searchParams.set("_sort", column);
      url.searchParams.delete("_sort_desc");
    } else {
      url.searchParams.set("_sort_desc", column);
      url.searchParams.delete("_sort");
    }
  } else {
    url.searchParams.set("_sort", column);
    url.searchParams.delete("_sort_desc");
  }
  url.searchParams.delete("_sort_by_desc");
  return url.toString();
}

function sortUrlDesc(requestUrl: string, column: string): string {
  const url = new URL(requestUrl);
  url.searchParams.delete("_next");
  url.searchParams.set("_sort_desc", column);
  url.searchParams.delete("_sort");
  url.searchParams.delete("_sort_by_desc");
  return url.toString();
}

function nextPageUrl(requestUrl: string, next: number): string {
  const url = new URL(requestUrl);
  url.searchParams.set("_next", String(next));
  return url.toString();
}

function exportUrl(
  requestUrl: string,
  databaseUrlName: string,
  tableName: string,
  format: "json" | "csv",
  extraParams?: Record<string, string | null>,
): string {
  const url = new URL(requestUrl);
  url.pathname = `${databaseTablePath(databaseUrlName, tableName)}.${format}`;
  url.searchParams.delete("_next");
  if (extraParams) {
    for (const [key, value] of Object.entries(extraParams)) {
      if (value === null) {
        url.searchParams.delete(key);
      } else {
        url.searchParams.set(key, value);
      }
    }
  }
  return url.toString();
}

function parseBooleanParam(value: string | null): boolean {
  if (!value) {
    return false;
  }
  return ["1", "true", "on", "yes"].includes(value.toLowerCase());
}

function facetUrl(requestUrl: string, column: string): string {
  const url = new URL(requestUrl);
  const existing = new Set(url.searchParams.getAll("_facet"));
  if (!existing.has(column)) {
    url.searchParams.append("_facet", column);
  }
  return url.toString();
}

function hideColumnUrl(requestUrl: string, column: string): string {
  const url = new URL(requestUrl);
  url.searchParams.append("_nocol", column);
  return url.toString();
}

function showOnlyColumnUrl(
  requestUrl: string,
  column: string,
  primaryKeys: string[],
): string {
  const url = new URL(requestUrl);
  url.searchParams.delete("_col");
  url.searchParams.delete("_nocol");
  url.searchParams.append("_col", column);
  primaryKeys.forEach((pk) => url.searchParams.append("_col", pk));
  return url.toString();
}

function toCssClass(value: string): string {
  return value.replace(/[^a-zA-Z0-9_-]/g, "_");
}

function formatCount(value: number): string {
  return new Intl.NumberFormat().format(value);
}

function escapeIdentifier(name: string): string {
  const escaped = name.replace(/"/g, '""');
  return `"${escaped}"`;
}

function formatOperator(op: string): string {
  const match =
    FILTER_OPERATORS.find((item) => item.value === op) ??
    FILTER_OPERATORS.find((item) => item.value === `${op}__1`);
  return match ? match.label : op;
}

function isNoArgOperator(op: string): boolean {
  const normalized = op.endsWith("__1") ? op.slice(0, -3) : op;
  return (
    normalized === "isnull" ||
    normalized === "notnull" ||
    normalized === "isblank" ||
    normalized === "notblank"
  );
}

function clearSearchUrl(requestUrl: string): string {
  const url = new URL(requestUrl);
  url.searchParams.delete("_search");
  return url.toString();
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
