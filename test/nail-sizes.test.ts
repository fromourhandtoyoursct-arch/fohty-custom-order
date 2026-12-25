// Reading a saved size answer back (src/lib/nail-sizes.ts) for the studio's line; the form side is
// covered through the route in test/custom-order-sizes.test.ts.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { sizesLine } from '../src/lib/nail-sizes.ts';

// Catches: a brief with no answer or a damaged one shown with a size line, or a stored size outside
// XS to XL shown to the studio.
test('sizesLine shows nothing for no or unreadable answers and drops sizes outside XS to XL', () => {
  for (const v of [undefined, null, '', 'all 24', 5, [], {}, { left: ['L'] }, { left: 'L, M' }]) {
    assert.equal(sizesLine(v), '', `sizesLine(${JSON.stringify(v)})`);
  }
  assert.equal(sizesLine({ left: ['L', 'huge', 'm', 'S', 'XS'], right: null }), 'Thumb L, Pointer not given, Middle not given, Ring S, Pinky XS');
  assert.equal(sizesLine({ left: ['', '', '', '', ''], right: ['XXL', '', '', '', ''] }), 'All 24', 'every finger empty is All 24');
});
