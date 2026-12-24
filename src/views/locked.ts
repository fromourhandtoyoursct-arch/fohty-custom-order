import { html } from 'hono/html';
import { versionLabel } from '../lib/version';
import { BRAND_HEAD, INSTAGRAM_URL } from './layout';

/**
 * The closed-site notice (issue #22), shown for every page while the site is locked.
 * Standalone on purpose: no header, nav, search, bag or forms, so nothing on it can
 * start an order.
 */
export function LockedPage(meta: WorkerVersionMetadata | undefined) {
  const version = versionLabel(meta);
  return html`<!DOCTYPE html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <meta name="robots" content="noindex">
  <title>From Our Hand To Yours</title>
  ${BRAND_HEAD}
</head>
<body class="lock-page">
  <main class="lock-card">
    <div class="lock-brand">
      <img src="/assets/logo-256.png" alt="" width="48" height="48">
      <span>From Our Hand To Yours</span>
    </div>
    <h1 class="lock-title">We are getting ready.</h1>
    <p class="lock-line">Fresh sets are being made by hand. Back soon.</p>
    <p class="lock-social"><a href="${INSTAGRAM_URL}" target="_blank" rel="noopener">Follow along on Instagram</a></p>
    <p class="lock-signoff">With love, From Our Hand To Yours</p>
  </main>
  ${version ? html`<small class="site-version">${version}</small>` : ''}
</body>
</html>`;
}
