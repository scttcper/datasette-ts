import fs from "node:fs/promises";
import path from "node:path";
import yaml from "yaml";

export type Metadata = {
  title?: string;
  description?: string;
  description_html?: string;
  license?: string;
  license_url?: string;
  source?: string;
  source_url?: string;
  about?: string;
  about_url?: string;
  databases?: Record<string, DatabaseMetadata>;
  plugins?: PluginsMetadata;
  settings?: SettingsMetadata;
};

export type PluginsMetadata = {
  "datasette-block-robots"?: DatasetteBlockRobotsConfig;
  [key: string]: unknown;
};

export type DatasetteBlockRobotsConfig = {
  allow_only_index?: boolean;
  disallow?: string[];
  literal?: string;
};

export type SettingsMetadata = {
  default_cache_ttl?: number;
  [key: string]: unknown;
};

export type DatabaseMetadata = {
  title?: string;
  description?: string;
  description_html?: string;
  license?: string;
  license_url?: string;
  source?: string;
  source_url?: string;
  about?: string;
  about_url?: string;
  tables?: Record<string, TableMetadata>;
  queries?: Record<string, CannedQuery>;
};

export type TableMetadata = {
  title?: string;
  description?: string;
  description_html?: string;
  license?: string;
  license_url?: string;
  source?: string;
  source_url?: string;
  about?: string;
  about_url?: string;
  label_column?: string;
  columns?: Record<string, string>;
  facets?: Array<string | Record<string, string>>;
  sortable_columns?: string[];
  sort?: string;
  sort_desc?: string;
};

export type CannedQuery = {
  sql: string;
  title?: string;
  description?: string;
  description_html?: string;
};

export async function loadMetadata(
  filename: string | undefined,
): Promise<Metadata | null> {
  if (!filename) {
    return null;
  }

  const contents = await fs.readFile(filename, "utf-8");
  const extension = path.extname(filename).toLowerCase();
  if (extension === ".yaml" || extension === ".yml") {
    return yaml.parse(contents) as Metadata;
  }
  if (extension === ".json") {
    return JSON.parse(contents) as Metadata;
  }
  throw new Error(`Unsupported metadata file extension: ${extension}`);
}
