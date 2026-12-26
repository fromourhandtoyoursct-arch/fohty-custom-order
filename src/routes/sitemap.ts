import { Hono } from 'hono';
import { getCatalog, isHiddenCategory } from '../lib/catalog';
import { consultationUrl } from '../lib/consultation';
import { SIZE_GROUP_PAGES } from './size-groups';
import type { Env, HonoVars } from '../types';

const sitemap = new Hono<{ Bindings: Env; Variables: HonoVars }>();

sitemap.get('/sitemap.xml', async (c) => {
  const snap = await getCatalog(c.env, { waitUntil: c.executionCtx.waitUntil.bind(c.executionCtx) });
  const origin = c.env.SITE_ORIGIN.replace(/\/$/, '');
  const urls: string[] = [
    `${origin}/`,
    `${origin}/catalog`,
    ...SIZE_GROUP_PAGES.map((p) => `${origin}${p.path}`),
    `${origin}/subscriptions`,
    `${origin}/about`,
    `${origin}/custom-order`,
    ...(consultationUrl(c.env) ? [`${origin}/consultation`] : []),
    ...snap.categories.filter((cat) => cat.onlineVisible && !isHiddenCategory(cat.name)).map((cat) => `${origin}/catalog/${cat.id}`),
    ...snap.items.map((it) => `${origin}/product/${it.id}`),
  ];
  const xml =
    `<?xml version="1.0" encoding="UTF-8"?>\n` +
    `<urlset xmlns="http://www.sitemaps.org/schemas/sitemap/0.9">\n` +
    urls.map((u) => `  <url><loc>${escapeXml(u)}</loc></url>`).join('\n') +
    `\n</urlset>\n`;
  return c.body(xml, 200, {
    'content-type': 'application/xml; charset=utf-8',
    'cache-control': 'public, max-age=600',
  });
});

function escapeXml(s: string): string {
  return s.replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;').replace(/'/g, '&apos;');
}

export default sitemap;
