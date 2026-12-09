// Turnstile Siteverify gate used by /custom-order/submit and /subscriptions/contact.
// Run: node --max-old-space-size=4096 --test test/
import { test } from 'node:test';
import assert from 'node:assert/strict';
import { verifyTurnstile } from '../src/lib/turnstile.ts';

type Call = { url: string; body: URLSearchParams };

function fakeFetch(reply: unknown, calls: Call[]) {
  return async (url: string, init: { body: URLSearchParams }) => {
    calls.push({ url, body: init.body });
    if (reply instanceof Error) throw reply;
    return new Response(JSON.stringify(reply), { headers: { 'content-type': 'application/json' } });
  };
}

// Catches: forms breaking in local/preview builds that have no TURNSTILE_SECRET.
test('no secret: passes without calling Siteverify', async () => {
  const calls: Call[] = [];
  assert.equal(await verifyTurnstile({}, '', '1.2.3.4', fakeFetch({ success: false }, calls) as never), true);
  assert.equal(calls.length, 0);
});

// Catches: a bot that posts the form without the widget's token getting saved/emailed.
test('secret set, missing token: refused without calling Siteverify', async () => {
  const calls: Call[] = [];
  assert.equal(await verifyTurnstile({ TURNSTILE_SECRET: 's' }, '', '1.2.3.4', fakeFetch({ success: true }, calls) as never), false);
  assert.equal(calls.length, 0);
});

// Catches: a forged or reused token being accepted.
test('secret set, Siteverify says invalid: refused', async () => {
  const calls: Call[] = [];
  assert.equal(await verifyTurnstile({ TURNSTILE_SECRET: 's' }, 'bad', '1.2.3.4', fakeFetch({ success: false, 'error-codes': ['invalid-input-response'] }, calls) as never), false);
  assert.equal(calls.length, 1);
});

// Catches: a valid token being refused, or the secret/token/ip not reaching Siteverify.
test('secret set, Siteverify says valid: passes and sends secret, token and ip', async () => {
  const calls: Call[] = [];
  assert.equal(await verifyTurnstile({ TURNSTILE_SECRET: 's3' }, 'tok', '1.2.3.4', fakeFetch({ success: true }, calls) as never), true);
  assert.equal(calls[0]?.url, 'https://challenges.cloudflare.com/turnstile/v0/siteverify');
  assert.equal(calls[0]?.body.get('secret'), 's3');
  assert.equal(calls[0]?.body.get('response'), 'tok');
  assert.equal(calls[0]?.body.get('remoteip'), '1.2.3.4');
});

// Catches: a Siteverify outage letting every submission through.
test('secret set, Siteverify unreachable: refused', async () => {
  const calls: Call[] = [];
  assert.equal(await verifyTurnstile({ TURNSTILE_SECRET: 's' }, 'tok', '1.2.3.4', fakeFetch(new Error('down'), calls) as never), false);
});
