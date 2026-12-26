// Issue #56: the Ready to ship / Made to order label was light sage (faint on cream), and beside a
// long set name ("Matte Blue Lines Oval (Petite)") it broke into "Made to" over "order".
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

// No layout engine runs in the test setup, so the label rules are checked as stylesheet text.
const css = readFileSync('public/global.css', 'utf8');

function rule(selector: string): string {
  const escaped = selector.replace(/[.*+?^${}()|[\]\\]/g, '\\$&');
  const found = [...css.matchAll(new RegExp(`^${escaped} \\{([^}]*)\\}`, 'gm'))].map((m) => m[1]);
  assert.ok(found.length > 0, `no rule for ${selector}`);
  return found.join(';');
}

// Bug: the label stays the faint light sage `var(--sage)` instead of dark sage #4a7a5c.
test('the card and product page label is dark sage at weight 500, 12px', () => {
  const body = rule('.product-card-ready, .pdp-ready');
  assert.match(body, /color: var\(--sage-dark\);/);
  assert.match(css, /--sage-dark: #4a7a5c;/);
  assert.match(body, /font-weight: 500;/);
  assert.match(body, /font-size: 12px;/);
});

// Bug: the label wraps onto two lines, or the meta column shrinks beside a long name.
test('the card label stays on one line and its column does not shrink', () => {
  assert.match(rule('.product-card-ready'), /white-space: nowrap;/);
  assert.match(rule('.product-card-meta'), /flex-shrink: 0;/);
});
