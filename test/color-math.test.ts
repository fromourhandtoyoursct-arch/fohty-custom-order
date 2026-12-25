// public/js/color-math.js (#43): a wheel position (hue, saturation) and a lightness to a `#RRGGBB`
// code and back, which the custom order color picker draws from. A classic browser script, so it is
// run in a vm context and its `coColor` global read, as test/custom-order-steps.test.ts runs its script.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { QUICK_PICKS } from '../src/lib/custom-orders.ts';

type HSL = { h: number; s: number; l: number };
type ColorMath = {
  hslToHex(h: number, s: number, l: number): string;
  hexToHsl(code: string): HSL | null;
  wheelToHs(x: number, y: number): { h: number; s: number };
  hsToWheel(h: number, s: number): { x: number; y: number };
};
const src = readFileSync(new URL('../public/js/color-math.js', import.meta.url), 'utf8');
const ctx: { coColor?: ColorMath } = {};
runInNewContext(src, ctx);
const C = ctx.coColor!;

const near = (a: number, b: number, what: string) => assert.ok(Math.abs(a - b) < 1e-9, `${what}: ${a} is not ${b}`);

// Catches: white, black or grey coming out tinted, or 50% grey rounding to #7F7F7F, so the studio gets a wrong code.
test('white, black and grey convert both ways at any hue', () => {
  for (const h of [0, 137, 300]) {
    assert.equal(C.hslToHex(h, 100, 100), '#FFFFFF', `white at hue ${h}`);
    assert.equal(C.hslToHex(h, 100, 0), '#000000', `black at hue ${h}`);
    assert.equal(C.hslToHex(h, 0, 50), '#808080', `grey at hue ${h}`);
  }
  assert.deepEqual({ ...C.hexToHsl('#FFFFFF') }, { h: 0, s: 0, l: 100 });
  assert.deepEqual({ ...C.hexToHsl('#000000') }, { h: 0, s: 0, l: 0 });
  const grey = C.hexToHsl('#808080')!;
  assert.equal(grey.s, 0);
  assert.equal(C.hslToHex(grey.h, grey.s, grey.l), '#808080');
});

// Catches: the six hues out of order with the wheel's conic-gradient (red, magenta, blue, cyan, green, yellow going clockwise).
test('pure hues land where the wheel draws them', () => {
  assert.equal(C.hslToHex(0, 100, 50), '#FF0000');
  assert.equal(C.hslToHex(60, 100, 50), '#FFFF00');
  assert.equal(C.hslToHex(120, 100, 50), '#00FF00');
  assert.equal(C.hslToHex(240, 100, 50), '#0000FF');
  assert.equal(C.hslToHex(360, 100, 50), '#FF0000', 'hue 360 is red again');
  // Red at the right, green up and to the left, as the wheel draws hue counterclockwise from the right.
  assert.deepEqual({ ...C.wheelToHs(1, 0) }, { h: 0, s: 100 });
  near(C.wheelToHs(Math.cos(2 * Math.PI / 3), Math.sin(2 * Math.PI / 3)).h, 120, 'green');
});

// Catches: a quick pick drifting by one step on the way to the wheel and back, so tapping it saves a different code.
test('each of the 16 quick picks comes back as the same code', () => {
  assert.equal(QUICK_PICKS.length, 16);
  for (const [code] of QUICK_PICKS) {
    const hsl = C.hexToHsl(code)!;
    assert.equal(C.hslToHex(hsl.h, hsl.s, hsl.l), code, code);
    const p = C.hsToWheel(hsl.h, hsl.s);
    const hs = C.wheelToHs(p.x, p.y);
    assert.equal(C.hslToHex(hs.h, hs.s, hsl.l), code, `${code} through the wheel position`);
  }
});

// Catches: a drag past the rim giving a saturation over 100, or the centre giving NaN for the hue.
test('a wheel point past the rim is on the rim, and the centre is hue 0 with no saturation', () => {
  const out = C.wheelToHs(3, 4);
  near(out.s, 100, 'saturation past the rim');
  near(out.h, Math.atan2(4, 3) * 180 / Math.PI, 'hue past the rim');
  assert.deepEqual({ ...C.wheelToHs(0, 0) }, { h: 0, s: 0 });
});

// Catches: a lower-case code refused (the server takes either case), or a bad saved value opening the picker on NaN.
test('hexToHsl reads either case and refuses anything that is not #RRGGBB', () => {
  assert.deepEqual(C.hexToHsl('#7fb08f'), C.hexToHsl('#7FB08F'));
  for (const bad of ['', '7FB08F', '#7FB08', '#7FB08FF', '#GGGGGG', 'red']) assert.equal(C.hexToHsl(bad), null, JSON.stringify(bad));
});
