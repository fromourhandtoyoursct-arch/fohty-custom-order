/**
 * Private studio pages. Only the studio's own account (STUDIO_EMAIL, signed in
 * with the emailed login link) can open them; everyone else gets the site's
 * plain 404, so nothing hints that the pages exist. Not linked from any nav.
 */
import { Hono } from 'hono';
import { html } from 'hono/html';
import { Layout } from '../views/layout';
import { studioOrders, type OrderRow } from '../lib/admin';
import { formatEastern } from '../lib/version';
import { ensureCustomOrdersTable, readBrief } from '../lib/custom-orders';
import type { Env, HonoVars } from '../types';

const admin = new Hono<{ Bindings: Env; Variables: HonoVars }>();

function field(label: string, value: string) {
  return html`<dt>${label}</dt>
          <dd>${value}</dd>`;
}

function renderOrder(o: OrderRow) {
  const b = readBrief(o.brief_json);
  const submitted = new Date(o.created_at * 1000);
  return html`<article class="adm-order">
        <h2 class="adm-order-ref">${o.id}</h2>
        <dl class="adm-fields">
          ${field('Name', b.name)}
          ${field('Email', b.email)}
          ${field('Phone', b.phone)}
          ${field('Shape', b.shape)}
          ${field('Length', b.length)}
          ${field('Quantity', b.quantity)}
          ${field('Deadline', b.deadline)}
          ${field('Styles', b.styles)}
          ${field('Finishes', b.finishes)}
          ${field('Same on all fingers', b.uniformity)}
          ${b.fingers.map(([label, value]) => field(label, value))}
          ${field('Dream design', b.dreamDesign)}
          ${field('Photos', b.photos)}
          ${field('Reference', o.id)}
          ${field('Submitted', Number.isNaN(submitted.getTime()) ? '' : formatEastern(submitted))}
        </dl>
      </article>`;
}

/** GET /admin/orders: every saved custom order, newest first. */
admin.get('/orders', async (c) => {
  await ensureCustomOrdersTable(c.env.DB);
  const orders = await studioOrders(c.env.DB, c.get('user_id'));
  if (!orders) return c.notFound();
  c.header('Cache-Control', 'no-store');
  return c.html(
    Layout({
      c,
      title: 'Orders',
      children: html`<section class="adm-page">
        <div class="wrap">
          <h1 class="adm-title">Custom orders</h1>
          ${orders.length === 0
            ? html`<p class="adm-empty">No orders yet</p>`
            : orders.map(renderOrder)}
        </div>
      </section>`,
    })
  );
});

export default admin;
