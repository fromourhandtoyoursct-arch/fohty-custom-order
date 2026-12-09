/**
 * Saves a contact form submission in the contact_messages table
 * (migrations/0003_contact_messages.sql). The table is created on first use too,
 * as custom_orders is, so a database the migration has not reached still saves.
 */
export async function saveContactMessage(db: D1Database, msg: { name: string; email: string; message: string }): Promise<void> {
  await db.prepare(
    `CREATE TABLE IF NOT EXISTS contact_messages (
      id INTEGER PRIMARY KEY AUTOINCREMENT, name TEXT NOT NULL, email TEXT NOT NULL,
      message TEXT NOT NULL, created_at INTEGER NOT NULL DEFAULT (unixepoch())
    )`
  ).run().catch(() => undefined);
  await db.prepare(`INSERT INTO contact_messages (name, email, message) VALUES (?, ?, ?)`)
    .bind(msg.name, msg.email, msg.message).run();
}
