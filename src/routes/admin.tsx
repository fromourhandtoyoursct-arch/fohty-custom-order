/**
 * Private studio pages. Only the studio's own account (STUDIO_EMAIL, signed in
 * with the emailed login link) can open them; everyone else gets the site's
 * plain 404, so nothing hints that the pages exist. Not linked from any nav.
 */
import { Hono } from 'hono';
import { html } from 'hono/html';
import { Layout } from '../views/layout';
import { ORDER_STATUSES, isOrderStatus, setOrderStatus, studioOrders, type OrderRow } from '../lib/admin';
import { csrfToken } from '../lib/csrf';
import { formatEastern } from '../lib/version';
import { ensureCustomOrdersTable, readBrief } from '../lib/custom-orders';
import type { Env, HonoVars } from '../types';

const admin = new Hono<{ Bindings: Env; Variables: HonoVars }>();

function field(label: string, value: string) {
  return html`<dt>${label}</dt>
          <dd>${value}</dd>`;
}

/** The status options, the given one selected. */
function statusOptions(selected: string) {
  return ORDER_STATUSES.map(([value, label]) =>
    html`<option value="${value}"${value === selected ? html` selected` : ''}>${label}</option>`);
}

function renderOrder(o: OrderRow, token: string, filter: string) {
  const b = readBrief(o.brief_json);
  const submitted = new Date(o.created_at * 1000);
  return html`<article class="adm-order">
        <h2 class="adm-order-ref">${o.id}</h2>
        <form class="adm-status" method="post" action="/admin/orders/${encodeURIComponent(o.id)}/status">
          <input type="hidden" name="_csrf" value="${token}">
          <input type="hidden" name="filter" value="${filter}">
          <label>Status
            <select name="status">${statusOptions(o.status)}</select>
          </label>
          <button type="submit" class="btn btn-secondary btn-sm">Save</button>
        </form>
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

/** The ?status= filter as one of ORDER_STATUSES, or '' (every order but Spam) for none or an unknown one. */
function readFilter(value: string | undefined): string {
  return isOrderStatus(value) ? value : '';
}

/** GET /admin/orders: every saved custom order, newest first, by the ?status= filter. */
admin.get('/orders', async (c) => {
  await ensureCustomOrdersTable(c.env.DB);
  const filter = readFilter(c.req.query('status'));
  const orders = await studioOrders(c.env.DB, c.get('user_id'), filter);
  if (!orders) return c.notFound();
  const token = csrfToken(c);
  c.header('Cache-Control', 'no-store');
  return c.html(
    Layout({
      c,
      title: 'Orders',
      children: html`<section class="adm-page">
        <div class="wrap">
          <h1 class="adm-title">Custom orders</h1>
          <form class="adm-filter" method="get" action="/admin/orders">
            <label>Show
              <select name="status">
                <option value="">All but Spam</option>
                ${statusOptions(filter)}
              </select>
            </label>
            <button type="submit" class="btn btn-secondary btn-sm">Filter</button>
          </form>
          ${orders.length === 0
            ? html`<p class="adm-empty">No orders yet</p>`
            : orders.map((o) => renderOrder(o, token, filter))}
        </div>
      </section>`,
    })
  );
});

/**
 * POST /admin/orders/:id/status: saves the order's status (CSRF checked by the
 * site-wide middleware), then back to the list under the same filter. Anyone
 * but the studio, an unknown status or a missing order gets the plain 404.
 */
admin.post('/orders/:id/status', async (c) => {
  const form = await c.req.parseBody();
  const status = typeof form.status === 'string' ? form.status : '';
  const filter = readFilter(typeof form.filter === 'string' ? form.filter : undefined);
  await ensureCustomOrdersTable(c.env.DB);
  if (!(await setOrderStatus(c.env.DB, c.get('user_id'), c.req.param('id'), status))) return c.notFound();
  return c.redirect(filter ? `/admin/orders?status=${filter}` : '/admin/orders', 303);
});

export default admin;
