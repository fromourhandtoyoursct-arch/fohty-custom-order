# Next steps to take `fromourhandtoyours.com` live

The Worker is deployed and accessible at <https://fothy.fromourhandtoyours-ct.workers.dev>.
The following are the remaining steps to point the production domain at it.

## Deployed surface (already live on the workers.dev URL)

| Route | Status | Notes |
|---|:-:|---|
| `/health` | 200 | JSON health check |
| `/` | 200 | Home (8.5 KB) |
| `/catalog` | 200 | Full catalog (~30 KB; ~100 items) |
| `/custom-order` | 200 | Legacy intake form, served via Workers Assets |
| `/subscriptions` | 200 | Shows the "Press-On Club" plan |
| `/gift-cards` | 200 | Recipient-capture form with 3 denominations |
| `/sitemap.xml` | 200 | Auto-generated from catalog |
| `POST /api/webhooks/square` (no sig) | 401 | Correctly rejected |

You can click around and test the full flow now — add to cart → checkout will redirect to a real Square Payment Link with the live access token.

## Outstanding work

### 1. Resend — verify the sending domain

Until done, magic-link login emails and abandoned-cart / gift-card recipient emails will silently no-op.

1. Sign in to <https://resend.com> → **Domains** → **Add Domain** → `fromourhandtoyours.com`.
2. Resend will give you 3-4 DNS records (DKIM, SPF, optional return-path, and DMARC). Add them in Cloudflare DNS once the domain is on Cloudflare (step 2 below).
3. Click **Verify** in Resend. Verification can take a few minutes after DNS propagation.
4. Confirm `EMAIL_FROM` in `wrangler.jsonc` (`noreply@fromourhandtoyours.com`) is on this verified domain (it is).

### 2. DNS cutover to Cloudflare + Worker route binding

1. In Cloudflare Dashboard → **Add a Site** → `fromourhandtoyours.com`. Cloudflare will scan existing DNS.
2. Change the domain's nameservers (at your current registrar) to the Cloudflare-provided ones. Wait for activation (usually 1–24 hours).
3. Once the zone is active, add Workers routes:
   - `fromourhandtoyours.com/*` → Worker `fothy`
   - `www.fromourhandtoyours.com/*` → Worker `fothy`
4. Add the DNS records Resend gave you (step 1) in the new Cloudflare zone.

### 3. Unpublish the old Square Online store

Both sites will otherwise compete for the same domain.

- Square Dashboard → **Online** → your site → **Settings** → unpublish, or detach the custom domain.
- Confirm with `curl -I https://fromourhandtoyours.com` after DNS settles that the response comes from `cloudflare`, not Square.

### 4. Square webhook subscription

You uploaded the signature-key secret already; the subscription itself still needs to exist in Square. Until it does, no webhook events will fire (orders won't appear under `/account/orders`, gift cards won't activate, etc.).

In Square Developer Dashboard → your application → **Webhooks** → **Add subscription**:

- **Name**: `fothy storefront`
- **Notification URL**: `https://fromourhandtoyours.com/api/webhooks/square`
- **API version**: `2026-04-16`
- **Event types**:
  - `order.created`, `order.updated`, `order.fulfillment.updated`
  - `payment.created`, `payment.updated`
  - `refund.created`, `refund.updated`
  - `invoice.payment_made`, `invoice.payment_failed`
  - `subscription.created`, `subscription.updated`
  - `customer.created`, `customer.updated`
  - `inventory.count.updated`
  - `catalog.version.updated`

After saving, **confirm the signature key matches** the value uploaded as `SQUARE_WEBHOOK_SIGNATURE_KEY`. If you regenerated the key when fixing the leaked secret, regenerate the subscription too and re-`wrangler secret put SQUARE_WEBHOOK_SIGNATURE_KEY`.

Until the production URL resolves, Square's deliveries will fail and retry — they'll start succeeding as soon as DNS is live.

## Smoke test once DNS is live

- [ ] Sign in via magic link (same browser) — confirm session, see `/account`
- [ ] Sign in via magic link (different browser) — confirmation interstitial appears
- [ ] Add to cart → checkout → Square hosted page renders with correct prices
- [ ] Webhook receiver shows 200 in `wrangler tail` after a test order
- [ ] Order appears under `/account/orders` after webhook fires
- [ ] `/subscriptions` shows "Press-On Club — Monthly $35"; subscribing creates a Payment Link
- [ ] Gift card purchase → recipient receives the GAN email
- [ ] Submit review on a verified-purchase product → row appears in D1 with `approved=0`
- [ ] `npx wrangler cron trigger '0 * * * *'` → abandoned-cart sweep runs
- [ ] `/custom-order` displays the legacy intake form unchanged
