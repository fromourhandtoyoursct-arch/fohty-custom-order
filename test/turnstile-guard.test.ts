// public/js/turnstile-guard.js: the client-side hold on a Turnstile form with no token
// (custom order and contact forms). Runs the real script against a stub document.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';

const src = readFileSync(new URL('../public/js/turnstile-guard.js', import.meta.url), 'utf8');
let onSubmit: (e: unknown) => void = () => {};
runInNewContext(src, { document: { addEventListener: (_t: string, fn: typeof onSubmit) => { onSubmit = fn; } } });

function submit(opts: { widget: boolean; token?: string; prevented?: boolean }) {
  const err = { hidden: true };
  const form = {
    querySelector(sel: string) {
      if (sel === '.cf-turnstile') return opts.widget ? {} : null;
      if (sel === '[data-turnstile-error]') return err;
      if (sel === '[name="cf-turnstile-response"]') return opts.token === undefined ? null : { value: opts.token };
      return null;
    },
  };
  const e = { target: form, defaultPrevented: !!opts.prevented, preventDefault() { e.defaultPrevented = true; } };
  onSubmit(e);
  return { prevented: e.defaultPrevented, errorShown: !err.hidden };
}

// Catches: a customer's typed contact message or order being lost to a server refusal
// because Send was clicked before the widget gave a token.
test('widget with no token yet: submit held back, inline error shown', () => {
  assert.deepEqual(submit({ widget: true }), { prevented: true, errorShown: true });
  assert.deepEqual(submit({ widget: true, token: '' }), { prevented: true, errorShown: true });
});

// Catches: the guard blocking a real customer once the widget has passed.
test('widget with a token: submit goes through', () => {
  assert.deepEqual(submit({ widget: true, token: 'tok' }), { prevented: false, errorShown: false });
});

// Catches: forms breaking when no site key is set (no widget rendered).
test('no widget: submit goes through', () => {
  assert.deepEqual(submit({ widget: false }), { prevented: false, errorShown: false });
});

// Catches: the bot error showing over the custom order form's own step-1 check.
test('submit already stopped by the form: left alone', () => {
  assert.deepEqual(submit({ widget: true, prevented: true }), { prevented: true, errorShown: false });
});
