import { Hono } from 'hono';
import { html } from 'hono/html';
import { Layout } from '../views/layout';
import { csrfToken, issueCsrfCookie } from '../lib/csrf';
import {
  issueMagicLink,
  setMagicInitCookie,
  clearMagicInitCookie,
  setLoginSentCookie,
  readLoginSentCookie,
  clearLoginSentCookie,
  resolveMagicLink,
  consumeMagicLink,
  createSession,
  destroySession,
} from '../lib/auth';
import { magicLinkEmail, sendEmail } from '../lib/email';
import { consume, RL_LOGIN_EMAIL, RL_LOGIN_IP, RL_MAGIC_IP } from '../lib/rate-limit';
import type { Env, HonoVars } from '../types';

const auth = new Hono<{ Bindings: Env; Variables: HonoVars }>();

const EMAIL_RE = /^[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}$/;

/** Reject anything other than a same-origin relative path. Defeats `//evil.com`, `/\evil`, `https://...` etc. */
function safeReturnTo(value: unknown): string | null {
  if (typeof value !== 'string') return null;
  if (value.length === 0 || value.length > 512) return null;
  if (!value.startsWith('/')) return null;
  if (value.startsWith('//') || value.startsWith('/\\')) return null;
  // Disallow embedded CR/LF/whitespace at start
  if (/[\s\\]/.test(value)) return null;
  return value;
}

/** The address and return_to POST /login saved, checked again as they are read; null when missing or bad. */
function loginSent(c: Parameters<typeof readLoginSentCookie>[0]) {
  const saved = readLoginSentCookie(c);
  if (!saved || !EMAIL_RE.test(saved.email)) return null;
  if (saved.returnTo !== '' && safeReturnTo(saved.returnTo) === null) return null;
  return saved;
}

/** GET /login — email entry form */
auth.get('/login', (c) => {
  const token = csrfToken(c);
  const returnTo = c.req.query('return_to') ?? '';
  const sent = c.req.query('sent') === '1';
  // The page can show the typed address, read from the cookie, so no cache may keep it.
  c.header('Cache-Control', 'no-store');
  const saved = loginSent(c);
  // "Use a different email" and "try again" reopen the form filled in from the cookie, keeping return_to.
  const changeHref = saved
    ? `/login?change=1${saved.returnTo ? `&return_to=${encodeURIComponent(saved.returnTo)}` : ''}`
    : '/login';
  const prefill = saved && c.req.query('change') === '1' ? saved.email : '';
  // Custom orders and quiz subscriptions need an account, so say what it gives them.
  const safeReturn = safeReturnTo(returnTo) ?? '';
  const forOrder = safeReturn.startsWith('/custom-order') || safeReturn.startsWith('/style-quiz');
  return c.html(
    Layout({
      c,
      noindex: true,
      title: 'Sign in',
      children: html`
        <section class="section">
          <div class="container narrow-col">
            <header class="page-header">
              <h1>Sign in or create an account</h1>
              <p>We'll email you a link. No password needed. New here? The same link creates your account.</p>
              ${forOrder ? html`<p>With an account you can see your order and its status.</p>` : ''}
            </header>
            ${sent
              ? html`<div class="auth-confirm">
                  <p><strong>Check your email.</strong></p>
                  ${saved
                    ? html`<p>We sent a sign-in link to <strong class="auth-sent-email">${saved.email}</strong>. It will expire in 15 minutes.</p>
                      <p>Wrong address? <a href="${changeHref}">Use a different email</a>.</p>`
                    : html`<p>We've sent you a link to sign in. It will expire in 15 minutes.</p>`}
                  <p class="hint hint-muted">Didn't receive it? Check your spam folder or <a href="${changeHref}">try again</a>.</p>
                </div>`
              : html`<form method="post" action="/login" class="auth-form">
                  <input type="hidden" name="_csrf" value="${token}">
                  ${returnTo ? html`<input type="hidden" name="return_to" value="${returnTo}">` : ''}
                  <label class="form-field">
                    <span class="form-label">Email</span>
                    <input type="email" name="email" required autocomplete="email" inputmode="email" placeholder="you@example.com"${prefill ? html` value="${prefill}"` : ''}>
                  </label>
                  <button type="submit" class="btn btn-primary btn-large btn-block">Send sign-in link</button>
                </form>`}
          </div>
        </section>`,
    })
  );
});

/** POST /login — send magic link */
auth.post('/login', async (c) => {
  const form = await c.req.parseBody();
  const email = String(form.email ?? '').trim().toLowerCase();
  const typedReturn = safeReturnTo(form.return_to);
  const returnTo = typedReturn ?? '/account';
  if (!EMAIL_RE.test(email)) {
    return c.redirect('/login?error=invalid_email', 303);
  }
  // Set before the limit and suppression checks, so every address gets the same page.
  setLoginSentCookie(c, { email, returnTo: typedReturn ?? '' });
  const ip = c.req.header('cf-connecting-ip') ?? '0.0.0.0';

  // Rate limits — quietly succeed on hit (don't leak limit state).
  const [ipLimit, emailLimit] = await Promise.all([
    consume(c.env, RL_LOGIN_IP, ip),
    consume(c.env, RL_LOGIN_EMAIL, email),
  ]);
  if (!ipLimit.allowed || !emailLimit.allowed) {
    console.warn('login.rate-limited', { ip_ok: ipLimit.allowed, email_ok: emailLimit.allowed });
    return c.redirect('/login?sent=1', 303);
  }

  // Suppress sends to addresses in our suppression list — but still appear successful.
  const suppressed = await c.env.DB.prepare(`SELECT 1 FROM suppression_list WHERE email = ? LIMIT 1`).bind(email).first();
  if (suppressed) return c.redirect('/login?sent=1', 303);

  const { url, initNonce } = await issueMagicLink(c.env, { email, redirectTo: returnTo, ip });
  setMagicInitCookie(c, initNonce);
  const tpl = magicLinkEmail(c.env, url);
  await sendEmail(c.env, { to: email, subject: tpl.subject, html: tpl.html, text: tpl.text });
  return c.redirect('/login?sent=1', 303);
});

/** GET /auth/magic/:token — resolve the token; auto-login if same-browser, else interstitial */
auth.get('/auth/magic/:token', async (c) => {
  const token = c.req.param('token') ?? '';
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(token)) {
    return c.html(authErrorPage(c, 'Invalid or expired link.'));
  }
  // Per-IP rate limit on token resolution to slow brute-force enumeration.
  const ip = c.req.header('cf-connecting-ip') ?? '0.0.0.0';
  const rl = await consume(c.env, RL_MAGIC_IP, ip);
  if (!rl.allowed) {
    return c.html(authErrorPage(c, 'Too many attempts. Please wait a minute.'));
  }
  const resolved = await resolveMagicLink(c.env, c, token);
  if (!resolved) {
    return c.html(authErrorPage(c, 'This sign-in link has expired or already been used.'));
  }
  if (resolved.needsConfirmation) {
    return c.html(confirmPage(c, resolved.email, token));
  }
  // Same-browser path: consume + set session immediately.
  const consumed = await consumeMagicLink(c.env, token);
  if (!consumed) {
    return c.html(authErrorPage(c, 'This sign-in link has expired or already been used.'));
  }
  clearMagicInitCookie(c);
  clearLoginSentCookie(c);
  await createSession(c.env, c, consumed.userId);
  const dest = safeReturnTo(consumed.redirectTo) ?? '/account';
  return c.redirect(dest, 303);
});

/** POST /auth/magic/confirm — interstitial confirmation submit */
auth.post('/auth/magic/confirm', async (c) => {
  const form = await c.req.parseBody();
  const token = String(form.token ?? '');
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(token)) {
    return c.html(authErrorPage(c, 'Invalid or expired link.'));
  }
  const consumed = await consumeMagicLink(c.env, token);
  if (!consumed) {
    return c.html(authErrorPage(c, 'This sign-in link has expired or already been used.'));
  }
  clearMagicInitCookie(c);
  clearLoginSentCookie(c);
  await createSession(c.env, c, consumed.userId);
  const dest = safeReturnTo(consumed.redirectTo) ?? '/account';
  return c.redirect(dest, 303);
});

/** POST /logout */
auth.post('/logout', async (c) => {
  await destroySession(c.env, c);
  return c.redirect('/', 303);
});

/** The "Confirm sign in" page; `note` is the line shown when a tap has to be made again. */
function confirmPage(c: any, email: string, token: string, note?: string) {
  return Layout({
    c,
    noindex: true,
    title: 'Confirm sign in',
    children: html`
      <section class="section">
        <div class="container narrow-col">
          <header class="page-header">
            <h1>Confirm sign in</h1>
            ${note ? html`<p>${note}</p>` : ''}
            <p>You're signing in as <strong>${email}</strong>. Confirm to continue.</p>
          </header>
          <form method="post" action="/auth/magic/confirm" class="auth-form">
            <input type="hidden" name="_csrf" value="${csrfToken(c)}">
            <input type="hidden" name="token" value="${token}">
            <button type="submit" class="btn btn-primary btn-large btn-block">Confirm and sign in</button>
          </form>
          <p class="hint hint-muted">If you didn't request this, close this page. Nothing will happen.</p>
        </div>
      </section>`,
  });
}

/**
 * The answer to POST /auth/magic/confirm when its csrf token does not match (a cookie missing or
 * replaced since the page was shown, #58): the link is not used up, and the Confirm page comes back
 * with a fresh token. src/index.ts calls it for the csrf middleware's CsrfMismatch.
 */
export async function confirmAgain(c: any): Promise<Response> {
  issueCsrfCookie(c);
  const form = await c.req.parseBody();
  const token = String(form.token ?? '');
  if (!/^[A-Za-z0-9_-]{16,128}$/.test(token)) {
    return c.html(authErrorPage(c, 'Invalid or expired link.'));
  }
  const ip = c.req.header('cf-connecting-ip') ?? '0.0.0.0';
  const rl = await consume(c.env, RL_MAGIC_IP, ip);
  if (!rl.allowed) {
    return c.html(authErrorPage(c, 'Too many attempts. Please wait a minute.'));
  }
  const resolved = await resolveMagicLink(c.env, c, token);
  if (!resolved) {
    return c.html(authErrorPage(c, 'This sign-in link has expired or already been used.'));
  }
  return c.html(confirmPage(c, resolved.email, token, 'Please tap the button once more to sign in.'));
}

function authErrorPage(c: any, message: string) {
  return Layout({
    c,
    noindex: true,
    title: 'Sign-in error',
    children: html`
      <section class="section">
        <div class="container narrow-col">
          <header class="page-header">
            <h1>We couldn't sign you in</h1>
            <p>${message}</p>
          </header>
          <a class="btn btn-primary" href="/login">Try again</a>
        </div>
      </section>`,
  });
}

export default auth;
