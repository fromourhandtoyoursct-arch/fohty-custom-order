// src/lib/order-photos.ts: the total size limit on one order's photos and how the
// orders page shows a stored HEIC. Direct calls with the in-memory R2 of test/helpers.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_TOTAL_BYTES, photoView, pickPhotos, savePhotos, savedPhotos } from '../src/lib/order-photos.ts';
import { memoryBucket } from './helpers/memory-r2.ts';

// Reports a size without allocating it; pickPhotos reads only the size before the put.
class Sized extends File {
  #bytes: number;
  constructor(name: string, type: string, bytes: number) { super(['x'], name, { type }); this.#bytes = bytes; }
  get size() { return this.#bytes; }
}

// Catches: photos past MAX_TOTAL_BYTES stored or attached, so one order's studio email is too big to send.
test('savePhotos stores none past the total limit, and still a smaller one after it', async () => {
  const { store, bucket } = memoryBucket();
  const nine = 9 * 1024 * 1024;
  const fits = Math.floor(MAX_TOTAL_BYTES / nine);
  const files = [
    ...Array.from({ length: fits + 1 }, (_, i) => new Sized(`n${i}.jpg`, 'image/jpeg', nine)),
    new Sized('small.jpg', 'image/jpeg', MAX_TOTAL_BYTES - fits * nine),
  ];
  const photos = pickPhotos(files);
  await savePhotos(bucket, 'FOTHY-CO-AB12CD', photos);
  assert.equal(photos.length, fits + 2, 'every name kept');
  // The same pick decides what is attached to the studio email (#49).
  assert.equal(photos[fits].type, null, 'the photo past the total is not attached');
  const stored = [...Array.from({ length: fits }, (_, i) => i), fits + 1].map((n) => `FOTHY-CO-AB12CD/${n}`);
  assert.deepEqual([...store.keys()], stored);
});

// Catches: a HEIC sent to the orders page as an <img>, which is broken outside Safari.
test('photoView: a stored HEIC is a file link, PNG and JPEG thumbnails, an absent one missing', async () => {
  const { bucket } = memoryBucket();
  await savePhotos(bucket, 'FOTHY-CO-AB12CD', pickPhotos([
    new Sized('a.png', 'image/png', 1), new Sized('b.HEIC', 'image/heic', 1), new Sized('c.jpg', 'image/jpeg', 1),
  ]));
  const saved = await savedPhotos(bucket);
  assert.deepEqual([0, 1, 2, 3].map((n) => photoView(saved, 'FOTHY-CO-AB12CD', n)), ['image', 'file', 'image', 'missing']);
});
