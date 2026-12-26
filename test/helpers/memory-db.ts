// The few D1 calls the custom order code makes, over node:sqlite with the real migrations.
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { sha256Base64Url } from '../../src/lib/crypto.ts';

export function memoryDb() {
  const sql = new DatabaseSync(':memory:');
  for (const f of ['0001_init.sql', '0002_custom_orders.sql', '0003_contact_messages.sql', '0003_gift_delivery.sql', '0004_tracking_emails.sql', '0005_style_quiz_orders.sql', '0006_gift_purchases.sql', '0007_gift_reminders.sql', '0008_buyer_emails.sql', '0009_gift_delivered_note.sql', '0010_gift_orders.sql', '0011_custom_order_confirm.sql', '0012_instagram_posts.sql', '0013_nail_sizes.sql', '0014_tax_state.sql', '0015_ready_sets.sql', '0016_paid_set_orders.sql']) {
    sql.exec(readFileSync(new URL(`../../migrations/${f}`, import.meta.url), 'utf8'));
  }
  const prepare = (query: string, args: unknown[] = []) => ({
    bind: (...a: unknown[]) => prepare(query, a),
    first: async () => sql.prepare(query).get(...(args as never[])) ?? null,
    all: async () => ({ results: sql.prepare(query).all(...(args as never[])) }),
    run: async () => ({ meta: { changes: Number(sql.prepare(query).run(...(args as never[])).changes) } }),
    allSync: () => ({ results: sql.prepare(query).all(...(args as never[])) }),
  });
  // D1's batch runs its statements as one transaction: all of them, or none on an error.
  const batch = async (stmts: ReturnType<typeof prepare>[]) => {
    sql.exec('BEGIN');
    try {
      const out = stmts.map((s) => s.allSync());
      sql.exec('COMMIT');
      return out;
    } catch (err) {
      sql.exec('ROLLBACK');
      throw err;
    }
  };
  return { sql, db: { prepare: (q: string) => prepare(q), batch } as unknown as D1Database };
}

export function addUser(sql: DatabaseSync, email: string): number {
  return Number(sql.prepare(`INSERT INTO users (email) VALUES (?)`).run(email).lastInsertRowid);
}

/** Signs a new account in the way createSession does: a sessions row keyed by the cookie token's hash. */
export async function signIn(sql: DatabaseSync, email: string): Promise<{ userId: number; token: string }> {
  const userId = addUser(sql, email);
  const token = `session-${userId}`;
  sql.prepare(`INSERT INTO sessions (id_hash, user_id, expires_at) VALUES (?, ?, ?)`)
    .run(await sha256Base64Url(token), userId, Math.floor(Date.now() / 1000) + 3600);
  return { userId, token };
}
