/**
 * Custom order inspiration photos in the R2 bucket bound as ORDER_PHOTOS. Photo i
 * of an order is stored at `${ref}/${i}`, where i is its place in the brief's
 * photoNames, so the orders page can find each one from the saved brief alone.
 */

export const MAX_PHOTOS = 12;
export const MAX_PHOTO_BYTES = 10 * 1024 * 1024;
/**
 * All photos of one order together. Cloudflare refuses a request body over 100MB
 * (Free and Pro plans) and the form body is held in a 128MB Worker, so 12 photos
 * of 10MB each would lose the whole order; the page holds back a photo past this.
 */
export const MAX_TOTAL_BYTES = 50 * 1024 * 1024;

/** The form's upload hint, from the limits above. */
export const PHOTO_HINT = `PNG, JPG or HEIC, up to ${MAX_PHOTO_BYTES / 1024 / 1024}MB each and ${MAX_TOTAL_BYTES / 1024 / 1024}MB in all, up to ${MAX_PHOTOS} photos.`;

const TYPES: Record<string, string> = { 'image/png': 'image/png', 'image/jpeg': 'image/jpeg', 'image/heic': 'image/heic', 'image/heif': 'image/heic' };
const EXTENSIONS: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', heic: 'image/heic' };

/** The file input's accept list, which public/js/custom-order.js also checks each pick against. */
export const PHOTO_ACCEPT = [...Object.keys(TYPES), ...Object.keys(EXTENSIONS).map((e) => `.${e}`)].join(',');

export function photoKey(ref: string, n: number): string {
  return `${ref}/${n}`;
}

/** The stored type of a PNG, JPG or HEIC upload, by its MIME type or, when the browser sent none, its extension; null for any other file. */
export function photoType(file: File): string | null {
  if (file.type) return TYPES[file.type] ?? null;
  return EXTENSIONS[file.name.split('.').pop()?.toLowerCase() ?? ''] ?? null;
}

/**
 * Stores the uploaded files (the form's `photos` entries) and returns the names
 * of the first MAX_PHOTOS. A file of another type, over MAX_PHOTO_BYTES, past
 * MAX_TOTAL_BYTES with the ones before it, or that R2 refuses keeps its name, so
 * the orders page lists it as not saved.
 */
export async function savePhotos(bucket: R2Bucket, ref: string, entries: unknown[]): Promise<string[]> {
  const files = entries.filter((f): f is File => f instanceof File && f.name !== '').slice(0, MAX_PHOTOS);
  let total = 0;
  const kept = files.map((file) => {
    const type = photoType(file);
    if (!type || file.size === 0 || file.size > MAX_PHOTO_BYTES || total + file.size > MAX_TOTAL_BYTES) return null;
    total += file.size;
    return type;
  });
  await Promise.all(files.map(async (file, n) => {
    const type = kept[n];
    if (!type) return;
    try {
      await bucket.put(photoKey(ref, n), file, { httpMetadata: { contentType: type } });
    } catch (err) {
      console.warn('custom-order.photo.failed', err instanceof Error ? err.message : String(err));
    }
  }));
  return files.map((f) => f.name.slice(0, 200));
}

/**
 * How the orders page shows photo n of an order, from savedPhotos(): 'missing'
 * when R2 does not have it, 'file' (a named link) for a HEIC, which only Safari
 * can draw in an <img>, else 'image' (a thumbnail).
 */
export function photoView(saved: Map<string, string>, ref: string, n: number): 'missing' | 'file' | 'image' {
  const type = saved.get(photoKey(ref, n));
  if (type === undefined) return 'missing';
  return type === 'image/heic' ? 'file' : 'image';
}

/**
 * Every key in the bucket with its stored type, one list call per 1000 rather
 * than a call per photo, which would run past the Worker's subrequest limit on a
 * long order list. Empty when the bucket is not bound.
 */
export async function savedPhotos(bucket: R2Bucket | undefined): Promise<Map<string, string>> {
  const keys = new Map<string, string>();
  if (!bucket) return keys;
  let cursor: string | undefined;
  do {
    // `include` is in the runtime (compatibility date 2022-08-04 on, list leaves httpMetadata out
    // without it) but not in the oldest @cloudflare/workers-types entry this tsconfig loads.
    const page = await bucket.list({ cursor, include: ['httpMetadata'] } as R2ListOptions);
    for (const o of page.objects) keys.set(o.key, o.httpMetadata?.contentType ?? '');
    cursor = page.truncated ? page.cursor : undefined;
  } while (cursor);
  return keys;
}
