// /admin/orders reads its orders only through studioOrders, which does the
// studio-account check and the read in one step. Direct calls over the real
// migrations in an in-memory SQLite.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { DatabaseSync } from 'node:sqlite';
import { STUDIO_EMAIL, setOrderStatus, studioOrders } from '../src/lib/admin.ts';

// The few D1 calls studioOrders makes, over node:sqlite with the real migrations.
function memoryDb() {
  const sql = new DatabaseSync(':memory:');
  for (const f of ['0001_init.sql', '0002_custom_orders.sql']) {
    sql.exec(readFileSync(new URL(`../migrations/${f}`, import.meta.url), 'utf8'));
  }
  const prepare = (query: string, args: unknown[] = []) => ({
    bind: (...a: unknown[]) => prepare(query, a),
    first: async () => sql.prepare(query).get(...(args as never[])) ?? null,
    all: async () => ({ results: sql.prepare(query).all(...(args as never[])) }),
    run: async () => ({ meta: { changes: Number(sql.prepare(query).run(...(args as never[])).changes) } }),
  });
  return { sql, db: { prepare: (q: string) => prepare(q) } as unknown as D1Database };
}

function addUser(sql: DatabaseSync, email: string): number {
  return Number(sql.prepare(`INSERT INTO users (email) VALUES (?)`).run(email).lastInsertRowid);
}

function addOrder(sql: DatabaseSync, id: string, createdAt: number) {
  sql.prepare(`INSERT INTO custom_orders (id, email, brief_json, created_at) VALUES (?, 'c@example.test', '{}', ?)`).run(id, createdAt);
}

// Catches: orders read for a signed-out visitor, an unknown user id or another account.
test('studioOrders refuses everyone but the studio account', async () => {
  const { sql, db } = memoryDb();
  addOrder(sql, 'FOTHY-CO-A', 100);
  const other = addUser(sql, 'someone@example.test');
  for (const [who, id] of [['signed out', undefined], ['null id', null], ['unknown id', 999], ['another account', other]] as const) {
    assert.equal(await studioOrders(db, id), null, `studioOrders(${who})`);
  }
});

// Catches: a wrong order, a dropped row, or the studio refused when signed in in another case.
test('studioOrders gives the studio every order newest first', async () => {
  const { sql, db } = memoryDb();
  const studio = addUser(sql, STUDIO_EMAIL.toLowerCase());
  assert.deepEqual(await studioOrders(db, studio), [], 'no orders yet');
  addOrder(sql, 'FOTHY-CO-OLD', 100);
  addOrder(sql, 'FOTHY-CO-NEW', 300);
  addOrder(sql, 'FOTHY-CO-MID1', 200);
  addOrder(sql, 'FOTHY-CO-MID2', 200);
  const ids = (await studioOrders(db, studio))?.map((o) => o.id);
  assert.deepEqual(ids, ['FOTHY-CO-NEW', 'FOTHY-CO-MID2', 'FOTHY-CO-MID1', 'FOTHY-CO-OLD']);
});

// Catches: a status that is not saved, an old 'awaiting-review' row not read as
// New, Spam shown by default, a filter that lists the wrong orders, a bad status
// or a missing order saved, and a non-studio account able to set a status.
test('setOrderStatus saves a status and the filter lists by it', async () => {
  const { sql, db } = memoryDb();
  const studio = addUser(sql, STUDIO_EMAIL);
  const other = addUser(sql, 'someone@example.test');
  addOrder(sql, 'FOTHY-CO-A', 100);
  addOrder(sql, 'FOTHY-CO-B', 200);
  addOrder(sql, 'FOTHY-CO-C', 300);
  const list = async (filter?: string) =>
    (await studioOrders(db, studio, filter))?.map((o) => `${o.id}:${o.status}`);

  assert.deepEqual(await list(), ['FOTHY-CO-C:new', 'FOTHY-CO-B:new', 'FOTHY-CO-A:new'], 'awaiting-review reads as New');
  assert.equal(await setOrderStatus(db, studio, 'FOTHY-CO-C', 'spam'), true);
  assert.equal(await setOrderStatus(db, studio, 'FOTHY-CO-A', 'in-progress'), true);
  assert.deepEqual(await list(), ['FOTHY-CO-B:new', 'FOTHY-CO-A:in-progress'], 'Spam hidden by default');
  assert.deepEqual(await list('spam'), ['FOTHY-CO-C:spam']);
  assert.deepEqual(await list('new'), ['FOTHY-CO-B:new']);
  assert.deepEqual(await list('done'), [], 'a filter with no orders');
  assert.deepEqual(await list('bogus'), await list(), 'an unknown filter is the default');

  for (const [who, user, id, status] of [
    ['another account', other, 'FOTHY-CO-B', 'done'], ['signed out', undefined, 'FOTHY-CO-B', 'done'],
    ['unknown status', studio, 'FOTHY-CO-B', 'awaiting-review'], ['missing order', studio, 'FOTHY-CO-X', 'done'],
  ] as const) {
    assert.equal(await setOrderStatus(db, user, id, status), false, `setOrderStatus(${who})`);
  }
  assert.deepEqual(await list('new'), ['FOTHY-CO-B:new'], 'refused saves changed nothing');
});
