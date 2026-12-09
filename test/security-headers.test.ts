// The CSP form-action list of securityHeaders. Chrome checks form-action against
// every hop of a form's redirect chain, so a checkout or gift form posted to a
// Square payment link must be allowed at each host Square sends it through.
import '../scripts/ts-hooks.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
import { securityHeaders } from '../src/lib/security-headers.ts';

/** The form-action sources of the CSP the middleware sets on an HTML page. */
async function formAction(): Promise<string[]> {
  const app = new Hono();
  app.use('*', securityHeaders);
  app.get('/', (c) => c.html('<p>hi</p>'));
  const csp = (await app.request('/')).headers.get('Content-Security-Policy');
  assert.ok(csp, 'no Content-Security-Policy on an HTML response');
  const line = csp.split(';').map((d) => d.trim()).find((d) => d.startsWith('form-action '));
  assert.ok(line, `no form-action directive in: ${csp}`);
  return line.split(/\s+/).slice(1);
}

/** Whether an https host-source (exact host or `*.` wildcard) allows the url. */
function allows(sources: string[], url: string): boolean {
  const { protocol, host } = new URL(url);
  return sources.some((s) => {
    if (!s.startsWith('https://')) return false;
    const h = s.slice('https://'.length);
    if (protocol !== 'https:') return false;
    return h.startsWith('*.') ? host.endsWith(h.slice(1)) : host === h;
  });
}

// Catches issue #4: square.link answers 303 to checkout.square.site, which was
// missing from form-action, so Chrome blocked every "Pay on Square" submit.
test('form-action allows each hop of the Square payment link redirect', async () => {
  const sources = await formAction();
  for (const hop of [
    'https://square.link/u/abc123',
    'https://checkout.square.site/merchant/M1/order/O1',
  ]) {
    assert.ok(allows(sources, hop), `form-action ${sources.join(' ')} blocks ${hop}`);
  }
});
