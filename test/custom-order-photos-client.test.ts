// public/js/custom-order.js photo picker: what ends up in the named file input the
// form sends. Runs the real script against a stub document, as
// test/turnstile-guard.test.ts does. Photos, the canvas's JPEG and File are
// { name, type, size } stubs: the script reads only those, so no megabytes are allocated.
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

/**
 * Loads the script once; `decodes` is whether this browser can draw the photos (Safari can draw
 * a HEIC, Chrome cannot). A drawn photo is `width` x `height` and its JPEG `jpegSize` bytes.
 */
function load(decodes: boolean, { width = 4, height = 3, jpegSize = 4 } = {}) {
  const upload = el({ accept: PHOTO_ACCEPT, files: [] as Photo[] });
  upload.dataset = { coMax: String(MAX_PHOTOS), coMaxBytes: String(MAX_PHOTO_BYTES), coMaxTotal: String(MAX_TOTAL_BYTES) };
  const parts = {
    '[data-co-next]': el(), '[data-co-submit]': el(), '[data-co-prev]': el(), '[data-co-back-shop]': el(),
    '[data-co-files]': upload, '[data-co-drop]': el(), '[data-co-photo-tags]': el(),
    '[data-co-photo-skipped]': el({ hidden: true }),
  } as Record<string, ReturnType<typeof el>>;
  const canvas = {
    width: 0, height: 0,
    getContext: () => ({ fillRect() {}, drawImage() {} }),
    toBlob: (cb: (b: Omit<Photo, 'name'>) => void, type: string) => cb({ type, size: jpegSize }),
  };
  const document = {
    querySelector: (sel: string) => parts[sel] ?? null,
    querySelectorAll: (sel: string) => (sel === '[data-co-pane]' ? [el({ dataset: { coPane: '1' } })] : []),
    createElement: () => canvas,
  };
  class File {
    name: string; type: string; size: number;
    constructor(blobs: Omit<Photo, 'name'>[], name: string, opts: { type: string }) { this.name = name; this.type = opts.type; this.size = blobs[0].size; }
  }
  class DataTransfer {
    list: Photo[] = [];
    items = { add: (f: Photo) => { this.list.push(f); } };
    get files() { return [...this.list]; }
  }
  const bitmapOptions: unknown[] = [];
  const createImageBitmap = async (_f: Photo, opts: unknown) => {
    if (!decodes) throw new Error('cannot decode');
    bitmapOptions.push(opts);
    return { width, height };
  };
  runInNewContext(src, { document, DataTransfer, File, Promise, createImageBitmap });
  const pick = (photos: Photo[]) => {
    upload.files = photos;
    return upload.listeners.change({ target: upload });
  };
  const drop = (photos: Photo[]) => parts['[data-co-drop]'].listeners.drop({ preventDefault() {}, dataTransfer: { files: photos } });
  const sent = () => upload.files.map((f) => `${f.name}:${f.type}`);
  return { pick, drop, sent, upload, parts, canvas, bitmapOptions };
}

const jpg = (name: string, size = 1000): Photo => ({ name, type: 'image/jpeg', size });

// Catches: a second pick or a drop replacing the earlier photos in the input, so only the last pick is sent.
test('two picks and a drop all end in the file input the form sends', async () => {
  const s = load(false);
  await s.pick([jpg('a.jpg'), jpg('b.jpg')]);
  await s.pick([jpg('c.jpg')]);
  await s.drop([{ name: 'd.png', type: 'image/png', size: 10 }]);
  assert.deepEqual(s.sent(), ['a.jpg:image/jpeg', 'b.jpg:image/jpeg', 'c.jpg:image/jpeg', 'd.png:image/png']);
  assert.equal(s.parts['[data-co-photo-skipped]'].hidden, true);
  assert.equal(s.parts['[data-co-submit]'].disabled, false, 'submit enabled again after the pick');
});

// Catches: a GIF, an empty or over-10MB file, a 13th photo or one past the total sent and refused server-side.
// Run where the photos cannot be drawn, so their sizes stay as given.
test('wrong type, wrong size, past 12 or past the total: held back with the note shown', async () => {
  const s = load(false);
  await s.pick([
    { name: 'x.gif', type: 'image/gif', size: 10 }, jpg('empty.jpg', 0), jpg('big.jpg', MAX_PHOTO_BYTES + 1),
    ...Array.from({ length: 13 }, (_, i) => jpg(`p${i}.jpg`)),
  ]);
  assert.deepEqual(s.sent(), Array.from({ length: 12 }, (_, i) => `p${i}.jpg:image/jpeg`));
  assert.equal(s.parts['[data-co-photo-skipped]'].hidden, false);

  const t = load(false);
  const nine = 9 * 1024 * 1024;
  const fits = Math.floor(MAX_TOTAL_BYTES / nine);
  await t.pick(Array.from({ length: fits + 1 }, (_, i) => jpg(`n${i}.jpg`, nine)));
  assert.equal(t.sent().length, fits, `only ${fits} photos of 9MB fit in ${MAX_TOTAL_BYTES} bytes`);
  assert.equal(t.parts['[data-co-photo-skipped]'].hidden, false);
});

// Catches #52: the page holding back a HEIC the browser labels application/octet-stream,
// or keeping a generic or wrong-typed file the server then refuses.
test('IMG.HEIC as application/octet-stream stays in the input; notes.txt as octet-stream and a.jpg as text/plain are held back', async () => {
  const s = load(false);
  await s.pick([
    { name: 'IMG.HEIC', type: 'application/octet-stream', size: 10 },
    { name: 'notes.txt', type: 'application/octet-stream', size: 10 },
    { name: 'a.jpg', type: 'text/plain', size: 10 },
  ]);
  assert.deepEqual(s.sent(), ['IMG.HEIC:application/octet-stream']);
  assert.equal(s.parts['[data-co-photo-skipped]'].hidden, false);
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

// Catches #49: a big photo sent full size (or held back as over 10MB) when the browser could make it
// smaller, drawn past 2000px, out of proportion, or sideways (EXIF orientation ignored).
test('a photo is made a JPEG of at most 2000px a side, right way up, and the limits count the result', async () => {
  const s = load(true, { width: 4000, height: 3000, jpegSize: 1024 * 1024 });
  await s.pick([{ name: 'huge.png', type: 'image/png', size: MAX_PHOTO_BYTES + 1 }]);
  assert.deepEqual(s.sent(), ['huge.jpg:image/jpeg']);
  assert.deepEqual([s.canvas.width, s.canvas.height], [2000, 1500]);
  // Made in the script's own context, so its prototype differs: compare the field.
  assert.deepEqual(s.bitmapOptions.map((o) => (o as { imageOrientation?: string }).imageOrientation), ['from-image']);
  assert.equal(s.parts['[data-co-photo-skipped]'].hidden, true);
});

// Catches #49: a small photo replaced by a JPEG bigger than the file it came from.
test('a photo whose JPEG would be bigger is sent as it is', async () => {
  const s = load(true, { jpegSize: 5000 });
  await s.pick([{ name: 'tiny.png', type: 'image/png', size: 1000 }]);
  assert.deepEqual(s.sent(), ['tiny.png:image/png']);
});
