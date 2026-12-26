import { html, raw } from 'hono/html';
import { US_STATE_LOOKUP } from '../lib/us-states';

/**
 * The server's state lookup (src/lib/us-states.ts) as page data, with public/js/us-states.js, whose
 * usStateCode reads it for public/js/checkout.js, public/js/style-quiz.js and public/js/custom-order.js,
 * so the page and the server accept the same states. The names hold no `<`.
 */
export function stateLookupTag() {
  return html`<script type="application/json" id="us-states">${raw(JSON.stringify(US_STATE_LOOKUP))}</script>
            <script src="/js/us-states.js" defer></script>`;
}
