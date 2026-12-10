// Pushover studio alerts (issue #14): sendStudioAlert with a fake fetch, and the
// first-name reader that keeps emails and phone numbers out of alerts.
import { test, after } from 'node:test';
import assert from 'node:assert/strict';
import { alertFirstName, sendStudioAlert } from '../src/lib/alerts.ts';

type Call = { url: string; body: URLSearchParams; signal?: AbortSignal };
const SECRETS = { PUSHOVER_APP_TOKEN: 'app-token', PUSHOVER_USER_KEY: 'group-key' };

function fakeFetch(reply: Response | Error, calls: Call[]) {
  return (async (url: string, init: { body: URLSearchParams; signal?: AbortSignal }) => {
    calls.push({ url, body: init.body, signal: init.signal });
    if (reply instanceof Error) throw reply;
    return reply;
  }) as unknown as typeof fetch;
}

const realWarn = console.warn;
const warnings: unknown[][] = [];
console.warn = (...a: unknown[]) => { warnings.push(a); };
after(() => { console.warn = realWarn; });

// Catches: the site calling Pushover (or failing) when the owner has not set the secrets.
test('either secret unset: skipped, false, no network call', async () => {
  const calls: Call[] = [];
  const alert = { title: 'Paid order', message: 'x' };
  assert.equal(await sendStudioAlert({}, alert, fakeFetch(new Response('{}'), calls)), false);
  assert.equal(await sendStudioAlert({ PUSHOVER_APP_TOKEN: 't' }, alert, fakeFetch(new Response('{}'), calls)), false);
  assert.equal(await sendStudioAlert({ PUSHOVER_USER_KEY: 'u' }, alert, fakeFetch(new Response('{}'), calls)), false);
  assert.equal(calls.length, 0);
});

// Catches: a wrong endpoint or form field name, so no alert reaches the phones.
test('secrets set: one POST to Pushover with token, user, title, message, url, url_title', async () => {
  const calls: Call[] = [];
  const ok = await sendStudioAlert(SECRETS, { title: 'Quote request', message: 'Ana asked for a quote.', url: 'https://example.test/admin/orders', urlTitle: 'Open orders' }, fakeFetch(new Response('{"status":1}'), calls));
  assert.equal(ok, true);
  assert.equal(calls.length, 1);
  assert.equal(calls[0].url, 'https://api.pushover.net/1/messages.json');
  assert.deepEqual(Object.fromEntries(calls[0].body), {
    token: 'app-token', user: 'group-key', title: 'Quote request', message: 'Ana asked for a quote.',
    url: 'https://example.test/admin/orders', url_title: 'Open orders',
  });
  assert.ok(calls[0].signal, 'the request carries the timeout signal');
});

// Catches: a Pushover error (bad token, over quota) throwing into the route or webhook.
test('non-200 reply: false, logs alerts.failed with the status and no secret', async () => {
  warnings.length = 0;
  assert.equal(await sendStudioAlert(SECRETS, { title: 't', message: 'm' }, fakeFetch(new Response('{"status":0}', { status: 400 }), [])), false);
  const logged = JSON.stringify(warnings);
  assert.match(logged, /alerts\.failed/);
  assert.match(logged, /400/);
  assert.doesNotMatch(logged, /app-token|group-key/);
});

// Catches: a network failure or timeout abort throwing out of the helper.
test('fetch throws: false, does not throw', async () => {
  assert.equal(await sendStudioAlert(SECRETS, { title: 't', message: 'm' }, fakeFetch(new Error('network down'), [])), false);
});

// Catches: Pushover refusing an over-long title or message (250 and 1024 characters).
test('title and message cut to Pushover limits and trimmed', async () => {
  const calls: Call[] = [];
  await sendStudioAlert(SECRETS, { title: `  ${'t'.repeat(300)}`, message: `${'m'.repeat(1023)} tail` }, fakeFetch(new Response('{}'), calls));
  const title = calls[0].body.get('title') ?? '';
  const message = calls[0].body.get('message') ?? '';
  assert.equal(title, 't'.repeat(248));
  assert.equal(message, 'm'.repeat(1023));
});

// Catches: an email or phone number typed into a name field reaching Pushover.
test('alertFirstName: first word only; empty for an email or phone number', () => {
  assert.equal(alertFirstName('  Ana Maria Lopez '), 'Ana');
  assert.equal(alertFirstName('ana@example.com'), '');
  assert.equal(alertFirstName('555-123-4567'), '');
  assert.equal(alertFirstName(undefined), '');
});
