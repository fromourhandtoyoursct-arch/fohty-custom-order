// public/js/color-picker.js (#43), the color pop-up of /custom-order step 3: what it writes to each
// finger's `color_<key>` field, nail and button, and what Close, Escape and the backdrop leave alone.
// Runs the real script, after the real public/js/color-math.js, against a stub document, as
// test/custom-order-photos-client.test.ts does.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { FINGERS } from '../src/lib/custom-orders.ts';

const mathSrc = readFileSync(new URL('../public/js/color-math.js', import.meta.url), 'utf8');
const src = readFileSync(new URL('../public/js/color-picker.js', import.meta.url), 'utf8');
type Handler = (e: Record<string, unknown>) => unknown;
type El = ReturnType<typeof el>;

const doc: { activeElement: unknown; fire: (t: string, e?: Record<string, unknown>) => boolean } = {
  activeElement: null, fire: () => false,
};
function el(extra: object = {}) {
  const listeners: Record<string, Handler> = {};
  const self = {
    hidden: false, value: '', textContent: '', dataset: {} as Record<string, string>, style: {} as Record<string, string>,
    attrs: {} as Record<string, string>,
    listeners,
    setAttribute(k: string, v: string) { self.attrs[k] = v; },
    addEventListener(t: string, fn: Handler) { listeners[t] = fn; },
    focus() { doc.activeElement = self; },
    /** Fires a listener with a stub event; returns whether it called preventDefault. */
    fire(t: string, e: Record<string, unknown> = {}) {
      let prevented = false;
      listeners[t]!({ preventDefault() { prevented = true; }, ...e });
      return prevented;
    },
    ...extra,
  };
  return self;
}

/** Loads both scripts once over a fresh page: five fingers with empty colors unless `colors` sets one. */
function load(colors: Record<string, string> = {}) {
  const fingers = FINGERS.map(([key]) => ({
    key,
    btn: el({ hidden: true, textContent: 'Pick a color', dataset: { cpOpen: key, cpName: key } }),
    field: el({ value: colors[key] ?? '' }),
    nail: el(),
  }));
  const quick = ['#C8203F', '#27406B'].map((c) => el({ dataset: { cpQuick: c } }));
  const p = {
    heading: el(), wheel: el({ getBoundingClientRect: () => ({ left: 0, top: 0, width: 200, height: 200 }), setPointerCapture() {} }),
    marker: el(), preview: el(), code: el(), range: el({ value: '50' }), close: el(), all: el(), use: el(),
  };
  const inDlg: Record<string, El> = {
    '[data-cp-finger]': p.heading, '[data-cp-wheel]': p.wheel, '[data-cp-marker]': p.marker, '[data-cp-preview]': p.preview,
    '[data-cp-code]': p.code, '[data-cp-range]': p.range, '[data-cp-close]': p.close, '[data-cp-all]': p.all, '[data-cp-use]': p.use,
  };
  const focusable = [p.close, p.wheel, p.range, ...quick, p.all, p.use];
  const dlg = el({
    hidden: true,
    querySelector: (sel: string) => inDlg[sel] ?? null,
    querySelectorAll: (sel: string) => (sel === '[data-cp-quick]' ? quick
      : sel === 'button, input, [tabindex="0"]' ? focusable : []),
    contains: (node: unknown) => node === dlg || (focusable as unknown[]).includes(node) || Object.values(inDlg).includes(node as El),
  });
  const scrim = el({ hidden: true });
  const byName: Record<string, El> = {};
  for (const f of fingers) {
    byName[`[name="color_${f.key}"]`] = f.field;
    byName[`[data-cp-nail="${f.key}"]`] = f.nail;
  }
  const docEvents = el(); // a fresh set of document listeners for each load
  Object.assign(doc, {
    activeElement: null, addEventListener: docEvents.addEventListener, fire: docEvents.fire,
    querySelector: (sel: string) => (sel === '[data-cp]' ? dlg : sel === '[data-cp-scrim]' ? scrim : byName[sel] ?? null),
    querySelectorAll: (sel: string) => (sel === '[data-cp-open]' ? fingers.map((f) => f.btn) : []),
  });
  const ctx = { document: doc };
  runInNewContext(mathSrc, ctx);
  runInNewContext(src, ctx);
  const finger = (key: string) => fingers.find((f) => f.key === key)!;
  return { fingers, finger, quick, dlg, scrim, ...p };
}

/** The pop-up's parts all show the one code: preview, code text, marker and the wheel's accessible value. */
function assertShows(page: ReturnType<typeof load>, code: string) {
  assert.equal(page.code.textContent, code);
  assert.equal(page.preview.style.background, code);
  assert.equal(page.marker.style.background, code);
  assert.equal(page.wheel.attrs['aria-valuetext'], code);
}

// Catches: the color buttons left hidden when JavaScript runs, a pick not reaching the field the form sends,
// the nail left empty, the button still reading "Pick a color", or focus lost when the pop-up closes.
test('"Use this color" writes the code to the finger\'s field, fills its nail and renames its button', () => {
  const page = load();
  assert.ok(page.fingers.every((f) => !f.btn.hidden), 'the script shows each color button');
  const ring = page.finger('ring');
  ring.btn.fire('click');
  assert.equal(page.dlg.hidden, false);
  assert.equal(page.scrim.hidden, false);
  assert.equal(page.heading.textContent, 'ring', 'the heading names the finger');
  assert.equal(doc.activeElement, page.wheel, 'focus moves into the pop-up');
  page.quick[0]!.fire('click');
  assertShows(page, '#C8203F');
  page.use.fire('click');
  assert.equal(ring.field.value, '#C8203F');
  assert.equal(ring.nail.style.background, '#C8203F');
  assert.equal(ring.btn.textContent, 'Change color');
  assert.equal(page.dlg.hidden, true);
  assert.equal(page.scrim.hidden, true);
  assert.equal(doc.activeElement, ring.btn, 'focus returns to the finger\'s button');
  assert.equal(page.finger('thumb').field.value, '', 'other fingers are left alone');
});

// Catches: Close, Escape or a backdrop click saving the color shown, as "Use this color" does.
test('Close, Escape and the backdrop close the pop-up and change nothing', () => {
  const page = load();
  const thumb = page.finger('thumb');
  const shut: [string, () => void][] = [
    ['Close', () => page.close.fire('click')],
    ['Escape', () => assert.ok(doc.fire('keydown', { key: 'Escape' }), 'Escape is handled')],
    ['backdrop', () => page.scrim.fire('click')],
  ];
  for (const [how, close] of shut) {
    thumb.btn.fire('click');
    page.quick[1]!.fire('click');
    close();
    assert.equal(page.dlg.hidden, true, how);
    assert.equal(thumb.field.value, '', how);
    assert.equal(thumb.nail.style.background, undefined, how);
    assert.equal(thumb.btn.textContent, 'Pick a color', how);
    assert.equal(doc.activeElement, thumb.btn, `${how} returns focus`);
  }
});

// Catches: the pop-up opening at the default for a finger that has a color, a drag scrolling the page,
// or the wheel, slider and code falling out of step after a drag, an arrow key or the slider.
test('it opens at the finger\'s color, and the wheel, arrow keys and slider keep every part in step', () => {
  const page = load({ index: '#27406B' });
  page.finger('index').btn.fire('click');
  assertShows(page, '#27406B');
  const l = Number(page.range.value);
  assert.ok(Math.abs(l - 28.6) < 0.1, `the slider opens at the code's lightness, not ${l}`);

  // The right edge of the wheel's middle row: hue 0, full saturation, the lightness kept.
  assert.ok(page.wheel.fire('pointerdown', { clientX: 200, clientY: 100, pointerId: 1 }), 'a drag on the wheel does not scroll');
  assert.equal(page.marker.style.left, '100%');
  assert.equal(page.marker.style.top, '50%');
  assertShows(page, '#920000');
  assert.equal(page.range.style.background, 'linear-gradient(90deg, #000000, #FF0000, #FFFFFF)');

  assert.ok(page.wheel.fire('keydown', { key: 'ArrowLeft' }), 'an arrow key is handled');
  assert.equal(page.marker.style.left, '97.5%', 'ArrowLeft moves the marker left');
  assertShows(page, '#8E0404');

  page.range.value = '50';
  page.range.fire('input');
  assertShows(page, '#F90606');
  assert.match(page.wheel.style.background!, /^radial-gradient\(circle closest-side, #808080, transparent\), conic-gradient\(from 90deg, #FF0000, #FF00FF, /);
});

// Catches: "Use on all fingers" writing only the opened finger, so the studio gets one color and four blanks.
test('"Use on all fingers" writes the code to all five fingers', () => {
  const page = load();
  page.finger('middle').btn.fire('click');
  page.quick[1]!.fire('click');
  page.all.fire('click');
  for (const f of page.fingers) {
    assert.equal(f.field.value, '#27406B', f.key);
    assert.equal(f.nail.style.background, '#27406B', f.key);
    assert.equal(f.btn.textContent, 'Change color', f.key);
  }
  assert.equal(page.dlg.hidden, true);
});

// Catches: Tab from the last button (or Shift+Tab from the close button) leaving the pop-up for the page behind it.
test('Tab and Shift+Tab go round inside the pop-up', () => {
  const page = load();
  page.finger('pinky').btn.fire('click');
  page.use.focus();
  assert.ok(doc.fire('keydown', { key: 'Tab', shiftKey: false }));
  assert.equal(doc.activeElement, page.close);
  assert.ok(doc.fire('keydown', { key: 'Tab', shiftKey: true }));
  assert.equal(doc.activeElement, page.use);
  page.wheel.focus();
  assert.equal(doc.fire('keydown', { key: 'Tab', shiftKey: false }), false, 'Tab inside the pop-up is left to the browser');
});

// Catches: the keys listened for on the pop-up alone, so after a click on its note or code text (focus drops to
// the page body) Escape no longer closes it and Tab leaves it for the page behind.
test('with focus dropped to the page body, Escape still closes the pop-up and Tab goes back into it', () => {
  const page = load();
  const body = el();
  page.finger('ring').btn.fire('click');
  body.focus();
  assert.ok(doc.fire('keydown', { key: 'Tab', shiftKey: false }));
  assert.equal(doc.activeElement, page.close, 'Tab from the body goes to the first control');
  body.focus();
  assert.ok(doc.fire('keydown', { key: 'Tab', shiftKey: true }));
  assert.equal(doc.activeElement, page.use, 'Shift+Tab from the body goes to the last control');
  body.focus();
  assert.ok(doc.fire('keydown', { key: 'Escape' }), 'Escape is handled');
  assert.equal(page.dlg.hidden, true);
  assert.equal(doc.activeElement, page.finger('ring').btn);
  assert.equal(doc.fire('keydown', { key: 'Tab', shiftKey: false }), false, 'a closed pop-up leaves Tab to the page');
});

// Catches: a drag on the wheel scrolling the page on a phone (no `touch-action: none`), the pop-up running off a
// short screen (no max-height and scroll of its own), or the five color buttons shown with no JavaScript (a
// display rule on .cp-btn beating `hidden`). Text check: the tests have no layout engine to run these rules in.
test('global.css keeps a wheel drag from scrolling the page and lets the pop-up scroll inside itself', () => {
  const css = readFileSync(new URL('../public/global.css', import.meta.url), 'utf8');
  const rule = (sel: string) => css.match(new RegExp(`\\n${sel.replace(/[.[\]]/g, '\\$&')} \\{([^}]*)\\}`))?.[1] ?? assert.fail(`no ${sel} rule`);
  assert.match(rule('.cp-wheel'), /touch-action: none;/);
  assert.match(rule('.cp'), /max-height: calc\(100vh - 32px\); overflow-y: auto;/);
  assert.match(rule('.cp'), /width: min\(400px, calc\(100vw - 32px\)\);/, 'fits a 320px wide screen');
  assert.doesNotMatch(rule('.cp-btn'), /display:/);
  assert.doesNotMatch(css.slice(css.indexOf('\n.cp-btn {'), css.indexOf('\n.cp-a {')), /!important/);
});
