import { Hono } from 'hono';
import { html } from 'hono/html';
import { Layout } from '../views/layout';
import { ProductCard } from '../views/components/product-card';
import { consultationLine } from '../lib/consultation';
import { formatMoneyCents } from '../lib/money';
import { readySetIds } from '../lib/ready-sets';
import { HIDDEN_FILTER_SHAPES, SHOP_LENGTHS, SHOP_SHAPES, getCatalog, getCategoryById, isHiddenCategory, itemLengths, itemShapes, itemSizeGroup, itemsInCategory, type SizeGroup } from '../lib/catalog';
import type { Env, HonoVars } from '../types';

const catalog = new Hono<{ Bindings: Env; Variables: HonoVars }>();

const LENGTHS = ['All', ...SHOP_LENGTHS];
/** The Shape row's buttons: every shop shape but those hidden from the filter row. */
const FILTER_SHAPES = SHOP_SHAPES.filter((s) => !HIDDEN_FILTER_SHAPES.includes(s));
/** The Size row's buttons (issue #44): each size group (the `size` value) and the text it shows. */
const SIZE_PILLS: Record<SizeGroup, string> = { Petite: 'Petite (teens)', Kids: 'Kids (pre-teens)' };
const SIZES = Object.keys(SIZE_PILLS) as SizeGroup[];

/** True when no filter is set, or the item's values (from itemShapes/itemLengths) include the one asked for. */
function filterHas(values: string[], term: string): boolean {
  if (!term || term.toLowerCase() === 'all') return true;
  return values.some((v) => v.toLowerCase() === term.toLowerCase());
}

function matches(item: { name: string; description?: string | null; descriptionPlaintext?: string | null }, term: string): boolean {
  if (!term || term === 'all') return true;
  const t = term.toLowerCase();
  const hay = [item.name, item.description, item.descriptionPlaintext].filter(Boolean).join(' ').toLowerCase();
  return hay.includes(t);
}

/**
 * One filter row. `labels` gives a button's text when it is not its value; with
 * `activeClears` (a row with no All button) the active button's link removes the filter.
 */
function filterPills(rowLabel: string, options: string[], paramName: string, current: string, baseParams: URLSearchParams, labels: Record<string, string> = {}, activeClears = false) {
  return html`<div class="shop-filter-row">
    <span class="shop-filter-label">${rowLabel}:</span>
    <div class="shop-filter-pills">
      ${options.map((o) => {
        const params = new URLSearchParams(baseParams);
        const active = (current === '' && o === 'All') || current.toLowerCase() === o.toLowerCase();
        if (o === 'All' || (active && activeClears)) params.delete(paramName);
        else params.set(paramName, o);
        const href = `/catalog${params.toString() ? '?' + params.toString() : ''}`;
        return html`<a href="${href}" class="shop-pill ${active ? 'on' : ''}">${labels[o] ?? o}</a>`;
      })}
    </div>
  </div>`;
}

catalog.get('/', async (c) => {
  const snap = await getCatalog(c.env, { waitUntil: c.executionCtx.waitUntil.bind(c.executionCtx) });
  const ready = await readySetIds(c.env.DB);
  const q = String(c.req.query('q') ?? '').trim().slice(0, 100);
  const shape = String(c.req.query('shape') ?? '').trim().slice(0, 32);
  const length = String(c.req.query('length') ?? '').trim().slice(0, 32);
  // A size that names no size group is ignored: no filter and left out of the pill links.
  const sizeAsked = String(c.req.query('size') ?? '').trim().toLowerCase();
  const size = SIZES.find((s) => s.toLowerCase() === sizeAsked) ?? null;

  // Preserve cross-filter params when building pill URLs.
  const base = new URLSearchParams();
  if (q) base.set('q', q);
  if (shape) base.set('shape', shape);
  if (length) base.set('length', length);
  if (size) base.set('size', size);

  // Filter: q matches name/desc; shape & length use the item's Square categories, then its name.
  const filtered = snap.items.filter((it) => {
    if (q && !matches(it, q)) return false;
    if (!filterHas(itemShapes(snap, it), shape)) return false;
    if (!filterHas(itemLengths(snap, it), length)) return false;
    if (size && itemSizeGroup(it) !== size) return false;
    return true;
  });

  const baseForShape = new URLSearchParams(base); baseForShape.delete('shape');
  const baseForLength = new URLSearchParams(base); baseForLength.delete('length');
  const baseForSize = new URLSearchParams(base); baseForSize.delete('size');

  return c.html(
    Layout({
      c,
      title: q ? `Search: ${q}` : 'Shop Handcrafted Press-On Nail Sets',
      description: 'Browse reusable press-on nail sets in almond, coffin, oval and square. Every set is made by hand and comes with 24 nails, sizes XS to XL.',
      children: html`
        <section style="padding-bottom: 64px;">
          <div class="wrap">
            <div class="pagehead">
              <h1 class="shop-head">${q ? `Searching for "${q}"` : 'Choose the set that is uniquely you.'}</h1>
              ${q ? html`<p class="sub"><a href="/catalog">← Clear search</a></p>` : ''}
            </div>

            <div class="shop-filters">
              ${filterPills('Length', LENGTHS, 'length', length, baseForLength)}
              ${filterPills('Shape', FILTER_SHAPES, 'shape', shape, baseForShape)}
              ${filterPills('Size', SIZES, 'size', size ?? '', baseForSize, SIZE_PILLS, true)}
            </div>
            ${consultationLine(c.env, 'hint')}

            ${filtered.length === 0
              ? html`<div class="empty-state-card">
                  <p>No sets match your filters yet.</p>
                  <a class="btn btn-secondary btn-sm" href="/catalog">Clear filters</a>
                </div>`
              : html`<div class="cgrid">
                  ${filtered.map((it) => ProductCard({ item: it, snap, ready: ready.has(it.id) }))}
                  <div class="shop-soon-card">
                    <span>More being made by hand soon.</span>
                  </div>
                </div>`}
            <div class="shop-visit">
              <h2>Shop with us in person</h2>
              <p>Find our press-on nails at <a href="https://marketstreetcreatives.ricoconsign.com/" target="_blank" rel="noopener">Market Street Creatives</a>, 100 Lawton Street, Torrington, Connecticut.</p>
            </div>
          </div>
        </section>`,
    })
  );
});

/** GET /catalog/search.json?q= — JSON results for the live search overlay */
catalog.get('/search.json', async (c) => {
  const snap = await getCatalog(c.env, { waitUntil: c.executionCtx.waitUntil.bind(c.executionCtx) });
  const q = String(c.req.query('q') ?? '').trim().slice(0, 100).toLowerCase();
  if (!q) return c.json({ ok: true, results: [] });
  const results = snap.items
    .filter((it) => matches(it, q))
    .slice(0, 8)
    .map((it) => {
      const v = it.variations[0];
      return {
        id: it.id,
        name: it.name,
        price: v ? formatMoneyCents(v.priceCents) : '',
        image: it.imageIds[0] ? (snap.imageById[it.imageIds[0]]?.url ?? '') : '',
        url: `/product/${encodeURIComponent(it.id)}`,
      };
    });
  return c.json({ ok: true, results });
});

catalog.get('/:categoryId', async (c) => {
  const snap = await getCatalog(c.env, { waitUntil: c.executionCtx.waitUntil.bind(c.executionCtx) });
  const cat = getCategoryById(snap, c.req.param('categoryId') ?? '');
  // An MSC inventory category has no page: its name stays off the site.
  if (!cat || isHiddenCategory(cat.name)) {
    c.status(404);
    return c.html(
      Layout({
        c,
        title: 'Category not found',
        children: html`<section class="section"><div class="container"><h1>Category not found</h1><p><a href="/catalog">← Back to shop</a></p></div></section>`,
      })
    );
  }
  const items = itemsInCategory(snap, cat.id);
  const ready = await readySetIds(c.env.DB);

  return c.html(
    Layout({
      c,
      title: cat.name,
      children: html`
        <section style="padding-bottom: 64px;">
          <div class="wrap">
            <div class="pagehead">
              <h1 class="shop-head">${cat.name}</h1>
              <p class="sub">${items.length} ${items.length === 1 ? 'set' : 'sets'} in this collection.</p>
            </div>
            ${items.length === 0
              ? html`<p class="empty-state">No products in this category right now.</p>`
              : html`<div class="cgrid">
                  ${items.map((it) => ProductCard({ item: it, snap, ready: ready.has(it.id) }))}
                </div>`}
            <p style="margin-top: 48px;"><a href="/catalog">← All sets</a></p>
          </div>
        </section>`,
    })
  );
});

export default catalog;
