import { readFile } from "node:fs/promises";

export type InspectData = Record<
  string,
  {
    hash?: string;
    size?: number;
    file?: string;
    tables?: Record<string, { count?: number }>;
  }
>;

export async function loadInspectData(
  inspectFile?: string,
): Promise<InspectData | undefined> {
  if (!inspectFile) {
    return undefined;
  }
  const raw = await readFile(inspectFile, "utf8");
  return JSON.parse(raw) as InspectData;
}
