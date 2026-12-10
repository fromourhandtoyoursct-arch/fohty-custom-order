/**
 * Security headers middleware for HTML responses.
 * Strict CSP that allows our own assets + Google Fonts + Square CDN images
 * + the Cloudflare Turnstile script and iframe (see lib/turnstile.ts)
 * + the Cloudflare Web Analytics beacon script and its report endpoint.
 */
import type { Context, Next } from 'hono';
import type { Env } from '../types';

const CSP = [
  "default-src 'self'",
  "script-src 'self' https://challenges.cloudflare.com https://static.cloudflareinsights.com",
  "frame-src https://challenges.cloudflare.com",
  "style-src 'self' https://fonts.googleapis.com 'unsafe-inline'",
  "font-src 'self' https://fonts.gstatic.com",
  "img-src 'self' data: https://*.squarecdn.com https://items-images-production.s3.us-west-2.amazonaws.com https://*.squareup.com",
  "connect-src 'self' https://cloudflareinsights.com",
  "frame-ancestors 'none'",
  "base-uri 'self'",
  "form-action 'self' https://square.link https://*.squareup.com https://checkout.square.site",
  "upgrade-insecure-requests",
].join('; ');

export async function securityHeaders(c: Context<{ Bindings: Env }>, next: Next): Promise<void> {
  await next();
  const isHtml = c.res.headers.get('content-type')?.includes('text/html');
  if (isHtml) {
    c.res.headers.set('Content-Security-Policy', CSP);
  }
  c.res.headers.set('Strict-Transport-Security', 'max-age=63072000; includeSubDomains; preload');
  c.res.headers.set('X-Content-Type-Options', 'nosniff');
  c.res.headers.set('X-Frame-Options', 'DENY');
  c.res.headers.set('Referrer-Policy', 'strict-origin-when-cross-origin');
  c.res.headers.set('Permissions-Policy', 'camera=(), microphone=(), geolocation=(), interest-cohort=()');
}
