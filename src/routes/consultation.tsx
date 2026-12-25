import { Hono } from 'hono';
import { html } from 'hono/html';
import { Layout } from '../views/layout';
import { consultationUrl } from '../lib/consultation';
import type { Env, HonoVars } from '../types';

const consultation = new Hono<{ Bindings: Env; Variables: HonoVars }>();

// A plain link to the Calendly page, not an embed: no Calendly script, no CSP change.
consultation.get('/consultation', (c) => {
  const url = consultationUrl(c.env);
  if (!url) return c.notFound();
  return c.html(
    Layout({
      c,
      title: 'Free Press-On Nail Consultation',
      description: 'New to press-ons? Book a free 15 minute video call with a Licensed Nail Technician.',
      children: html`
        <section class="section">
          <div class="container narrow-col">
            <header class="page-header">
              <h1>New to press-ons? Let's talk.</h1>
              <p>Not sure if press-ons are right for you? Have questions about hygiene, allergies or how to use our sets? Book a free 15 minute consultation with our Licensed Nail Technician.</p>
              <p>It's a video call. Pick a time and your link comes by email.</p>
            </header>
            <p><a class="btn btn-primary" href="${url}" target="_blank" rel="noopener">Book my free consultation</a></p>
            <p class="hint hint-muted">We can share what is in our products, but we cannot give medical advice. If you have a known allergy, please check with your doctor first.</p>
          </div>
        </section>`,
    })
  );
});

export default consultation;
