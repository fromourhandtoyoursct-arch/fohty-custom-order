import { html } from 'hono/html';
import { formatMoneyCents } from '../../lib/money';
import { primaryImageUrl, startingPriceCents } from '../../lib/catalog';
import { readyLabel } from '../../lib/ready-sets';
import type { CatalogItem, CatalogSnapshot } from '../../types';

/** One set in a grid; ready is the studio's Ready to ship switch for it (src/lib/ready-sets.ts readySetIds). */
export function ProductCard({ item, snap, ready }: { item: CatalogItem; snap: CatalogSnapshot; ready: boolean }) {
  const img = primaryImageUrl(snap, item);
  const startPrice = startingPriceCents(item);
  const url = `/product/${encodeURIComponent(item.id)}`;
  const priceLabel = item.variations.length > 1 ? `From ${formatMoneyCents(startPrice)}` : formatMoneyCents(startPrice);
  // Quick add only works for single-variation items; multi-variation must hit PDP for selection.
  const singleVar = item.variations.length === 1 ? item.variations[0] : null;

  return html`<article class="product-card" data-product-name="${item.name}">
  <a class="product-card-link" href="${url}">
    <div class="product-card-image">
      ${img
        ? html`<img src="${img}" alt="${item.name}" loading="lazy" decoding="async" width="600" height="600">`
        : html`<div class="product-card-image-fallback">No image</div>`}
      ${singleVar
        ? html`<div class="product-card-quick">
            <button type="button" class="btn btn-primary btn-sm btn-block"
              data-quick-add data-variation-id="${singleVar.id}" data-product-name="${item.name}">
              Quick add · ${formatMoneyCents(singleVar.priceCents)}
            </button>
          </div>`
        : ''}
    </div>
    <div class="product-card-body">
      <h3 class="product-card-name">${item.name}</h3>
      <div class="product-card-meta">
        <div class="product-card-price">${priceLabel}</div>
        <p class="product-card-ready">${readyLabel(ready)}</p>
      </div>
    </div>
  </a>
</article>`;
}
