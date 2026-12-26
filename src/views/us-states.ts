import { html, raw } from 'hono/html';
import { US_STATE_LOOKUP } from '../lib/us-states';

/**
 * The server's state lookup (src/lib/us-states.ts) as page data, read by public/js/checkout.js and
 * public/js/style-quiz.js, so the page and the server accept the same states. The names hold no `<`.
 */
export function stateLookupTag() {
  return html`<script type="application/json" id="us-states">${raw(JSON.stringify(US_STATE_LOOKUP))}</script>`;
}
