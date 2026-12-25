// The few D1 calls the custom order code makes, over node:sqlite with the real migrations.
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';

export function memoryDb() {
  const sql = new DatabaseSync(':memory:');
  for (const f of ['0001_init.sql', '0002_custom_orders.sql', '0003_contact_messages.sql', '0003_gift_delivery.sql', '0004_tracking_emails.sql', '0005_style_quiz_orders.sql', '0006_gift_purchases.sql', '0007_gift_reminders.sql', '0008_buyer_emails.sql', '0009_gift_delivered_note.sql', '0010_gift_orders.sql', '0011_custom_order_confirm.sql']) {
    sql.exec(readFileSync(new URL(`../../migrations/${f}`, import.meta.url), 'utf8'));
  }
  const prepare = (query: string, args: unknown[] = []) => ({
    bind: (...a: unknown[]) => prepare(query, a),
    first: async () => sql.prepare(query).get(...(args as never[])) ?? null,
    all: async () => ({ results: sql.prepare(query).all(...(args as never[])) }),
    run: async () => ({ meta: { changes: Number(sql.prepare(query).run(...(args as never[])).changes) } }),
  });
  return { sql, db: { prepare: (q: string) => prepare(q) } as unknown as D1Database };
}

export function addUser(sql: DatabaseSync, email: string): number {
  return Number(sql.prepare(`INSERT INTO users (email) VALUES (?)`).run(email).lastInsertRowid);
}
