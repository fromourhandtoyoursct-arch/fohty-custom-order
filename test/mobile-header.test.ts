// Issue #17: on a 375px phone the header row was 483px wide, so the Account icon was cut
// and the Bag pill was off screen, and every page scrolled sideways. The /subscriptions
// plan cards also needed a 320px column, wider than a 320px phone's content box.
import '../scripts/ts-hooks.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';

const { Layout } = await import('../src/views/layout.tsx');

// No layout engine runs in the test setup, so the phone rules are checked as stylesheet text.
const css = readFileSync('public/global.css', 'utf8');

/** The body of the first `@media (<query>) { ... }` block, or '' when there is none. */
function mediaBlock(query: string): string {
  const start = css.indexOf(`@media (${query}) {\n`);
  if (start < 0) return '';
  const end = css.indexOf('\n}\n', start);
  return css.slice(start, end);
}

// Bug: under 500px the brand's wordmark kept its full width, pushing Account and Bag off screen.
test('at phone widths the brand column shrinks and its wordmark truncates or hides', () => {
  const phone = mediaBlock('max-width: 500px');
  assert.match(phone, /\.header-inner \{ grid-template-columns: minmax\(0, 1fr\) auto; gap: 8px; \}/);
  assert.match(phone, /\.brand \{ min-width: 0;/);
  assert.match(phone, /\.brand-text \{ min-width: 0; overflow: hidden; text-overflow: ellipsis;/);
  assert.match(phone, /\.cart-pill-label \{ display: none; \}/);
  assert.match(mediaBlock('max-width: 360px'), /\.brand-text \{ display: none; \}/);
});

// Bug (#35): from 510px to 540px "Bag ·" wrapped onto two lines, so the header was not one line.
test('the Bag pill never wraps its label', () => {
  assert.match(css, /\n\.cart-pill \{\n  display: inline-flex;[^}]*white-space: nowrap;/);
});

// Bug: hiding the "Bag" word must leave the count: the label and the count are separate spans.
test('the Bag pill keeps its count outside the label that phones hide', async () => {
  const c = { env: { EMAIL_FROM_NAME: 'FOHTY', SITE_ORIGIN: 'https://example.test' }, req: { path: '/' }, get: () => undefined };
  const page = String(await Layout({ c: c as never, title: 'Page', children: '' }));
  assert.match(page, /<a class="cart-pill" href="\/cart" data-cart-open aria-label="Cart">[\s\S]*?<span class="cart-pill-label">Bag ·<\/span> <span data-cart-count>0<\/span>\s*<\/a>/, 'GET /');
});

// Bug: /subscriptions scrolled sideways at 320px: its plan grid needed a 320px column.
test('the subscription plan grid has no column minimum wider than the screen', () => {
  assert.match(css, /\.subs-cards \{[^}]*grid-template-columns: repeat\(auto-fit, minmax\(min\(320px, 100%\), 1fr\)\);/);
});
