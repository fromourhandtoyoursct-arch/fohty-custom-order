// Issue #59: both How to Apply guides, the last step on a set's page (src/routes/product.tsx) and
// step 3 on /subscriptions, tell the buyer to keep hands out of water for 2 to 4 hours, in place of
// the old one hour. Runs through the Worker over the in-memory D1 and a stub catalog cache.
// Imports the loader hooks first, so it also runs alone with `node --test`.
import '../scripts/ts-hooks.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memoryDb, signIn } from './helpers/memory-db.ts';
import { memoryKv } from './helpers/memory-kv.ts';

const { default: worker } = await import('../src/index.ts');

const ORIGIN = 'https://shop.example.test';
const ctx = { waitUntil() {}, passThroughOnException() {}, props: {} } as unknown as ExecutionContext;
/** One set, so /product/I1 renders; a fresh snapshot keeps getCatalog off Square. */
const SNAP = {
  schemaVersion: 2, version: 1, fetchedAt: Date.now(), imageById: {}, categories: [],
  items: [{
    id: 'I1', name: 'Ruby Set', imageIds: [], categoryIds: [], isArchived: false, updatedAt: '', ecomVisible: true,
    variations: [{ id: 'V1', itemId: 'I1', name: 'Medium', priceCents: 2999, currency: 'USD', ordinal: 0 }],
  }],
};
// The owner's words (issue #59 Design), written out here so a changed constant fails the test.
const SENTENCE = 'Once applied, keep your hands out of water for at least 2 to 4 hours for best adhesion.';

// Catches: the new sentence missing or doubled on either guide, or the old "at least one hour"
// water time left beside it, which would tell the buyer two different times.
test('a set page and /subscriptions show the 2 to 4 hours water line once and no old water time', async () => {
  const m = memoryDb();
  const { token } = await signIn(m.sql, 'ana@example.test');
  const env = { DB: m.db, SITE_ORIGIN: ORIGIN, SQUARE_LOCATION_ID: 'L1', CACHE: memoryKv({ 'catalog:current': JSON.stringify(SNAP) }) };
  for (const path of ['/product/I1', '/subscriptions']) {
    const res = await worker.fetch(new Request(`${ORIGIN}${path}`, { headers: { cookie: `__Host-session=${token}` } }), env as never, ctx);
    assert.equal(res.status, 200, `GET ${path} status`);
    const body = await res.text();
    assert.equal(body.split(SENTENCE).length - 1, 1, `GET ${path}: the 2 to 4 hours line once`);
    assert.doesNotMatch(body, /one hour/i, `GET ${path}: old water time`);
  }
});
