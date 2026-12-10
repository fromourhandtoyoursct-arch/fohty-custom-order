// Go-live migration check (issue #16): migrations 0002 to 0005 were never applied to
// the live D1, so the style quiz INSERT failed after go-live. `npm run check:migrations`
// must fail while `wrangler d1 migrations list fothy --remote` shows pending migrations.
// The wrangler output is stubbed by passing it to the verdict function directly.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync, readdirSync } from 'node:fs';
import { migrationVerdict, ONE_SHOT } from '../scripts/check-migrations.mjs';
import { memoryDb } from './helpers/memory-db.ts';

const PENDING = `
 ⛅️ wrangler 4.0.0
-------------------
Migrations to be applied:
┌────────────────────────────┐
│ Name                       │
├────────────────────────────┤
│ 0002_custom_orders.sql     │
├────────────────────────────┤
│ 0003_gift_delivery.sql     │
└────────────────────────────┘
`;

test('pending migrations fail the check (bug: go-live promoted a version over a D1 missing 0002 to 0005)', () => {
  const v = migrationVerdict(PENDING, 0);
  assert.equal(v.code, 1);
  assert.deepEqual(v.pending, ['0002_custom_orders.sql', '0003_gift_delivery.sql']);
  assert.match(v.message, /0003_gift_delivery\.sql \(one-shot ALTER TABLE/);
});

test('no pending migrations pass the check (bug: an applied database would block every go-live)', () => {
  const v = migrationVerdict(' ⛅️ wrangler 4.0.0\n✅ No migrations to apply!\n', 0);
  assert.equal(v.code, 0);
});

test('a failed or unrecognised wrangler run fails the check (bug: an auth error read as "nothing pending")', () => {
  assert.equal(migrationVerdict('✅ No migrations to apply!\n', 1).code, 2);
  const v = migrationVerdict('✘ [ERROR] Authentication error\n', 0);
  assert.equal(v.code, 2);
  assert.match(v.message, /Authentication error/);
});

test('every migration but the listed one-shot ones re-runs cleanly (bug: a re-applied migration aborts the go-live)', () => {
  const { sql } = memoryDb();
  const dir = new URL('../migrations/', import.meta.url);
  for (const f of readdirSync(dir).filter((n) => n.endsWith('.sql') && !ONE_SHOT.includes(n))) {
    // Twice: memoryDb() applies only its own fixed list, so a new file's first run
    // here may be its only one; the second run is the re-apply under test.
    const text = readFileSync(new URL(f, dir), 'utf8');
    sql.exec(text);
    assert.doesNotThrow(() => sql.exec(text), f);
  }
});
