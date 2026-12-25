// Issue #11: under 980px (1240px with .header-booking, #35) public/global.css hides the header nav, and the header had no
// button that opened its four links, so phones and tablets could not reach Our Story,
// Shop, Made For You Monthly or Custom Order. The layout is rendered with a stub context;
// the menu runs the real public/js/site.js against stub elements.
import '../scripts/ts-hooks.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const { Layout } = await import('../src/views/layout.tsx');

async function render(path: string): Promise<string> {
  const c = { env: { EMAIL_FROM_NAME: 'FOHTY', SITE_ORIGIN: 'https://example.test' }, req: { path }, get: () => undefined };
  return String(await Layout({ c: c as never, title: 'Page', children: '' }));
}

const LINKS = [
  ['/about', 'Our Story'], ['/catalog', 'Shop'], ['/subscriptions', 'Made For You, Monthly'], ['/custom-order', 'Custom Order'],
];

// Bug: the header had no menu button and no panel holding the four links.
test('every page has a Menu button and a menu with the four nav links, the current page marked', async () => {
  const page = await render('/catalog');
  assert.match(page, /<button type="button" class="header-menu-btn" data-menu-open aria-label="Menu" aria-expanded="false" aria-controls="site-menu"/, 'GET /catalog');
  const menu = page.match(/<nav class="drawer" id="site-menu" data-menu hidden[^>]*>([\s\S]*?)<\/nav>/);
  assert.ok(menu, 'GET /catalog: no menu panel');
  const links = [...menu[1].matchAll(/<a href="([^"]+)"([^>]*)>([^<]+)<\/a>/g)];
  assert.deepEqual(links.map((m) => [m[1], m[3]]), LINKS, 'GET /catalog');
  assert.deepEqual(links.map((m) => m[2].includes('aria-current="page"')), [false, true, false, false], 'GET /catalog');
  // A page under a section (/custom-order/thanks, under /custom-order) marks that section; the home page marks none.
  const sub = (await render('/custom-order/thanks')).match(/data-menu hidden[^>]*>([\s\S]*?)<\/nav>/)![1];
  assert.match(sub, /<a href="\/custom-order" class="active" aria-current="page">/, 'GET /custom-order/thanks');
  assert.doesNotMatch((await render('/')).match(/data-menu hidden[^>]*>([\s\S]*?)<\/nav>/)![1], /active/, 'GET /');
  // The desktop nav keeps the same four links and its look (no active mark) at 980px and wider.
  const desktop = page.match(/<nav class="header-nav" aria-label="Primary">([\s\S]*?)<\/nav>/)![1];
  assert.deepEqual([...desktop.matchAll(/<a href="([^"]+)">([^<]+)<\/a>/g)].map((m) => [m[1], m[2]]), LINKS, 'GET /catalog');
});

// Bug (#35): with a fifth entry the nav needs about 1180px, so a 980px breakpoint let it overlap;
// and the four-entry header must not lose its links between 980px and 1240px.
test('the menu button is shown under 980px, or under 1240px when the header has .header-booking', () => {
  // No layout engine runs in this test, so the stylesheet rules are checked as text.
  const css = readFileSync('public/global.css', 'utf8');
  assert.match(css, /\n\.header-utils \.header-menu-btn \{ display: none; \}/);
  assert.match(css, /@media \(max-width: 980px\) \{\n  \.header-nav \{ display: none; \}\n  \.header-utils \.header-menu-btn \{ display: inline-flex; \}/);
  assert.match(css, /@media \(max-width: 1240px\) \{\n  \.header-booking \.header-nav \{ display: none; \}\n  \.header-booking \.header-utils \.header-menu-btn \{ display: inline-flex; \}\n\}/);
  assert.doesNotMatch(css, /@media \(max-width: 1240px\) \{\n  \.header-nav/, 'the 1240px rule hides the four-entry nav');
});

function el() {
  const listeners: Record<string, (e: unknown) => void> = {};
  const attrs: Record<string, string> = {};
  const classes = new Set<string>();
  return {
    hidden: true, style: {}, listeners, attrs, classes, focused: false,
    classList: { add: (c: string) => classes.add(c), remove: (c: string) => classes.delete(c) },
    setAttribute: (k: string, v: string) => { attrs[k] = v; },
    addEventListener(t: string, fn: (e: unknown) => void) { listeners[t] = fn; },
    focus() { focusedEl = this; },
  };
}
let focusedEl: unknown = null;

function boot() {
  const menu = el();
  const scrim = el();
  const btn = el();
  const close = el();
  const links = [el(), el(), el(), el()];
  Object.assign(menu, {
    querySelector: (s: string) => (s === 'a' ? links[0] : null),
    querySelectorAll: (s: string) => (s === 'a' ? links : []),
  });
  const els: Record<string, unknown> = { '[data-menu]': menu, '[data-menu-scrim]': scrim, '[data-menu-open]': btn };
  const keydown: ((e: { key: string }) => void)[] = [];
  const timers: (() => void)[] = [];
  const document = {
    body: { style: {} as Record<string, string> },
    querySelector: (s: string) => els[s] ?? null,
    querySelectorAll: (s: string) => (s === '[data-menu-close]' ? [close] : []),
    addEventListener(t: string, fn: (e: { key: string }) => void) { if (t === 'keydown') keydown.push(fn); },
  };
  runInNewContext(readFileSync(new URL('../public/js/site.js', import.meta.url), 'utf8'), {
    document, requestAnimationFrame: (fn: () => void) => fn(), setTimeout: (fn: () => void) => { timers.push(fn); return timers.length; },
    clearTimeout: (id: number) => { timers[id - 1] = () => {}; }, window: {},
  });
  const flush = () => timers.splice(0).forEach((fn) => fn());
  const open = () => {
    btn.listeners.click({});
    assert.equal(menu.hidden, false);
    assert.equal(scrim.hidden, false);
    assert.equal(btn.attrs['aria-expanded'], 'true');
    assert.equal(menu.attrs['aria-hidden'], 'false');
    assert.equal(focusedEl, links[0], 'focus moves to the first menu link on open');
    assert.equal(document.body.style.overflow, 'hidden');
  };
  const assertClosed = (how: string) => {
    assert.equal(btn.attrs['aria-expanded'], 'false', how);
    assert.equal(focusedEl, btn, `${how}: focus returns to the Menu button`);
    flush();
    assert.equal(menu.hidden, true, how);
    assert.equal(scrim.hidden, true, how);
    assert.equal(document.body.style.overflow, '', how);
  };
  return { menu, scrim, close, links, keydown, open, assertClosed, flush };
}

// Bug: nothing in site.js opened or closed a menu.
test('the Menu button opens the panel; Escape, the scrim, the close button and a link tap close it', () => {
  const m = boot();
  m.open();
  m.keydown.forEach((fn) => fn({ key: 'Escape' }));
  m.assertClosed('Escape');
  m.open();
  m.scrim.listeners.click({});
  m.assertClosed('tap outside');
  m.open();
  m.close.listeners.click({});
  m.assertClosed('close button');
  m.open();
  m.links[2].listeners.click({});
  m.assertClosed('link tap');
});

// Bug a quick close-then-open would hit: the close's delayed hide must not hide the reopened panel.
test('reopening the menu before the close finishes keeps it open', () => {
  const m = boot();
  m.open();
  m.keydown.forEach((fn) => fn({ key: 'Escape' }));
  m.open();
  m.flush();
  assert.equal(m.menu.hidden, false);
});
