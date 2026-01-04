import type { DatabaseSchema } from "../db/introspection.js";

export type IncomingForeignKey = {
  otherTable: string;
  column: string;
  otherColumn: string;
};

export function getIncomingForeignKeys(
  schema: DatabaseSchema,
  tableName: string,
): IncomingForeignKey[] {
  const incoming: IncomingForeignKey[] = [];
  for (const [otherTableName, table] of Object.entries(schema.tables)) {
    if (!table.foreignKeys.length) {
      continue;
    }
    const idCounts = new Map<number, number>();
    for (const fk of table.foreignKeys) {
      idCounts.set(fk.id, (idCounts.get(fk.id) ?? 0) + 1);
    }
    for (const fk of table.foreignKeys) {
      if (idCounts.get(fk.id) !== 1) {
        continue;
      }
      if (fk.table !== tableName) {
        continue;
      }
      incoming.push({
        otherTable: otherTableName,
        column: fk.to,
        otherColumn: fk.from,
      });
    }
  }
  return incoming;
}
