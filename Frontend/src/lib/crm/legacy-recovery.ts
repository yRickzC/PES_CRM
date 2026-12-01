import { createEmptyData, type CrmData } from "./model";

const rowLimit = 500;
const byteLimit = 1_900_000;

type Collection = "contacts" | "personas" | "conversations" | "noReplyDays" | "opportunities" | "examples";
type Row = Exclude<CrmData[Collection], undefined>[number];
type RecoveryRow = { collection: Collection; row: Row; bytes: number };

const collections: Collection[] = ["contacts", "personas", "conversations", "noReplyDays", "opportunities", "examples"];

export function recoverableCount(data: CrmData): number {
  return collections.reduce((count, collection) => count + (data[collection]?.length ?? 0), 0);
}

export function recoveryBatches(data: CrmData): CrmData[] {
  const encoder = new TextEncoder();
  const groups = new Map<string, RecoveryRow[]>();
  for (const collection of collections) {
    for (const row of data[collection] ?? []) {
      const client = "contactId" in row ? row.contactId : row.id;
      const key = client || collection + "/" + ("id" in row ? row.id : row.date);
      const group = groups.get(key) ?? [];
      group.push({ collection, row, bytes: encoder.encode(JSON.stringify(row)).length + 1 });
      groups.set(key, group);
    }
  }

  const batches: CrmData[] = [];
  let current = createEmptyData();
  let count = 0;
  let bytes = 0;
  for (const group of groups.values()) {
    const size = group.reduce((total, row) => total + row.bytes, 0);
    if (group.length > rowLimit || size > byteLimit) {
      throw new Error("O histórico de um cliente ultrapassa o limite de recuperação em um lote.");
    }
    if (count + group.length > rowLimit || bytes + size > byteLimit) {
      batches.push(current);
      current = createEmptyData();
      count = 0;
      bytes = 0;
    }
    for (const { collection, row } of group) {
      const rows: Row[] = current[collection] ?? [];
      rows.push(row);
    }
    count += group.length;
    bytes += size;
  }
  if (count) batches.push(current);
  return batches;
}
