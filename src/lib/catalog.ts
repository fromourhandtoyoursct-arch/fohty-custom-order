/**
 * Catalog cache layer.
 *
 * Reads from Square Catalog API in pages, normalizes into a compact
 * { items, categories, imageById } snapshot, and stores in KV.
 *
 * - Schema-validated on read (bad cache => treat as cold).
 * - Soft-stale: serve cached snapshot immediately, refresh in background via
 *   ctx.waitUntil when available (no stampede).
 * - On hard-stale (no cache), synchronous refresh; on Square failure during
 *   refresh, callers receive an empty snapshot rather than a throw.
 */
import type {
  CatalogCategory,
  CatalogImage,
  CatalogItem,
  CatalogSnapshot,
  CatalogVariation,
  Env,
} from '../types';
import { listCatalog, type SquareCatalogObject } from './square';

const CACHE_KEY = 'catalog:current';
const SCHEMA_VERSION = 2;
const CACHE_TTL_SECONDS = 60 * 60 * 6;
const SOFT_REFRESH_SECONDS = 60 * 5;
const REFRESH_LOCK_KEY = 'catalog:refreshing';
const REFRESH_LOCK_TTL_SECONDS = 60;
const PAGE_HARD_CAP = 100;

interface StoredSnapshot extends CatalogSnapshot {
  schemaVersion: number;
}

/** Schema-validated cache read; returns null on any mismatch. */
async function readCache(env: Env): Promise<CatalogSnapshot | null> {
  const raw = await env.CACHE.get(CACHE_KEY, { type: 'json' });
  if (!raw || typeof raw !== 'object') return null;
  const s = raw as Partial<StoredSnapshot>;
  if (s.schemaVersion !== SCHEMA_VERSION) return null;
  if (typeof s.version !== 'number' || typeof s.fetchedAt !== 'number') return null;
  if (!Array.isArray(s.items) || !Array.isArray(s.categories) || typeof s.imageById !== 'object' || s.imageById === null) {
    return null;
  }
  // Deep validation: every item must have minimal required shape; otherwise treat as corrupt.
  for (const it of s.items) {
    if (
      !it || typeof it !== 'object' ||
      typeof (it as CatalogItem).id !== 'string' ||
      typeof (it as CatalogItem).name !== 'string' ||
      !Array.isArray((it as CatalogItem).variations) ||
      !Array.isArray((it as CatalogItem).imageIds) ||
      !Array.isArray((it as CatalogItem).categoryIds)
    ) {
      return null;
    }
    for (const v of (it as CatalogItem).variations) {
      if (!v || typeof v !== 'object' || typeof v.id !== 'string' || typeof v.priceCents !== 'number' || typeof v.currency !== 'string') {
        return null;
      }
    }
  }
  for (const cat of s.categories) {
    if (!cat || typeof cat !== 'object' || typeof (cat as CatalogCategory).id !== 'string' || typeof (cat as CatalogCategory).name !== 'string') {
      return null;
    }
  }
  for (const img of Object.values(s.imageById)) {
    if (!img || typeof img !== 'object' || typeof (img as CatalogImage).id !== 'string' || typeof (img as CatalogImage).url !== 'string') {
      return null;
    }
  }
  return s as CatalogSnapshot;
}

export interface GetCatalogOpts {
  forceRefresh?: boolean;
  /** Cloudflare ExecutionContext for background refresh. */
  waitUntil?: (p: Promise<unknown>) => void;
}

/** The Square item IDs on the HIDDEN_ITEM_IDS var (comma-separated); empty when unset. */
export function hiddenItemIds(env: Pick<Env, 'HIDDEN_ITEM_IDS'>): Set<string> {
  return new Set((env.HIDDEN_ITEM_IDS ?? '').split(',').map((s) => s.trim()).filter(Boolean));
}

/**
 * The catalog the site shows: every page reads it here, so items on HIDDEN_ITEM_IDS
 * are left out at read time, cached snapshots included.
 */
export async function getCatalog(env: Env, opts: GetCatalogOpts = {}): Promise<CatalogSnapshot> {
  const snap = await readCatalog(env, opts);
  const hidden = hiddenItemIds(env);
  if (hidden.size === 0) return snap;
  return { ...snap, items: snap.items.filter((i) => !hidden.has(i.id)) };
}

async function readCatalog(env: Env, opts: GetCatalogOpts): Promise<CatalogSnapshot> {
  if (!opts.forceRefresh) {
    const cached = await readCache(env);
    if (cached) {
      const ageSec = (Date.now() - cached.fetchedAt) / 1000;
      if (ageSec < SOFT_REFRESH_SECONDS) return cached;
      // Soft-stale: serve cached, kick refresh in background (single-flight via KV lock).
      const refreshPromise = maybeBackgroundRefresh(env);
      if (opts.waitUntil) {
        opts.waitUntil(refreshPromise);
      } else {
        // No waitUntil; just don't await — we don't want to block this request.
        refreshPromise.catch(() => undefined);
      }
      return cached;
    }
  }
  // Cold cache (or forced).  Synchronous refresh, return empty snapshot on failure.
  try {
    return await refreshCatalog(env);
  } catch (err) {
    console.error('catalog.cold-refresh.failed', err instanceof Error ? err.message : String(err));
    return emptySnapshot();
  }
}

function emptySnapshot(): CatalogSnapshot {
  return {
    version: 0,
    fetchedAt: 0,
    items: [],
    categories: [],
    imageById: {},
  };
}

async function maybeBackgroundRefresh(env: Env): Promise<void> {
  // Atomic single-flight lock via D1 (KV has no CAS semantics).
  // We use a `cache_locks` table created on demand; INSERT OR IGNORE returns rowcount=0
  // when another worker already holds the lock.
  const now = Math.floor(Date.now() / 1000);
  const expires = now + REFRESH_LOCK_TTL_SECONDS;
  await env.DB.prepare(
    `CREATE TABLE IF NOT EXISTS cache_locks (
       key TEXT PRIMARY KEY,
       expires_at INTEGER NOT NULL
     )`
  ).run().catch(() => undefined);
  // Try to claim or refresh-claim a stale lock.
  const claim = await env.DB.prepare(
    `INSERT INTO cache_locks (key, expires_at) VALUES (?, ?)
       ON CONFLICT(key) DO UPDATE SET expires_at = excluded.expires_at
       WHERE cache_locks.expires_at < ?
     RETURNING key`
  ).bind(REFRESH_LOCK_KEY, expires, now).first();
  if (!claim) return; // someone else holds an unexpired lock
  try {
    await refreshCatalog(env);
  } catch (err) {
    console.warn('catalog.bg-refresh.failed', err instanceof Error ? err.message : String(err));
  } finally {
    await env.DB.prepare(`DELETE FROM cache_locks WHERE key = ?`).bind(REFRESH_LOCK_KEY).run().catch(() => undefined);
  }
}

export async function refreshCatalog(env: Env): Promise<CatalogSnapshot> {
  const [itemPages, varPages, catPages, imgPages] = await Promise.all([
    fetchAllType(env, 'ITEM'),
    fetchAllType(env, 'ITEM_VARIATION'),
    fetchAllType(env, 'CATEGORY'),
    fetchAllType(env, 'IMAGE'),
  ]);

  const targetLocation = env.SQUARE_LOCATION_ID;

  // Variations: filter out non-sellable / non-fixed-priced / $0 / not-at-location
  const variationsByItem = new Map<string, CatalogVariation[]>();
  for (const o of varPages) {
    if (o.is_deleted) continue;
    const d = o.item_variation_data ?? {};
    const itemId = d.item_id ?? '';
    if (!itemId) continue;
    if (d.sellable === false) continue;
    if (d.pricing_type && d.pricing_type !== 'FIXED_PRICING') continue;
    if (!itemPresentAtLocation(o, targetLocation)) continue;
    const amount = d.price_money?.amount;
    if (!amount || amount <= 0) continue;
    const arr = variationsByItem.get(itemId) ?? [];
    arr.push({
      id: o.id,
      itemId,
      name: d.name ?? '',
      priceCents: amount,
      currency: d.price_money?.currency ?? 'USD',
      sku: d.sku,
      upc: d.upc,
      ordinal: d.ordinal ?? 0,
    });
    variationsByItem.set(itemId, arr);
  }

  const categories: CatalogCategory[] = catPages
    .filter((o) => !o.is_deleted)
    .map((o) => ({
      id: o.id,
      name: o.category_data?.name ?? '',
      isTopLevel: o.category_data?.is_top_level ?? false,
      onlineVisible: o.category_data?.online_visibility ?? false,
    }));

  const imageById: Record<string, CatalogImage> = {};
  for (const o of imgPages) {
    if (o.is_deleted || !o.image_data?.url) continue;
    imageById[o.id] = {
      id: o.id,
      url: o.image_data.url,
      caption: o.image_data.caption,
    };
  }

  const items: CatalogItem[] = itemPages
    .filter((o) => !o.is_deleted)
    .filter((o) => itemPresentAtLocation(o, targetLocation))
    .map((o) => {
      const d = o.item_data ?? {};
      const itemVars = (variationsByItem.get(o.id) ?? []).sort((a, b) => a.ordinal - b.ordinal);
      return {
        id: o.id,
        name: d.name ?? '',
        description: d.description,
        descriptionPlaintext: d.description_plaintext,
        imageIds: d.image_ids ?? [],
        variations: itemVars,
        categoryIds: (d.categories ?? []).map((c) => c.id),
        isArchived: d.is_archived ?? false,
        presentAtLocationIds: o.present_at_location_ids,
        updatedAt: o.updated_at,
        ecomVisible: (d.ecom_visibility ?? 'VISIBLE').toUpperCase() === 'VISIBLE',
      };
    })
    .filter((i) => !i.isArchived && i.ecomVisible && i.variations.length > 0)
    .sort((a, b) => a.name.localeCompare(b.name));

  const snap: CatalogSnapshot = {
    version: Date.now(),
    fetchedAt: Date.now(),
    items,
    categories,
    imageById,
  };

  const stored: StoredSnapshot = { ...snap, schemaVersion: SCHEMA_VERSION };
  await env.CACHE.put(CACHE_KEY, JSON.stringify(stored), { expirationTtl: CACHE_TTL_SECONDS });
  return snap;
}

function itemPresentAtLocation(o: SquareCatalogObject, locationId: string): boolean {
  if (o.present_at_all_locations) {
    // Could still be absent at our specific location via absent_at_location_ids.
    return !(o.absent_at_location_ids ?? []).includes(locationId);
  }
  return (o.present_at_location_ids ?? []).includes(locationId);
}

async function fetchAllType(env: Env, type: string): Promise<SquareCatalogObject[]> {
  const out: SquareCatalogObject[] = [];
  let cursor: string | undefined = undefined;
  let pageCount = 0;
  do {
    const resp = await listCatalog(env, type, cursor);
    for (const obj of resp.objects ?? []) out.push(obj);
    cursor = resp.cursor;
    pageCount += 1;
    if (pageCount >= PAGE_HARD_CAP && cursor) {
      // Partial result.  Loud failure beats silent truncation.
      throw new Error(`catalog.fetchAllType type=${type} exceeded ${PAGE_HARD_CAP} pages without exhausting cursor`);
    }
  } while (cursor);
  return out;
}

export function getItemById(snap: CatalogSnapshot, id: string): CatalogItem | undefined {
  return snap.items.find((i) => i.id === id);
}

export function getCategoryById(snap: CatalogSnapshot, id: string): CatalogCategory | undefined {
  return snap.categories.find((c) => c.id === id);
}

export function itemsInCategory(snap: CatalogSnapshot, categoryId: string): CatalogItem[] {
  return snap.items.filter((i) => i.categoryIds.includes(categoryId));
}

export function primaryImageUrl(snap: CatalogSnapshot, item: CatalogItem): string | null {
  for (const id of item.imageIds) {
    const img = snap.imageById[id];
    if (img?.url) return img.url;
  }
  return null;
}

/**
 * Every shape a set can have, in the order a set's shape is looked for. The Shape
 * filter row shows these minus HIDDEN_FILTER_SHAPES.
 */
export const SHOP_SHAPES = ['Almond', 'Coffin', 'Oval', 'Round', 'Square', 'Squoval', 'Stiletto', 'Holiday'];
/**
 * Shapes left out of the shop's Shape filter row (issue #31): the owner hid them for
 * now, as no set has them. A set still gets these shapes, and ?shape= still filters by
 * them. Removing a name here brings its button back.
 */
export const HIDDEN_FILTER_SHAPES = ['Round', 'Squoval', 'Stiletto'];
/** The shop's Length filter options. */
export const SHOP_LENGTHS = ['Short', 'Medium', 'Long'];
/** The shape a product page shows when Square has no shape for the item. */
const DEFAULT_SHAPE = 'Almond';
/** Market Street Creatives inventory categories: never named on the site. */
const HIDDEN_CATEGORY = /\bmsc\b|market\s*street/i;

/** True for a Market Street Creatives inventory category, which the site never names or links. */
export function isHiddenCategory(name: string): boolean {
  return HIDDEN_CATEGORY.test(name);
}

/** The names of the item's Square categories, in Square's order (unknown ids skipped). */
function categoryNames(snap: CatalogSnapshot, item: CatalogItem): string[] {
  return item.categoryIds
    .map((id) => getCategoryById(snap, id)?.name)
    .filter((n): n is string => !!n);
}

/**
 * Other words set names use for an option: "Converse Square (Petite)" is Short, and
 * "French Long Sq" (the word "Sq" only at the end of a name or category) is Square.
 */
const OPTION_ALIASES: Record<string, string> = { Short: '|\\bpetites?\\b', Square: '|\\bsq$' };

/** The options named as a whole word (or its plural) in `texts`, in `options` order: "around" is not Round. */
function optionsIn(options: string[], texts: string[]): string[] {
  return options.filter((o) => {
    const re = new RegExp(`\\b${o}s?\\b${OPTION_ALIASES[o] ?? ''}`, 'i');
    return texts.some((t) => re.test(t.trim()));
  });
}

/**
 * The options an item's Square data gives: those its categories name, else those
 * its name names (never its description), else none.
 */
function itemOptions(snap: CatalogSnapshot, item: CatalogItem, options: string[]): string[] {
  const fromCategories = optionsIn(options, categoryNames(snap, item));
  return fromCategories.length > 0 ? fromCategories : optionsIn(options, [item.name]);
}

/**
 * Every shape the Shape filter lists the item under ("Almond Holiday" is under both);
 * the first is the one the product page shows. Almond when Square names none.
 */
export function itemShapes(snap: CatalogSnapshot, item: CatalogItem): string[] {
  const shapes = itemOptions(snap, item, SHOP_SHAPES);
  return shapes.length > 0 ? shapes : [DEFAULT_SHAPE];
}

/** Every length the Length filter lists the item under; none lists it only under All. */
export function itemLengths(snap: CatalogSnapshot, item: CatalogItem): string[] {
  return itemOptions(snap, item, SHOP_LENGTHS);
}

export type SizeGroup = 'Petite' | 'Kids';

/** Sets in a size group whose Square name lacks the group's word (names in Square do not change). */
const SIZE_GROUP_IDS: Record<string, SizeGroup> = {
  GFWPN5OPNCJ4GFRLTG65WVWY: 'Petite', // Blue Denim w Cherries
  HLHKSHC3JDFSVNEITNNEXCFS: 'Petite', // St. Patty's Luck
  O22V2BTTN55J6SHTPXURFMAA: 'Kids', // Ice Cream Sprinkles
  EQOXDDHZGD5BD62IYAEXCRZ3: 'Kids', // Mocha Ghosts & Webs Square
};

/**
 * The item's size group (issue #44): Petite when its name has the whole word Petite or
 * Petites, Kids when it has Kids or Kid, in any letter case, or when its id is on
 * SIZE_GROUP_IDS; null for every other set. "Competite" and "Kidsy" are in neither.
 */
export function itemSizeGroup(item: Pick<CatalogItem, 'id' | 'name'>): SizeGroup | null {
  if (/\bpetites?\b/i.test(item.name)) return 'Petite';
  if (/\bkids?\b/i.test(item.name)) return 'Kids';
  return SIZE_GROUP_IDS[item.id] ?? null;
}

/**
 * The category name the product page labels the item with: its first category that
 * is not Market Street Creatives inventory. Null (no label) when it has only those;
 * "Press-On Set" when it has none.
 */
export function itemCategoryLabel(snap: CatalogSnapshot, item: CatalogItem): string | null {
  const names = categoryNames(snap, item);
  if (names.length === 0) return 'Press-On Set';
  return names.find((n) => !isHiddenCategory(n)) ?? null;
}

export function startingPriceCents(item: CatalogItem): number {
  if (item.variations.length === 0) return 0;
  return Math.min(...item.variations.map((v) => v.priceCents));
}
