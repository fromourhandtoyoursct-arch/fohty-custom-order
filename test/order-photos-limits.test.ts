// src/lib/order-photos.ts: the total size limit on one order's photos and how the
// orders page shows a stored HEIC. Direct calls with an in-memory R2 fake.
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { MAX_TOTAL_BYTES, photoView, savePhotos, savedPhotos } from '../src/lib/order-photos.ts';

/** The R2 calls savePhotos and savedPhotos make, over a Map. */
function fakeBucket() {
  const store = new Map<string, string | undefined>();
  const bucket = {
    put: async (key: string, _value: Blob, opts?: { httpMetadata?: { contentType?: string } }) => {
      store.set(key, opts?.httpMetadata?.contentType);
      return { key };
    },
    list: async (o?: { include?: string[] }) => ({
      objects: [...store].map(([key, contentType]) => (o?.include?.includes('httpMetadata') ? { key, httpMetadata: { contentType } } : { key })),
      truncated: false,
    }),
  };
  return { store, bucket: bucket as unknown as R2Bucket };
}

// Reports a size without allocating it; savePhotos reads only the size before the put.
class Sized extends File {
  #bytes: number;
  constructor(name: string, type: string, bytes: number) { super(['x'], name, { type }); this.#bytes = bytes; }
  get size() { return this.#bytes; }
}

// Catches: photos past MAX_TOTAL_BYTES stored, so one order needs a body Cloudflare refuses (100MB).
test('savePhotos stores none past the total limit, and still a smaller one after it', async () => {
  const { store, bucket } = fakeBucket();
  const nine = 9 * 1024 * 1024;
  const fits = Math.floor(MAX_TOTAL_BYTES / nine);
  const files = [
    ...Array.from({ length: fits + 1 }, (_, i) => new Sized(`n${i}.jpg`, 'image/jpeg', nine)),
    new Sized('small.jpg', 'image/jpeg', MAX_TOTAL_BYTES - fits * nine),
  ];
  const names = await savePhotos(bucket, 'FOTHY-CO-AB12CD', files);
  assert.equal(names.length, fits + 2, 'every name kept');
  const stored = [...Array.from({ length: fits }, (_, i) => i), fits + 1].map((n) => `FOTHY-CO-AB12CD/${n}`);
  assert.deepEqual([...store.keys()], stored);
});

// Catches: a HEIC sent to the orders page as an <img>, which is broken outside Safari.
test('photoView: a stored HEIC is a file link, PNG and JPEG thumbnails, an absent one missing', async () => {
  const { bucket } = fakeBucket();
  await savePhotos(bucket, 'FOTHY-CO-AB12CD', [
    new Sized('a.png', 'image/png', 1), new Sized('b.HEIC', 'image/heic', 1), new Sized('c.jpg', 'image/jpeg', 1),
  ]);
  const saved = await savedPhotos(bucket);
  assert.deepEqual([0, 1, 2, 3].map((n) => photoView(saved, 'FOTHY-CO-AB12CD', n)), ['image', 'file', 'image', 'missing']);
});
