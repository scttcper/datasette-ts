# datasette-ts

TypeScript-first Datasette-style explorer for SQLite, with local serve and Cloudflare Workers deploy.

## Install

```bash
npm install -g datasette-ts
# or
npx datasette-ts --help
```

## Quickstart (local)

```bash
datasette-ts serve ./my.db --port 8001
```

Open `http://127.0.0.1:8001`.

## Inspect a database

```bash
datasette-ts inspect ./my.db --inspect-file inspect-data.json
```

## Deploy to Cloudflare

First, set up Alchemy ([docs](https://alchemy.run/getting-started)):

```bash
npx alchemy configure
npx alchemy login
```

Then deploy:

```bash
# Deploy with name derived from filename
datasette-ts deploy cloudflare ./my.db

# Deploy with explicit name
datasette-ts deploy cloudflare ./my.db --name my-app

# Deploy with a specific Alchemy profile
datasette-ts deploy cloudflare ./my.db --name my-app --profile prod
```

This creates a Cloudflare Worker and D1 database with your data.

## CLI help

```bash
datasette-ts --help
datasette-ts serve --help
datasette-ts inspect --help
datasette-ts deploy cloudflare --help
```

## Build

```bash
npm run build
```

Build outputs:
- `dist/cli.js` (Node CLI entrypoint)
- `dist/worker.js` (Cloudflare Worker entrypoint)

The deploy command prefers `dist/worker.js` when present, so the published package ships a ready-to-bundle worker.

## Publish

```bash
npm version <patch|minor|major>
npm run build
npm pack
npm publish
```

## Status

- Works: local serve, inspect data export, Cloudflare Workers deploy via Alchemy.
- Not yet: config files, plugins, write APIs.
