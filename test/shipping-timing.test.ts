// #51 slice 2: one module (src/lib/shipping-timing.ts) holds the shipping timing words. Before the
// fix every set promised "ships within 1 to 2 business days" and Rush "next business day", whether
// the set was on hand or not, in fixed text spread over the checkout, emails and pages.
import '../scripts/ts-hooks.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';

const { bagAllReady, shippingTiming } = await import('../src/lib/shipping-timing.ts');

const READY = new Set(['I1', 'I2']);
const READY_TIMING = {
  standard: 'Ships in 2 to 3 business days, then delivered in 3 to 7 business days.',
  rush: 'Ships in 1 to 2 business days, priority delivery.',
};
const MADE_TIMING = {
  standard: 'Ships in 3 to 5 business days, then delivered in 3 to 7 business days.',
  rush: 'We make yours first. Ships in 1 to 2 business days, priority delivery.',
};
const timingFor = (lines: { item_id: string; qty: number }[]) => shippingTiming(bagAllReady(lines, READY));

// Catches: a bag of ready sets, one each, given the made-to-order timing or the old wording.
test('a bag of ready sets, one each, gets the ready timing word for word', () => {
  assert.deepEqual(timingFor([{ item_id: 'I1', qty: 1 }, { item_id: 'I2', qty: 1 }]), READY_TIMING);
});

// Catches: one made-to-order set in the bag not slowing the whole order, which ships together.
test('a bag with one made-to-order set gets the made-to-order timing word for word', () => {
  assert.deepEqual(timingFor([{ item_id: 'I1', qty: 1 }, { item_id: 'I9', qty: 1 }]), MADE_TIMING);
});

// Catches: a ready set bought twice promised as on hand, when the switch means one set.
test('a ready set with quantity 2 counts as made to order', () => {
  assert.deepEqual(timingFor([{ item_id: 'I1', qty: 2 }]), MADE_TIMING);
});

// Catches: two sizes of one ready set, each quantity 1, read as two sets on hand.
test('two lines of the same ready set count as made to order', () => {
  assert.deepEqual(timingFor([{ item_id: 'I1', qty: 1 }, { item_id: 'I1', qty: 1 }]), MADE_TIMING);
});

// Catches: a line with no item id (a set no longer in the catalog, or a Square order line made
// before the item id was sent) read as ready, and an empty list read as all ready.
test('a line with no item id, or no lines, is made to order', () => {
  assert.equal(bagAllReady([{ item_id: '', qty: 1 }], READY), false);
  assert.equal(bagAllReady([], READY), false);
});

// A grep, not a render: it covers every page, email and script at once, including copy a later
// change adds, which a render test of the known pages cannot. The pages that use the module are
// rendered in test/cart-shipping.test.ts, test/buyer-emails.test.ts, test/turnstile-routes.test.ts
// and test/style-quiz.test.ts.
// Catches: "next business day" anywhere, or "1 to 2 business days" promised for a standard set; a
// 1 to 2 days phrase is allowed only for Rush and for the studio's reply to a quote.
test('no page, email or script says "next business day" or "1 to 2 business days" for a standard set', () => {
  const allowedBefore = /(Ships in |Rush orders leave in |reply within |in touch within |from us within )$/;
  const found: string[] = [];
  for (const dir of ['src', 'public']) {
    for (const rel of readdirSync(dir, { recursive: true }) as string[]) {
      if (!/\.(ts|tsx|js|html)$/.test(rel)) continue;
      const path = join(dir, rel);
      const text = readFileSync(path, 'utf8');
      for (const m of text.matchAll(/next business day/gi)) found.push(`${path}: ${text.slice(m.index - 40, m.index + 20)}`);
      for (const m of text.matchAll(/1\s*(?:to|-)\s*2 business days/gi)) {
        if (!allowedBefore.test(text.slice(Math.max(0, m.index - 40), m.index))) found.push(`${path}: ${text.slice(m.index - 60, m.index + 25)}`);
      }
    }
  }
  assert.deepEqual(found, []);
});

// A grep, not a render, for the same reason as the case above. Catches (#51 follow-up): a page
// writing the Standard delivery days itself (as /subscriptions and the style quiz did), which keeps
// the old days when the module's days change.
test('the Standard delivery days are written only in src/lib/shipping-timing.ts', () => {
  const found: string[] = [];
  for (const dir of ['src', 'public']) {
    for (const rel of readdirSync(dir, { recursive: true }) as string[]) {
      if (!/\.(ts|tsx|js|html)$/.test(rel)) continue;
      const path = join(dir, rel);
      if (path === join('src', 'lib', 'shipping-timing.ts')) continue;
      if (/3\s*(?:to|-)\s*7 business days/i.test(readFileSync(path, 'utf8'))) found.push(path);
    }
  }
  assert.deepEqual(found, []);
});
