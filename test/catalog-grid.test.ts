// Issue #29: on the shop and homepage one `.cgrid` column came out wider than the others
// (281, 324, 281 px at 1024 px), so photos, names and prices in a row did not line up.
// A `1fr` track has an automatic minimum, so the widest card content stretched its column.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// No layout engine runs in the test setup, so the column rules are checked as stylesheet text.
const css = readFileSync('public/global.css', 'utf8');

// Bug: a bare `1fr` track in any `.cgrid` rule lets long content widen one column.
test('every .cgrid column rule uses minmax(0, 1fr) tracks so all columns are equal', () => {
  const rules = [...css.matchAll(/\.cgrid \{[^}]*?grid-template-columns: ([^;]+);/g)].map((m) => m[1]);
  assert.deepEqual(rules, [
    'repeat(4, minmax(0, 1fr))',
    'repeat(3, minmax(0, 1fr))',
    'repeat(2, minmax(0, 1fr))',
    'minmax(0, 1fr)',
  ]);
});
