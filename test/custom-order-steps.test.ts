// /custom-order shows one step at a time: public/js/custom-order.js sets `hidden` on the panes it is not
// showing and swaps Next, submit, Back and the shop link per step; public/global.css must let that
// `hidden` win over `.co-step { display: flex }`. Runs the real script against a stub document, as
// test/custom-order-photos-client.test.ts does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const src = readFileSync(new URL('../public/js/custom-order.js', import.meta.url), 'utf8');
type Handler = (e: unknown) => unknown;

function el(extra: object = {}) {
  const listeners: Record<string, Handler> = {};
  return {
    hidden: false, value: '', type: 'text', dataset: {} as Record<string, string>, style: {} as Record<string, string>,
    classList: { toggle() {}, add() {}, remove() {}, contains: () => false },
    listeners,
    addEventListener(t: string, fn: Handler) { listeners[t] = fn; },
    querySelector: () => null,
    querySelectorAll: () => [] as unknown[],
    focus() {},
    ...extra,
  };
}

function load() {
  const name = el();
  const panes = [1, 2, 3, 4].map((n) => el({
    dataset: { coPane: String(n) }, hidden: n !== 1,
    querySelectorAll: (sel: string) => (n === 1 && sel === '[data-co-required]' ? [name] : []),
  }));
  const parts: Record<string, ReturnType<typeof el>> = {
    '[data-co-next]': el(), '[data-co-submit]': el({ hidden: true }),
    '[data-co-prev]': el({ hidden: true }), '[data-co-back-shop]': el(), '[data-co-fill]': el(),
  };
  panes.forEach((p, i) => { parts[`[data-co-pane="${i + 1}"]`] = p; });
  const document = {
    querySelector: (sel: string) => parts[sel] ?? null,
    querySelectorAll: (sel: string) => (sel === '[data-co-pane]' ? panes : []),
  };
  runInNewContext(src, { document });
  const shown = () => panes.filter((p) => !p.hidden).map((p) => p.dataset.coPane);
  const buttons = () => ({
    next: !parts['[data-co-next]'].hidden, submit: !parts['[data-co-submit]'].hidden,
    back: !parts['[data-co-prev]'].hidden, shop: !parts['[data-co-back-shop]'].hidden,
  });
  const next = () => parts['[data-co-next]'].listeners.click({});
  const back = () => parts['[data-co-prev]'].listeners.click({});
  return { name, shown, buttons, next, back };
}

// Catches: more than one pane left showing, or Next/submit/Back/shop link out of step with the pane shown.
test('Next and Back show only the current pane and swap the buttons per step', () => {
  const s = load();
  assert.deepEqual(s.shown(), ['1']);
  assert.deepEqual(s.buttons(), { next: true, submit: false, back: false, shop: true });
  s.next();
  assert.deepEqual(s.shown(), ['1'], 'Next with step 1 required field empty stays on step 1');
  s.name.value = 'Ana';
  for (const step of ['2', '3']) {
    s.next();
    assert.deepEqual(s.shown(), [step]);
    assert.deepEqual(s.buttons(), { next: true, submit: false, back: true, shop: false }, `step ${step}`);
  }
  s.next();
  assert.deepEqual(s.shown(), ['4']);
  assert.deepEqual(s.buttons(), { next: false, submit: true, back: true, shop: false });
  s.back(); s.back(); s.back();
  assert.deepEqual(s.shown(), ['1']);
  assert.deepEqual(s.buttons(), { next: true, submit: false, back: false, shop: true });
});

// Catches: `.co-step { display: flex }` beating the `hidden` attribute, so all four steps show at once.
// Reads the stylesheet text: the tests have no layout engine to compute the pane's display.
// The attribute selector outranks plain `.co-step`, so the rule wins wherever it sits in the file.
test('global.css hides a .co-step with the hidden attribute', () => {
  const css = readFileSync(new URL('../public/global.css', import.meta.url), 'utf8');
  assert.match(css, /\n\.co-step \{ display: flex;/, 'the .co-step display: flex rule this one must beat');
  assert.match(css, /\n\.co-step\[hidden\] \{ display: none; \}/);
});

// Catches: `.co-back { display: inline-block }` beating `hidden`, so step 1 shows Back and steps 2 to 4 show
// "Back to shop". Text check for the same reason as above; `.co-nav [hidden]` outranks `.co-back` and `.co-next`.
test('global.css hides a hidden button or link in the step button row', () => {
  const css = readFileSync(new URL('../public/global.css', import.meta.url), 'utf8');
  assert.match(css, /\n\.co-back \{[^}]*display: inline-block;/, 'the .co-back display rule this one must beat');
  assert.match(css, /\n\.co-nav \[hidden\] \{ display: none; \}/);
});
