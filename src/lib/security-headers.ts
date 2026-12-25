/**
 * Security headers middleware for HTML responses.
 * Strict CSP that allows our own assets + Google Fonts + Square CDN images
 * + Instagram's picture hosts for the homepage feed (images only, no Instagram script or embed)
 * + the Cloudflare Turnstile script and iframe (see lib/turnstile.ts)
 * + the Cloudflare Web Analytics beacon script and its report endpoint
 * + a per-response script nonce. Cloudflare copies the nonce from this header
 * onto the inline scripts it injects (bot-check JS detection), so they run
 * without 'unsafe-inline'. Views read it as c.get('csp_nonce'). Worker
 * responses are not cached at the edge, so no two visitors share a nonce.
 */
import type { Context, Next } from 'hono';
import type { Env, HonoVars } from '../types';
import { randomToken } from './crypto';

function csp(nonce: string): string {
  return [
    "default-src 'self'",
    `script-src 'self' 'nonce-${nonce}' https://challenges.cloudflare.com https://static.cloudflareinsights.com`,
    "frame-src https://challenges.cloudflare.com",
    "style-src 'self' https://fonts.googleapis.com 'unsafe-inline'",
    "font-src 'self' https://fonts.gstatic.com",
    "img-src 'self' data: https://*.squarecdn.com https://items-images-production.s3.us-west-2.amazonaws.com https://*.squareup.com https://*.cdninstagram.com https://*.fbcdn.net",
    "connect-src 'self' https://cloudflareinsights.com",
    "frame-ancestors 'none'",
    "base-uri 'self'",
    "form-action 'self' https://square.link https://*.squareup.com https://checkout.square.site",
    "upgrade-insecure-requests",
  ].join('; ');
}

export async function securityHeaders(
  c: Context<{ Bindings: Env; Variables: Pick<HonoVars, 'csp_nonce'> }>,
  next: Next,
): Promise<void> {
  // 16 random bytes in base64url; '-' and '_' are valid in a CSP nonce.
  const nonce = randomToken(16);
  c.set('csp_nonce', nonce);
  await next();
  const isHtml = c.res.headers.get('content-type')?.includes('text/html');
  if (isHtml) {
    c.res.headers.set('Content-Security-Policy', csp(nonce));
  }
  c.res.headers.set('Strict-Transport-Security', 'max-age=63072000; includeSubDomains; preload');
  c.res.headers.set('X-Content-Type-Options', 'nosniff');
  c.res.headers.set('X-Frame-Options', 'DENY');
  c.res.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  c.res.headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), interest-cohort=()');
}
