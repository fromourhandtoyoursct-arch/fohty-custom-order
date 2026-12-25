// The CSP form-action list of securityHeaders. Chrome checks form-action against
// every hop of a form's redirect chain, so a checkout or gift form posted to a
// Square payment link must be allowed at each host Square sends it through.
import '../scripts/ts-hooks.mjs';
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { Hono } from 'hono';
// Imported after the hooks load: the module imports './crypto' with no extension.
const { securityHeaders } = await import('../src/lib/security-headers.ts');

/** The sources of one directive of the CSP the middleware sets on an HTML page. */
async function directive(name: string): Promise<string[]> {
  const app = new Hono();
  app.use('*', securityHeaders);
  app.get('/', (c) => c.html('<p>hi</p>'));
  const csp = (await app.request('/')).headers.get('Content-Security-Policy');
  assert.ok(csp, 'no Content-Security-Policy on an HTML response');
  const line = csp.split(';').map((d) => d.trim()).find((d) => d.startsWith(`${name} `));
  assert.ok(line, `no ${name} directive in: ${csp}`);
  return line.split(/\s+/).slice(1);
}

/** The form-action sources of the CSP the middleware sets on an HTML page. */
function formAction(): Promise<string[]> {
  return directive('form-action');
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

// Catches issue #12: Cloudflare Web Analytics injects beacon.min.js from
// static.cloudflareinsights.com and posts to cloudflareinsights.com; script-src
// and connect-src blocked both, so no visit was recorded. Turnstile must stay
// allowed and script-src must not gain 'unsafe-inline'.
test('script-src and connect-src allow the Cloudflare analytics beacon', async () => {
  const scripts = await directive('script-src');
  const beacon = 'https://static.cloudflareinsights.com/beacon.min.js';
  assert.ok(allows(scripts, beacon), `script-src ${scripts.join(' ')} blocks ${beacon}`);
  const turnstile = 'https://challenges.cloudflare.com/turnstile/v0/api.js';
  assert.ok(allows(scripts, turnstile), `script-src ${scripts.join(' ')} blocks ${turnstile}`);
  assert.ok(!scripts.includes("'unsafe-inline'"), `script-src allows inline: ${scripts.join(' ')}`);
  const connects = await directive('connect-src');
  const report = 'https://cloudflareinsights.com/cdn-cgi/rum';
  assert.ok(allows(connects, report), `connect-src ${connects.join(' ')} blocks ${report}`);
});

// Catches issue #13: script-src had no nonce, so the inline bot-check script
// Cloudflare injects (it copies the header's nonce onto it) was blocked on every
// page. The nonce must be fresh per response, match the one the views read from
// the context, and sit beside 'self' and Turnstile with no 'unsafe-inline'.
test('script-src carries a per-response nonce the views can read', async () => {
  const app = new Hono<{ Variables: { csp_nonce: string } }>();
  app.use('*', securityHeaders);
  app.get('/', (c) => c.html(`<p>${c.get('csp_nonce')}</p>`));
  const load = async () => {
    const res = await app.request('/');
    const csp = res.headers.get('Content-Security-Policy') ?? '';
    const scripts = csp.split(';').map((d) => d.trim()).find((d) => d.startsWith('script-src ')) ?? '';
    const nonces = scripts.split(/\s+/).filter((s) => s.startsWith("'nonce-"));
    assert.equal(nonces.length, 1, `want one nonce in script-src: ${scripts}`);
    const value = nonces[0]!.match(/^'nonce-([A-Za-z0-9_-]{22})'$/)?.[1];
    assert.ok(value, `nonce is not 16 bytes of base64url: ${nonces[0]}`);
    assert.equal(await res.text(), `<p>${value}</p>`, 'view got a different nonce than the header');
    for (const kept of ["'self'", 'https://challenges.cloudflare.com']) {
      assert.ok(scripts.includes(` ${kept}`), `script-src lost ${kept}: ${scripts}`);
    }
    assert.ok(!scripts.includes("'unsafe-inline'"), `script-src allows inline: ${scripts}`);
    return value;
  };
  assert.notEqual(await load(), await load(), 'two responses share one nonce');
});

// Catches #33: img-src without Instagram's picture hosts blocks every homepage tile, and
// any other host (or an Instagram script or frame source) added beside them widens the CSP.
test('img-src adds only the Instagram picture hosts, and no Instagram script or frame', async () => {
  assert.deepEqual(await directive('img-src'), [
    "'self'", 'data:', 'https://*.squarecdn.com', 'https://items-images-production.s3.us-west-2.amazonaws.com',
    'https://*.squareup.com', 'https://*.cdninstagram.com', 'https://*.fbcdn.net',
  ]);
  for (const name of ['script-src', 'frame-src']) {
    const sources = await directive(name);
    assert.ok(!sources.some((s) => /instagram|fbcdn|facebook/.test(s)), `${name} allows Instagram: ${sources.join(' ')}`);
  }
});
