// /custom-order shows one step at a time: public/js/custom-order.js sets `hidden` on the panes it is not
// showing and swaps Next, submit, Back and the shop link per step; public/global.css must let that
// `hidden` win over `.co-step { display: flex }`. Runs the real script against a stub document, as
// test/custom-order-photos-client.test.ts does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { US_STATE_LOOKUP } from '../src/lib/us-states.ts';
import { runPageScript } from './helpers/page-script.ts';

const src = readFileSync(new URL('../public/js/custom-order.js', import.meta.url), 'utf8');
// The size pills and checkbox live in their own script, which the page loads beside custom-order.js.
const sizesSrc = readFileSync(new URL('../public/js/nail-sizes.js', import.meta.url), 'utf8');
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

function load(withState = false) {
  const name = el();
  // Step 1's State box and its message (#50), as the page has them, with the page's #us-states data.
  const state = el({ dataset: { coState: '' }, classList: classes() });
  const stateErr = el({ hidden: true });
  const generalErr = el({ hidden: true });
  const step1: Record<string, ReturnType<typeof el>> = { '[data-co-state-error]': stateErr, '[data-co-error]': generalErr };
  const panes = [1, 2, 3, 4].map((n) => el({
    dataset: { coPane: String(n) }, hidden: n !== 1,
    querySelector: (sel: string) => (n === 1 && withState ? step1[sel] ?? null : null),
    querySelectorAll: (sel: string) => (n === 1 && sel === '[data-co-required]' ? (withState ? [name, state] : [name]) : []),
  }));
  const parts: Record<string, ReturnType<typeof el>> = {
    '[data-co-next]': el(), '[data-co-submit]': el({ hidden: true }),
    '[data-co-prev]': el({ hidden: true }), '[data-co-back-shop]': el(), '[data-co-fill]': el(),
    '[data-sz-box]': el({ hidden: true }), '[data-sz-all]': el(), '[data-sz-right]': el({ hidden: true }),
    '[data-sz-hand]': el({ hidden: true }), '[data-sz-differ]': el({ checked: false }),
    '[data-co-finger]': el({ hidden: true }),
  };
  panes.forEach((p, i) => { parts[`[data-co-pane="${i + 1}"]`] = p; });
  const modes = [el({ value: 'all24', checked: true }), el({ value: 'known', checked: false })];
  const uniformity = ['Yes, uniform look', 'No, I want variety', 'Open to suggestions'].map((value) => el({ value, checked: false }));
  const lists: Record<string, unknown[]> = { '[data-co-pane]': panes, '[data-sz-mode]': modes, '[data-uniformity]': uniformity };
  const lookup = { textContent: JSON.stringify(US_STATE_LOOKUP) };
  const document = {
    querySelector: (sel: string) => parts[sel] ?? null,
    querySelectorAll: (sel: string) => lists[sel] ?? [],
    getElementById: (id: string) => (id === 'us-states' ? lookup : null),
  };
  runPageScript(src, { document });
  runInNewContext(sizesSrc, { document });
  const shown = () => panes.filter((p) => !p.hidden).map((p) => p.dataset.coPane);
  const buttons = () => ({
    next: !parts['[data-co-next]'].hidden, submit: !parts['[data-co-submit]'].hidden,
    back: !parts['[data-co-prev]'].hidden, shop: !parts['[data-co-back-shop]'].hidden,
  });
  const next = () => parts['[data-co-next]'].listeners.click({});
  const back = () => parts['[data-co-prev]'].listeners.click({});
  return { name, state, stateErr, generalErr, shown, buttons, next, back, parts, modes, uniformity };
}

/** A classList that keeps its classes, so a test can see the red border go on. */
function classes() {
  const set = new Set<string>();
  return { toggle() {}, add: (c: string) => { set.add(c); }, remove: (c: string) => { set.delete(c); }, contains: (c: string) => set.has(c) };
}

// Catches (#50): Next on Step 1 passing a missing or unknown state, the state's own message not shown
// (or the general one shown for it alone), or a full name not turned into its code before sending.
test('Step 1 State: Next refuses an empty or unknown state with its message and puts the code in the box', () => {
  const s = load(true);
  s.name.value = 'Ana';
  for (const typed of ['', 'Conn']) {
    s.state.value = typed;
    s.next();
    assert.deepEqual(s.shown(), ['1'], `state ${JSON.stringify(typed)} stays on step 1`);
    assert.equal(s.stateErr.hidden, false, 'the state message shows');
    assert.equal(s.generalErr.hidden, true, 'the general message stays hidden when only the state is wrong');
    assert.ok(s.state.classList.contains('co-err'), 'the State box is marked');
  }
  s.state.value = ' new  york ';
  s.next();
  assert.deepEqual(s.shown(), ['2']);
  assert.equal(s.state.value, 'NY');
  assert.equal(s.stateErr.hidden, true, 'the state message is cleared');
});

// Catches: "I know my sizes" not opening the size box (or leaving the 24-nails line), "Send me all 24"
// not closing it, or the "different hands" checkbox not showing the right hand's row and the hand labels.
test('the size pills swap the box and the 24-nails line; the checkbox shows the second row', () => {
  const { parts, modes } = load();
  const pick = (i: number) => { modes.forEach((m, j) => { (m as { checked?: boolean }).checked = i === j; m.listeners.change({}); }); };
  const seen = () => ({ box: !parts['[data-sz-box]'].hidden, all: !parts['[data-sz-all]'].hidden });
  pick(1);
  assert.deepEqual(seen(), { box: true, all: false });
  const differ = parts['[data-sz-differ]'] as ReturnType<typeof el> & { checked: boolean };
  differ.checked = true; differ.listeners.change({});
  assert.deepEqual([parts['[data-sz-right]'].hidden, parts['[data-sz-hand]'].hidden], [false, false]);
  differ.checked = false; differ.listeners.change({});
  assert.deepEqual([parts['[data-sz-right]'].hidden, parts['[data-sz-hand]'].hidden], [true, true]);
  pick(0);
  assert.deepEqual(seen(), { box: false, all: true });
});

// Catches: the finger section staying shut on "No, I want variety", or staying open after another answer.
// Only the newly checked radio fires `change`, as in a browser.
test('the uniformity radios show the finger section only for "No, I want variety"', () => {
  const { parts, uniformity } = load();
  const pick = (i: number) => { uniformity.forEach((u, j) => { (u as { checked?: boolean }).checked = i === j; }); uniformity[i].listeners.change({}); };
  const open = () => !parts['[data-co-finger]'].hidden;
  assert.equal(open(), false, 'starts hidden');
  pick(1);
  assert.equal(open(), true, 'variety shows it');
  pick(0);
  assert.equal(open(), false, 'uniform look hides it again');
  pick(1); pick(2);
  assert.equal(open(), false, 'open to suggestions hides it again');
});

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

// Catches: `.co-finger-builder { display: flex }` beating `hidden`, so the finger section shows for every answer.
// Text check: the tests have no layout engine; the attribute selector outranks plain `.co-finger-builder`.
test('global.css hides a .co-finger-builder with the hidden attribute', () => {
  const css = readFileSync(new URL('../public/global.css', import.meta.url), 'utf8');
  assert.match(css, /\n\.co-finger-builder \{[^}]*display: flex;/, 'the .co-finger-builder display rule this one must beat');
  assert.match(css, /\n\.co-finger-builder\[hidden\] \{ display: none; \}/);
});
