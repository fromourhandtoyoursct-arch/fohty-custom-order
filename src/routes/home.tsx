import { Hono } from 'hono';
import { html } from 'hono/html';
import { BRAND_NAME, FACEBOOK_URL, INSTAGRAM_URL, Layout, logoUrl } from '../views/layout';
import { InstagramFeed } from '../views/components/instagram-feed';
import { consultationUrl } from '../lib/consultation';
import { visiblePosts } from '../lib/instagram';
import type { Env, HonoVars } from '../types';

const home = new Hono<{ Bindings: Env; Variables: HonoVars }>();

/** One of the homepage's large choice links (#38): a title, a small line and an arrow; `external` opens a new tab. */
function choice(href: string, title: string, line: string, primary = false, external = false) {
  return html`<a class="home-choice${primary ? ' home-choice-primary' : ''}" href="${href}"${external ? html` target="_blank" rel="noopener"` : ''}>
                <span><b>${title}</b><small>${line}</small></span>
                <span class="home-choice-arrow" aria-hidden="true">→</span>
              </a>`;
}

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
  const feed = await firstFeedPage(c.env);
  const booking = consultationUrl(c.env);

  return c.html(
    Layout({
      c,
      title: 'Handcrafted Press-On Nails & Custom Sets',
      description: 'Reusable press-on nails, handcrafted by a Licensed Nail Technician. Shop ready-made sets with 24 nails in sizes XS to XL, or design your own.',
      jsonLd: {
        '@context': 'https://schema.org',
        '@type': 'Organization',
        name: BRAND_NAME,
        url: c.env.SITE_ORIGIN,
        logo: logoUrl(c.env.SITE_ORIGIN),
        sameAs: [INSTAGRAM_URL, FACEBOOK_URL],
      },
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
            </div>
            <div class="home-choices">
              ${choice('/catalog', 'Fresh from our hand', 'Shop all our sets', true)}
              ${choice('/custom-order', 'Create your own set for any occasion', 'Design it with us')}
              ${choice('/subscriptions', 'Made For You, Monthly', 'A new set in your mailbox, every month')}
              ${choice('/petite-nails', 'Petite Nails', 'Sized for teens')}
              ${choice('/kids-nails', 'Kids Nails', 'Sized for pre-teens')}
              ${booking ? choice(booking, 'Get a free consultation', '15 minutes by video', false, true) : ''}
            </div>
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
