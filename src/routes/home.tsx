import { Hono } from 'hono';
import { html } from 'hono/html';
import { Layout } from '../views/layout';
import { ProductCard } from '../views/components/product-card';
import { InstagramFeed } from '../views/components/instagram-feed';
import { getCatalog } from '../lib/catalog';
import { visiblePosts } from '../lib/instagram';
import type { Env, HonoVars } from '../types';

const home = new Hono<{ Bindings: Env; Variables: HonoVars }>();

/** The first page of the Instagram section, or null for no section: no token, no visible posts, or a database error. */
async function firstFeedPage(env: Env): Promise<Awaited<ReturnType<typeof visiblePosts>> | null> {
  if (!env.INSTAGRAM_TOKEN) return null;
  try {
    const page = await visiblePosts(env.DB, null);
    return page.posts.length > 0 ? page : null;
  } catch (err) {
    // The homepage never breaks over the Instagram copy; the error is logged and the section left out.
    console.error('home.instagram.failed', err instanceof Error ? err.message : String(err));
    return null;
  }
}

home.get('/', async (c) => {
  const [snap, feed] = await Promise.all([
    getCatalog(c.env, { waitUntil: c.executionCtx.waitUntil.bind(c.executionCtx) }),
    firstFeedPage(c.env),
  ]);
  const featured = snap.items.slice(0, 8);

  return c.html(
    Layout({
      c,
      title: c.env.EMAIL_FROM_NAME,
      description: 'Hand-crafted press-on nail sets. Made in small batches by us.',
      children: html`
        <section class="hero">
          <div class="wrap">
            <div class="hero-title">
              <h1>Mix. Match. Make it <span class="serif-italic">uniquely yours.</span></h1>
              <div class="hero-tagline">
                <span>24 Nails. One Set.</span>
                <span class="sep" aria-hidden="true">|</span>
                <span>Multiple Looks</span>
                <span class="sep" aria-hidden="true">|</span>
                <span>Reusable &amp; Built to Last</span>
                <span class="sep" aria-hidden="true">|</span>
                <span>Handcrafted by a Licensed Nail Tech</span>
              </div>
              <div class="hero-cta-row">
                <a class="btn btn-primary btn-lg hero-cta" href="/catalog">
                  Fresh from our hand
                  <span class="hero-cta-arrow" aria-hidden="true">→</span>
                </a>
              </div>
            </div>
          </div>
        </section>

        <section class="section-y">
          <div class="wrap">
            ${featured.length === 0
              ? html`<p class="empty-state">Our shop is being prepared. Please check back soon.</p>`
              : html`<div class="cgrid">
                  ${featured.map((it) => ProductCard({ item: it, snap }))}
                  <div class="shop-soon-card">
                    <span>More being made by hand soon.</span>
                  </div>
                </div>
                <div class="ig-more sets-more"><a class="btn btn-primary btn-lg" href="/catalog">See all sets</a></div>`}
          </div>
        </section>
        ${feed ? InstagramFeed(feed) : ''}`,
    })
  );
});

/**
 * "Show more": the next page of visible posts (#33). public/js/instagram.js reads its tiles
 * into the homepage; with no script the link opens it as a page of its own. ?t and ?id are the
 * last tile already shown (feedPageUrl). When the studio hid every later post since the last
 * page, the page has no tiles and no Show more, so the script just takes the button away.
 */
home.get('/instagram', async (c) => {
  const t = c.req.query('t') ?? '';
  const id = c.req.query('id') ?? '';
  if (!c.env.INSTAGRAM_TOKEN || !/^\d{1,12}$/.test(t) || !/^[A-Za-z0-9_]{1,64}$/.test(id)) return c.notFound();
  const page = await visiblePosts(c.env.DB, { posted_at: Number(t), id });
  return c.html(
    Layout({
      c,
      title: 'Follow along on Instagram',
      description: 'Posts and reels from our Instagram.',
      children: InstagramFeed(page),
    })
  );
});

export default home;
