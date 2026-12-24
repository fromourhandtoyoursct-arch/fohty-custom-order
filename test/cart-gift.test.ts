// The bag's "This is a gift" details in D1 (#25 slice 1, src/lib/cart-gift.ts), over the
// in-memory D1 with the real migrations.
import '../scripts/ts-hooks.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { memoryDb } from './helpers/memory-db.ts';

const { saveCartGift, loadCartGift, clearCartGift } = await import('../src/lib/cart-gift.ts');

const gift = { sender_name: 'Sam Lee', recipient_name: 'Dana Fox', recipient_email: 'dana@example.test', deliver_on: '2027-01-05', gift_message: 'Happy birthday, Dana!' };

// Catches: a save that drops a field, an edit that inserts a second row or keeps the old
// values, a clear that leaves the details (an unticked box would still send a gift), or a
// clear of one bag that touches another bag's details.
test('saveCartGift / loadCartGift / clearCartGift: save, read back, overwrite and clear one bag', async () => {
  const { db } = memoryDb();
  assert.equal(await loadCartGift(db, 'cartA'), null, 'a bag with no gift details reads as null');

  await saveCartGift(db, 'cartA', gift);
  await saveCartGift(db, 'cartB', { ...gift, recipient_name: 'Other' });
  assert.deepEqual({ ...(await loadCartGift(db, 'cartA')) }, gift);

  const edited = { ...gift, recipient_email: 'dana2@example.test', deliver_on: null, gift_message: '' };
  await saveCartGift(db, 'cartA', edited);
  assert.deepEqual({ ...(await loadCartGift(db, 'cartA')) }, edited);

  await clearCartGift(db, 'cartA');
  assert.equal(await loadCartGift(db, 'cartA'), null);
  assert.equal((await loadCartGift(db, 'cartB'))?.recipient_name, 'Other', 'clearing one bag leaves the other');
});

// Catches: a message over the 500 characters the issue allows being stored.
test('saveCartGift: a message over 500 characters is refused, 500 is kept', async () => {
  const { db } = memoryDb();
  await assert.rejects(saveCartGift(db, 'cartA', { ...gift, gift_message: 'x'.repeat(501) }), /CHECK constraint/);
  await saveCartGift(db, 'cartA', { ...gift, gift_message: 'x'.repeat(500) });
  assert.equal((await loadCartGift(db, 'cartA'))?.gift_message.length, 500);
});
