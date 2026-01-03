import { Hono } from "hono";

import { jsxRenderer } from "hono/jsx-renderer";

import { createApiHandler } from "../http/handler.js";
import { handleHtmlRequest } from "../http/html.js";
import type { DatabaseRegistry } from "../core/registry.js";

export function createApp(registry: DatabaseRegistry): Hono {
  const app = new Hono();
  const handler = createApiHandler(registry);

  app.use(
    "*",
    jsxRenderer(({ children }) => (
      <html>
        <head>
          <meta charSet="utf-8" />
          <meta name="viewport" content="width=device-width, initial-scale=1" />
          <title>Datasette TS</title>
          <style>{baseStyles}</style>
        </head>
        <body>
          <main class="container">{children}</main>
        </body>
      </html>
    )),
  );

  app.all("*", async (c) => {
    const path = new URL(c.req.url).pathname;
    if (path === "/.json" || path.endsWith(".json")) {
      return handler(c.req.raw);
    }
    return handleHtmlRequest(c, registry);
  });

  return app;
}

const baseStyles = `
  :root {
    color-scheme: light;
    font-family: "Georgia", "Times New Roman", serif;
    background: #f4f1ec;
    color: #1c1b1a;
  }
  body {
    margin: 0;
  }
  .container {
    max-width: 980px;
    margin: 0 auto;
    padding: 2rem 1.5rem 4rem;
  }
  h1 {
    font-size: 2.4rem;
    margin: 0.5rem 0 1.5rem;
  }
  a {
    color: #2f3a4c;
  }
  table {
    width: 100%;
    border-collapse: collapse;
    background: white;
  }
  th, td {
    border: 1px solid #d7d2c7;
    padding: 0.6rem;
    text-align: left;
    vertical-align: top;
  }
  th {
    background: #efeae1;
  }
  .table-wrap {
    overflow-x: auto;
    border: 1px solid #d7d2c7;
    background: white;
  }
  .pager {
    display: inline-block;
    margin-top: 1rem;
  }
  .error {
    color: #8a1c1c;
    font-weight: bold;
  }
`;
