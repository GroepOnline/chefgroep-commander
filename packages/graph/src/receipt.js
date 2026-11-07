import fs from 'node:fs';
import path from 'node:path';

export const PLAN_RECEIPT_FILE = 'plan-receipts.jsonl';

const RECEIPT_KEYS = Object.freeze(['operation', 'device_id', 'decision', 'audit_sha256']);

export function planReceiptLine(record) {
  const line = {};
  for (const key of RECEIPT_KEYS) line[key] = record[key] ?? null;
  return `${JSON.stringify(line)}\n`;
}

export function appendPlanReceipt(dir, record) {
  const line = planReceiptLine(record);
  fs.appendFileSync(path.join(dir, PLAN_RECEIPT_FILE), line, { encoding: 'utf8', flag: 'a' });
  return line;
}
