// The shape and length a shop set is listed under, read from its live Square names
// (issue #18): Square has only the hidden "MSC Inventory" category, so the words in
// the name decide the Shape and Length filters and the product page's "Shape:" line.
import '../scripts/ts-hooks.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import type { CatalogItem, CatalogSnapshot } from '../src/types.ts';

// Imported after the hooks: a static import would resolve catalog.ts's extensionless imports first.
const { itemLengths, itemShapes } = await import('../src/lib/catalog.ts');

const item = (name: string, categoryIds: string[] = ['MSC']): CatalogItem => ({
  id: name, name, imageIds: [], categoryIds, variations: [],
  isArchived: false, updatedAt: '2026-12-01T00:00:00Z', ecomVisible: true,
} as unknown as CatalogItem);
const SNAP = {
  items: [], imageById: {},
  categories: [
    { id: 'MSC', name: 'MSC Inventory' }, { id: 'COFFIN', name: 'Coffin' }, { id: 'PETITE', name: 'Petite' },
  ],
} as unknown as CatalogSnapshot;

// Bug this catches (issue #31): hiding Round from the Shape row by dropping it from
// SHOP_SHAPES, which would make a Round set show the Almond default.
test('a name with "Round" is still a Round set though its filter button is hidden', () => {
  assert.deepEqual(itemShapes(SNAP, item('Blush Chrome Round')), ['Round']);
});

// Bug: SHOP_SHAPES had no Oval, so Oval sets fell to the Almond default.
test('a name with "Oval" is an Oval set, not Almond', () => {
  assert.deepEqual(itemShapes(SNAP, item('White & Gold Petals Oval')), ['Oval']);
});

// Bug: "(Petite)" matched no length, so these sets were only under All.
test('a name with "(Petite)" is a Short set', () => {
  assert.deepEqual(itemLengths(SNAP, item('Converse Square (Petite)')), ['Short']);
});

// Bug: the short form "Sq" at the end of a name matched no shape, so it showed Almond.
test('a name ending in the word "Sq" is a Square set; "Long" stays its length', () => {
  const set = item('Matte Orange/Sweater/French Long Sq');
  assert.deepEqual(itemShapes(SNAP, set), ['Square']);
  assert.deepEqual(itemLengths(SNAP, set), ['Long']);
});

// Bug this catches: name words overriding the owner's Square categories once they exist.
test('Square categories that name a shape and Petite win over the name', () => {
  const set = item('Pink Oval Long Sq', ['MSC', 'COFFIN', 'PETITE']);
  assert.deepEqual(itemShapes(SNAP, set), ['Coffin']);
  assert.deepEqual(itemLengths(SNAP, set), ['Short']);
});
