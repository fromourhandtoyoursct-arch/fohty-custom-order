// public/js/custom-order.js photo picker with ORDER_PHOTOS bound: what ends up in the
// named file input the form sends. Runs the real script against a stub document, as
// test/turnstile-guard.test.ts does. Photos are { name, type, size } stubs: the script
// reads only those, so no megabytes are allocated.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import { runInNewContext } from 'node:vm';
import { MAX_PHOTOS, MAX_PHOTO_BYTES, MAX_TOTAL_BYTES, PHOTO_ACCEPT } from '../src/lib/order-photos.ts';

const src = readFileSync(new URL('../public/js/custom-order.js', import.meta.url), 'utf8');
type Photo = { name: string; type: string; size: number };
type Handler = (e: unknown) => unknown;

function el(extra: object = {}) {
  const listeners: Record<string, Handler> = {};
  return {
    hidden: false, disabled: false, value: '', innerHTML: '', dataset: {} as Record<string, string>, style: {},
    classList: { toggle() {}, add() {}, remove() {} },
    listeners,
    addEventListener(t: string, fn: Handler) { listeners[t] = fn; },
    ...extra,
  };
}

/** Loads the script once; `decodes` is whether this browser can decode a HEIC (Safari can, Chrome cannot). */
function load(decodes: boolean) {
  const upload = el({
    accept: PHOTO_ACCEPT, files: [] as Photo[],
    hasAttribute: (a: string) => a === 'data-co-upload',
  });
  upload.dataset = { coMax: String(MAX_PHOTOS), coMaxBytes: String(MAX_PHOTO_BYTES), coMaxTotal: String(MAX_TOTAL_BYTES) };
  const parts = {
    '[data-co-next]': el(), '[data-co-submit]': el(), '[data-co-prev]': el(), '[data-co-back-shop]': el(),
    '[data-co-files]': upload, '[data-co-drop]': el(), '[data-co-photo-tags]': el(),
    '[data-co-photo-names]': el(), '[data-co-photo-skipped]': el({ hidden: true }),
  } as Record<string, ReturnType<typeof el>>;
  const document = {
    querySelector: (sel: string) => parts[sel] ?? null,
    querySelectorAll: (sel: string) => (sel === '[data-co-pane]' ? [el({ dataset: { coPane: '1' } })] : []),
    createElement: () => ({
      getContext: () => ({ drawImage() {} }),
      toBlob: (cb: (b: Blob) => void, type: string) => cb(new Blob(['jpeg'], { type })),
    }),
  };
  class DataTransfer {
    list: Photo[] = [];
    items = { add: (f: Photo) => { this.list.push(f); } };
    get files() { return [...this.list]; }
  }
  const createImageBitmap = async () => {
    if (!decodes) throw new Error('cannot decode');
    return { width: 4, height: 3 };
  };
  runInNewContext(src, { document, DataTransfer, File, Blob, Promise, createImageBitmap });
  const pick = (photos: Photo[]) => {
    upload.files = photos;
    return upload.listeners.change({ target: upload });
  };
  const drop = (photos: Photo[]) => parts['[data-co-drop]'].listeners.drop({ preventDefault() {}, dataTransfer: { files: photos } });
  const sent = () => upload.files.map((f) => `${f.name}:${f.type}`);
  return { pick, drop, sent, upload, parts };
}

const jpg = (name: string, size = 1000): Photo => ({ name, type: 'image/jpeg', size });

// Catches: a second pick or a drop replacing the earlier photos in the input, so only the last pick is sent.
test('two picks and a drop all end in the file input the form sends', async () => {
  const s = load(true);
  await s.pick([jpg('a.jpg'), jpg('b.jpg')]);
  await s.pick([jpg('c.jpg')]);
  await s.drop([{ name: 'd.png', type: 'image/png', size: 10 }]);
  assert.deepEqual(s.sent(), ['a.jpg:image/jpeg', 'b.jpg:image/jpeg', 'c.jpg:image/jpeg', 'd.png:image/png']);
  assert.equal(s.parts['[data-co-photo-names]'].value, 'a.jpg|b.jpg|c.jpg|d.png');
  assert.equal(s.parts['[data-co-photo-skipped]'].hidden, true);
  assert.equal(s.parts['[data-co-submit]'].disabled, false, 'submit enabled again after the pick');
});

// Catches: a GIF, an empty or over-10MB file, a 13th photo or one past the total sent and refused server-side.
test('wrong type, wrong size, past 12 or past the total: held back with the note shown', async () => {
  const s = load(true);
  await s.pick([
    { name: 'x.gif', type: 'image/gif', size: 10 }, jpg('empty.jpg', 0), jpg('big.jpg', MAX_PHOTO_BYTES + 1),
    ...Array.from({ length: 13 }, (_, i) => jpg(`p${i}.jpg`)),
  ]);
  assert.deepEqual(s.sent(), Array.from({ length: 12 }, (_, i) => `p${i}.jpg:image/jpeg`));
  assert.equal(s.parts['[data-co-photo-skipped]'].hidden, false);

  const t = load(true);
  const nine = 9 * 1024 * 1024;
  const fits = Math.floor(MAX_TOTAL_BYTES / nine);
  await t.pick(Array.from({ length: fits + 1 }, (_, i) => jpg(`n${i}.jpg`, nine)));
  assert.equal(t.sent().length, fits, `only ${fits} photos of 9MB fit in ${MAX_TOTAL_BYTES} bytes`);
  assert.equal(t.parts['[data-co-photo-skipped]'].hidden, false);
});

// Catches: an iPhone HEIC sent as HEIC (a broken thumbnail outside Safari) when this browser could convert it.
test('a HEIC is sent as JPEG where the browser decodes it, and as HEIC where it cannot', async () => {
  const heic = (): Photo => ({ name: 'IMG_0001.HEIC', type: 'image/heic', size: 2000 });
  const safari = load(true);
  await safari.pick([heic()]);
  assert.deepEqual(safari.sent(), ['IMG_0001.jpg:image/jpeg']);
  const chrome = load(false);
  await chrome.pick([heic()]);
  assert.deepEqual(chrome.sent(), ['IMG_0001.HEIC:image/heic']);
});
