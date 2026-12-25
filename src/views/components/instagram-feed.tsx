import { html } from 'hono/html';
import { INSTAGRAM_URL } from '../layout';
import { longDate } from '../../lib/buyer-emails';
import { easternDate } from '../../lib/version';
import type { FeedCursor, FeedPost } from '../../lib/instagram';

/** The Show more link: a plain link to the next page, which public/js/instagram.js turns into "add here". */
export const feedPageUrl = (after: FeedCursor) => `/instagram?${new URLSearchParams({ t: String(after.posted_at), id: after.id })}`;

function Tile(p: FeedPost) {
  // Instagram API with Instagram Login sends a reel as media_type VIDEO.
  const reel = p.media_type === 'VIDEO';
  const label = `Instagram ${reel ? 'reel' : 'post'}, ${longDate(easternDate(new Date(p.posted_at * 1000)))}`;
  return html`<a class="ig-tile" href="${p.permalink}" target="_blank" rel="noopener" aria-label="${label}">
    <img src="${p.image_url}" alt="" loading="lazy" decoding="async">${reel
      ? html`<svg class="ig-play" viewBox="0 0 24 24" aria-hidden="true" focusable="false"><path d="M8 5v14l11-7z" fill="#ffffff"/></svg>`
      : ''}
  </a>`;
}

/** The homepage's "Follow along on Instagram" section (#33): one page of tiles and, when more are left, Show more. */
export function InstagramFeed({ posts, next }: { posts: FeedPost[]; next: FeedCursor | null }) {
  return html`<section class="ig-section" id="instagram">
    <div class="wrap">
      <h2 class="ig-title">Follow along on Instagram</h2>
      <a class="ig-handle" href="${INSTAGRAM_URL}" target="_blank" rel="noopener">@fromourhandtoyours</a>
      <div class="ig-grid" data-ig-grid>
        ${posts.map(Tile)}
      </div>
      ${next === null
        ? ''
        : html`<div class="ig-more"><a class="btn btn-secondary" href="${feedPageUrl(next)}" data-ig-more>Show more</a></div>
          <script src="/js/instagram.js" defer></script>`}
    </div>
  </section>`;
}
