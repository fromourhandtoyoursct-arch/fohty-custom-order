// Issue #30: the added-to-bag pop-up said "Added White &amp; Gold Petals Oval to your bag",
// because the product card escaped the name and Hono's `html` template escaped it again.
import '../scripts/ts-hooks.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { ProductCard } from '../src/views/components/product-card';
import type { CatalogItem, CatalogSnapshot } from '../src/types';

const NAME = 'A & B "C"';
const item = {
  id: 'i1', name: NAME, imageIds: ['img1'], categoryIds: [],
  variations: [{ id: 'v1', itemId: 'i1', name: 'Set', priceCents: 3500, currency: 'USD', ordinal: 0 }],
  isArchived: false, updatedAt: '2026-12-01T00:00:00Z', ecomVisible: true,
} as unknown as CatalogItem;
const snap = { imageById: { img1: { id: 'img1', url: 'https://img.test/1.jpg' } } } as unknown as CatalogSnapshot;

// What a browser's attribute parser (and so `dataset.productName` in public/js/site.js) yields.
const decode = (s: string) => s
  .replace(/&quot;/g, '"').replace(/&#39;/g, "'").replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&amp;/g, '&');

// Bug: a double-escaped name decodes to `A &amp; B &quot;C&quot;`; a raw `"` in it would end the attribute early.
test('card attributes decode to the exact set name with no attribute breakout', async () => {
  const out = String(await ProductCard({ item, snap, ready: false }));
  const values = [...out.matchAll(/ (data-product-name|alt)="([^"]*)"/g)];
  assert.deepEqual(values.map((m) => m[1]), ['data-product-name', 'alt', 'data-product-name']);
  for (const [, attr, raw] of values) {
    assert.equal(decode(raw), NAME, `${attr} value ${raw}`);
  }
});
