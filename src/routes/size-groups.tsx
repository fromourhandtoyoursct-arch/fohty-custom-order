import { Hono } from 'hono';
import { html } from 'hono/html';
import { Layout } from '../views/layout';
import { ProductCard } from '../views/components/product-card';
import { getCatalog, itemSizeGroup, type SizeGroup } from '../lib/catalog';
import { readySetIds } from '../lib/ready-sets';
import type { Env, HonoVars } from '../types';

const sizeGroups = new Hono<{ Bindings: Env; Variables: HonoVars }>();

/** The two size group pages (issue #44): the homepage's Petite Nails and Kids Nails links open them. */
export const SIZE_GROUP_PAGES: { path: string; group: SizeGroup; heading: string; sub: string; title: string; description: string }[] = [
  {
    path: '/petite-nails', group: 'Petite', heading: 'Petite Nails', sub: 'Sized for teens',
    title: 'Petite Press-On Nails for Teens',
    description: 'Handcrafted, reusable press-on nails in petite sizes for teens. Made by hand by a Licensed Nail Technician.',
  },
  {
    path: '/kids-nails', group: 'Kids', heading: 'Kids Nails', sub: 'Sized for pre-teens',
    title: 'Kids Press-On Nails for Pre-Teens',
    description: 'Handcrafted, reusable press-on nails in kids sizes for pre-teens. Made by hand by a Licensed Nail Technician.',
  },
];

for (const p of SIZE_GROUP_PAGES) {
  sizeGroups.get(p.path, async (c) => {
    const snap = await getCatalog(c.env, { waitUntil: c.executionCtx.waitUntil.bind(c.executionCtx) });
    // The group's sets in /catalog's order, then /catalog's end card, alone when the group has none.
    const items = snap.items.filter((it) => itemSizeGroup(it) === p.group);
    const ready = await readySetIds(c.env.DB);
    return c.html(
      Layout({
        c,
        title: p.title,
        description: p.description,
        children: html`
          <section style="padding-bottom: 64px;">
            <div class="wrap">
              <div class="pagehead">
                <h1 class="shop-head">${p.heading}</h1>
                <p class="sub">${p.sub}</p>
              </div>
              <div class="cgrid">
                ${items.map((it) => ProductCard({ item: it, snap, ready: ready.has(it.id) }))}
                <div class="shop-soon-card">
                  <span>More being made by hand soon.</span>
                </div>
              </div>
            </div>
          </section>`,
      })
    );
  });
}

export default sizeGroups;
