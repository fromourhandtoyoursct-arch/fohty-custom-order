/**
 * Custom order inspiration photos in the R2 bucket bound as ORDER_PHOTOS. Photo i
 * of an order is stored at `${ref}/${i}`, where i is its place in the brief's
 * photoNames, so the orders page can find each one from the saved brief alone.
 */

export const MAX_PHOTOS = 12;
export const MAX_PHOTO_BYTES = 10 * 1024 * 1024;
/**
 * All photos of one order together, counted after public/js/custom-order.js makes
 * them smaller. They are attached to the studio email (#49): base64 makes 20MB about
 * 27MB, inside Resend's 40MB email limit, and the form body, the encoded email and
 * the files fit together in a 128MB Worker. The page holds back a photo past this.
 */
export const MAX_TOTAL_BYTES = 20 * 1024 * 1024;

/** The form's upload hint, from the limits above. */
export const PHOTO_HINT = `PNG, JPG or HEIC, up to ${MAX_PHOTO_BYTES / 1024 / 1024}MB each and ${MAX_TOTAL_BYTES / 1024 / 1024}MB in all, up to ${MAX_PHOTOS} photos.`;

const TYPES: Record<string, string> = { 'image/png': 'image/png', 'image/jpeg': 'image/jpeg', 'image/heic': 'image/heic', 'image/heif': 'image/heic' };
const EXTENSIONS: Record<string, string> = { png: 'image/png', jpg: 'image/jpeg', jpeg: 'image/jpeg', heic: 'image/heic' };

/** The file input's accept list, which public/js/custom-order.js also checks each pick against. */
export const PHOTO_ACCEPT = [...Object.keys(TYPES), ...Object.keys(EXTENSIONS).map((e) => `.${e}`)].join(',');

export function photoKey(ref: string, n: number): string {
  return `${ref}/${n}`;
}

/** The stored type of a PNG, JPG or HEIC upload, by its MIME type or, when the browser sent none or only the generic application/octet-stream, its extension; null for any other file. */
export function photoType(file: File): string | null {
  if (file.type && file.type !== 'application/octet-stream') return TYPES[file.type] ?? null;
  return EXTENSIONS[file.name.split('.').pop()?.toLowerCase() ?? ''] ?? null;
}

/** One uploaded photo: the customer's file name and its stored type, null when it is left out. */
export interface OrderPhoto { file: File; name: string; type: string | null }

/**
 * The first MAX_PHOTOS uploaded files (the form's `photos` entries), in order.
 * A file of another type, empty, over MAX_PHOTO_BYTES or past MAX_TOTAL_BYTES
 * with the ones before it keeps its name with type null: it is neither stored
 * nor attached to the studio email, and both list it by name.
 */
export function pickPhotos(entries: unknown[]): OrderPhoto[] {
  const files = entries.filter((f): f is File => f instanceof File && f.name !== '').slice(0, MAX_PHOTOS);
  let total = 0;
  return files.map((file) => {
    const name = file.name.slice(0, 200);
    const type = photoType(file);
    if (!type || file.size === 0 || file.size > MAX_PHOTO_BYTES || total + file.size > MAX_TOTAL_BYTES) return { file, name, type: null };
    total += file.size;
    return { file, name, type };
  });
}

/** Stores each pickPhotos photo with a type at photoKey(ref, n); one R2 refuses is logged and lists as not saved. */
export async function savePhotos(bucket: R2Bucket, ref: string, photos: OrderPhoto[]): Promise<void> {
  await Promise.all(photos.map(async ({ file, type }, n) => {
    if (!type) return;
    try {
      await bucket.put(photoKey(ref, n), file, { httpMetadata: { contentType: type } });
    } catch (err) {
      console.warn('custom-order.photo.failed', err instanceof Error ? err.message : String(err));
    }
  }));
}

const ATTACHMENT_EXTENSIONS: Record<string, string> = { 'image/png': 'png', 'image/jpeg': 'jpg', 'image/heic': 'heic' };

/** Photo n's file name in the studio email: the reference and its number, never the customer's name, e.g. FOTHY-CO-AB12CD-1.jpg. */
export function attachmentName(ref: string, n: number, type: string): string {
  return `${ref}-${n + 1}.${ATTACHMENT_EXTENSIONS[type]}`;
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
