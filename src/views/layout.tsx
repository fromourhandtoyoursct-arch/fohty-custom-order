import { html, raw } from 'hono/html';
import type { Context } from 'hono';
import { consultationUrl } from '../lib/consultation';
import { csrfToken } from '../lib/csrf';
import { versionLabel } from '../lib/version';
import type { Env, HonoVars } from '../types';

interface LayoutProps {
  c: Context<{ Bindings: Env; Variables: HonoVars }>;
  title: string;
  description?: string;
  canonical?: string;
  /** Utility pages (sign-in, bag, search, account): ask search engines not to index the page. */
  noindex?: boolean;
  /** The share image (og:image), an absolute address; else the 512px logo from SITE_ORIGIN. */
  image?: string;
  /** Structured data for search engines, written as one application/ld+json block. */
  jsonLd?: object;
  children: any;
}

/** The shop's name in structured data: the Product brand and the Organization name. */
export const BRAND_NAME = 'From Our Hand To Yours';

/** The 512px logo's absolute address: the default share image and the Organization logo. */
export function logoUrl(siteOrigin: string): string {
  return `${siteOrigin}/assets/logo-512.png`;
}

/**
 * `data` as a <script type="application/ld+json"> data block. Every `<` is written as the JSON
 * escape for U+003C, so a value with `</script>` in it cannot close the tag; the JSON still parses
 * to the same value. A data block is not run, so the CSP's script-src does not apply to it.
 */
export function jsonLdScript(data: object) {
  const json = JSON.stringify(data).replace(/</g, '\\u003c');
  return raw(`<script type="application/ld+json">${json}</script>`);
}

/**
 * The primary links: the desktop header nav and the menu shown under 980px. A `booking`
 * entry shows only while consultationUrl gives a booking page (else /consultation is 404);
 * the header then has .header-booking, which moves the menu to under 1240px.
 */
const NAV_LINKS = [
  { href: '/about', label: 'Our Story' },
  { href: '/catalog', label: 'Shop' },
  { href: '/subscriptions', label: 'Made For You, Monthly' },
  { href: '/custom-order', label: 'Custom Order' },
  { href: '/consultation', label: 'Free Consultation', booking: true },
];

/** The brand fonts (Playfair Display, Jost, JetBrains Mono). */
const FONTS_URL = 'https://fonts.googleapis.com/css2?family=Playfair+Display:ital,wght@0,400;0,500;0,600;1,400&family=Jost:wght@300;400;500;600&family=JetBrains+Mono:wght@400&display=swap';

/** The head tags every page and the closed-site notice share: theme colour, fonts, stylesheet, icons. */
export const BRAND_HEAD = html`<meta name="theme-color" content="#96c8aa">
  <link rel="preconnect" href="https://fonts.googleapis.com">
  <link rel="preconnect" href="https://fonts.gstatic.com" crossorigin>
  <link rel="stylesheet" href="${FONTS_URL}">
  <link rel="stylesheet" href="/global.css">
  <link rel="icon" type="image/png" sizes="64x64" href="/assets/logo-64.png">
  <link rel="apple-touch-icon" href="/assets/logo-256.png">`;

/** The studio's live Instagram page: the footer and the closed-site notice. */
export const INSTAGRAM_URL = 'https://www.instagram.com/fromourhandtoyours';

/** The studio's Facebook page: the footer and the homepage's Organization data. */
export const FACEBOOK_URL = 'http://facebook.com/Fromourhandtoyours';

/** True when `path` is the link's page or a page under it (/custom-order/thanks for /custom-order). */
function isCurrent(path: string, href: string): boolean {
  return path === href || path.startsWith(`${href}/`);
}

export function Layout({ c, title, description, canonical, noindex, image, jsonLd, children }: LayoutProps) {
  const env = c.env;
  const pageTitle = title === env.EMAIL_FROM_NAME ? title : `${title} · ${env.EMAIL_FROM_NAME}`;
  const desc = description ?? 'Hand-crafted press-on nail sets. From Our Hand To Yours.';
  const path = c.req.path;
  const canon = canonical ?? `${env.SITE_ORIGIN}${path}`;
  const signedIn = !!c.get('user_id');
  const token = csrfToken(c);
  const version = versionLabel(env.CF_VERSION_METADATA);
  const booking = !!consultationUrl(env);
  const navLinks = NAV_LINKS.filter((l) => booking || !l.booking);

  return html`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>${pageTitle}</title>
  <meta name="description" content="${desc}">
  ${noindex ? html`<meta name="robots" content="noindex">` : ''}
  <link rel="canonical" href="${canon}">
  <meta property="og:title" content="${pageTitle}">
  <meta property="og:description" content="${desc}">
  <meta property="og:type" content="website">
  <meta property="og:url" content="${canon}">
  <meta property="og:image" content="${image ?? logoUrl(env.SITE_ORIGIN)}">
  <meta name="twitter:card" content="summary_large_image">
  ${jsonLd ? jsonLdScript(jsonLd) : ''}
  <meta name="csrf-token" content="${token}">
  ${BRAND_HEAD}
</head>
<body>
  <header class="${booking ? 'header header-booking' : 'header'}">
    <div class="header-inner">
      <a class="brand" href="/" aria-label="From Our Hand To Yours">
        <img class="brand-logo" src="/assets/logo-256.png" alt="" width="44" height="44">
        <span class="brand-text">From Our Hand To Yours</span>
      </a>
      <nav class="header-nav" aria-label="Primary">
        ${navLinks.map((l) => html`<a href="${l.href}">${l.label}</a>`)}
      </nav>
      <div class="header-utils">
        <button type="button" class="header-menu-btn" data-menu-open aria-label="Menu" aria-expanded="false" aria-controls="site-menu" title="Menu">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true">
            <path d="M4 7h16M4 12h16M4 17h16"></path>
          </svg>
        </button>
        <button type="button" class="header-search-btn" data-search-open aria-label="Search" title="Search">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true">
            <circle cx="11" cy="11" r="6.5"></circle><path d="m20 20-4.2-4.2"></path>
          </svg>
        </button>
        <a href="${signedIn ? '/account' : '/login'}" aria-label="Account" title="Account">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true">
            <circle cx="12" cy="9" r="3.5"></circle><path d="M5 20c1.5-3.5 4-5 7-5s5.5 1.5 7 5"></path>
          </svg>
        </a>
        <a class="cart-pill" href="/cart" data-cart-open aria-label="Cart">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true">
            <path d="M5 8h14l-1.2 11.2a2 2 0 0 1-2 1.8H8.2a2 2 0 0 1-2-1.8L5 8Z"></path>
            <path d="M9 8V6a3 3 0 0 1 6 0v2"></path>
          </svg>
          <span class="cart-pill-label">Bag ·</span> <span data-cart-count>0</span>
        </a>
      </div>
    </div>
  </header>

  <div class="search-overlay" data-search-overlay hidden role="dialog" aria-label="Search">
    <div class="search-panel">
      <form class="search-input-row" data-search-form action="/search" method="get">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.4" aria-hidden="true">
          <circle cx="11" cy="11" r="6.5"></circle><path d="m20 20-4.2-4.2"></path>
        </svg>
        <input class="search-input" data-search-input name="q" type="text" placeholder="Search sets, shapes, palettes…" autocomplete="off">
        <button type="button" class="search-close" data-search-close aria-label="Close search">
          <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
            <path d="m6 6 12 12M18 6 6 18"></path>
          </svg>
        </button>
      </form>
      <div class="search-body" data-search-body></div>
    </div>
  </div>

  <div class="scrim" data-menu-scrim hidden></div>
  <nav class="drawer" id="site-menu" data-menu hidden aria-hidden="true" aria-label="Menu">
    <div class="drawer-head">
      <h3>Menu</h3>
      <button type="button" data-menu-close aria-label="Close menu">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
          <path d="m6 6 12 12M18 6 6 18"></path>
        </svg>
      </button>
    </div>
    <div class="menu-links">
      ${navLinks.map((l) => (isCurrent(path, l.href)
        ? html`<a href="${l.href}" class="active" aria-current="page">${l.label}</a>`
        : html`<a href="${l.href}">${l.label}</a>`))}
    </div>
  </nav>

  <main>${children}</main>

  <div class="scrim" data-drawer-scrim hidden></div>
  <aside class="drawer" data-drawer hidden aria-hidden="true" aria-label="Your bag">
    <div class="drawer-head">
      <h3>Your bag</h3>
      <button type="button" data-drawer-close aria-label="Close">
        <svg width="16" height="16" viewBox="0 0 24 24" fill="none" stroke="currentColor" stroke-width="1.5" aria-hidden="true">
          <path d="m6 6 12 12M18 6 6 18"></path>
        </svg>
      </button>
    </div>
    <div class="drawer-body" data-drawer-body>
      <p class="drawer-empty" data-drawer-empty>Your bag is empty.</p>
    </div>
    <div class="drawer-foot" data-drawer-foot hidden>
      <div class="drawer-row"><span>Subtotal</span><span data-drawer-subtotal>$0.00</span></div>
      <div class="drawer-row"><span>Standard shipping</span><span data-drawer-shipping></span></div>
      <p class="drawer-warning" data-drawer-warning hidden>Please remove unavailable items before checking out.</p>
      <div class="drawer-actions">
        <a class="btn btn-secondary btn-sm btn-block" href="/cart">View bag</a>
        <a class="btn btn-primary btn-sm btn-block drawer-checkout-form" href="/checkout?mode=guest" data-drawer-checkout>Checkout</a>
      </div>
    </div>
  </aside>

  <div class="toast" data-toast hidden role="status" aria-live="polite"></div>

  <span data-signed-in="${signedIn ? '1' : '0'}" hidden></span>

  <footer class="footer">
    <div class="footer-inner">
      <div class="footer-brand-row">
        <img class="footer-logo" src="/assets/logo-256.png" alt="" width="48" height="48">
        <div class="footer-brand">From Our Hand To Yours</div>
      </div>
      <p class="footer-tag">Mix. Match. Make it <em>uniquely yours.</em></p>
      <p class="footer-credential">Handcrafted by a Licensed Nail Technician</p>
      <div class="footer-social">
        <a class="footer-icon" href="${INSTAGRAM_URL}" target="_blank" rel="noopener" aria-label="Instagram">
          <svg viewBox="0 0 24 24" width="14" height="14" fill="none" stroke="currentColor" stroke-width="1.6" stroke-linecap="round" stroke-linejoin="round" aria-hidden="true">
            <rect x="3" y="3" width="18" height="18" rx="5"></rect>
            <circle cx="12" cy="12" r="4"></circle>
            <circle cx="17.5" cy="6.5" r="0.6" fill="currentColor" stroke="none"></circle>
          </svg>
        </a>
        <a class="footer-icon" href="${FACEBOOK_URL}" target="_blank" rel="noopener" aria-label="Facebook">
          <svg viewBox="0 0 24 24" width="14" height="14" fill="currentColor" aria-hidden="true">
            <path d="M13.5 21v-7.5h2.5l.4-3h-2.9V8.6c0-.87.24-1.46 1.5-1.46h1.6V4.5c-.78-.08-1.56-.12-2.34-.12-2.32 0-3.92 1.42-3.92 4.02V10.5H8v3h2.34V21h3.16Z"></path>
          </svg>
        </a>
      </div>
      <nav class="footer-links" aria-label="Footer">
        <a href="/subscriptions#how-to-apply">How to Apply</a>
        <span class="footer-sep" aria-hidden="true">•</span>
        <a href="/subscriptions#shipping">Shipping</a>
        <span class="footer-sep" aria-hidden="true">•</span>
        <a href="/subscriptions#returns">Returns</a>
        <span class="footer-sep" aria-hidden="true">•</span>
        <a href="/subscriptions#contact">Contact</a>
      </nav>
      <div class="footer-bottom">
        <small>&copy; ${new Date().getFullYear()} ${env.EMAIL_FROM_NAME} LLC</small>
      </div>
    </div>
    ${version ? html`<small class="site-version">${version}</small>` : ''}
  </footer>

  <script src="/js/site.js" defer></script>
</body>
</html>`;
}
