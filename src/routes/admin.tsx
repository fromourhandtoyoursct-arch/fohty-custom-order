/**
 * Private studio pages. Only the studio's own account (STUDIO_EMAIL, signed in
 * with the emailed login link) can open them; everyone else gets the site's
 * plain 404, so nothing hints that the pages exist. Not linked from any nav.
 */
import { Hono } from 'hono';
import { html } from 'hono/html';
import { Layout } from '../views/layout';
import { ORDER_STATUSES, customOrderStatusLabel, isOrderStatus, setOrderStatus, studioOrders, type OrderRow } from '../lib/admin';
import { XLSX_TYPE, xlsx } from '../lib/xlsx';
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

/** Every field of an order as [label, value], in the order the page and the Excel download show them. */
function orderFields(o: OrderRow): [string, string][] {
  const b = readBrief(o.brief_json);
  const submitted = new Date(o.created_at * 1000);
  return [
    ['Name', b.name],
    ['Email', b.email],
    ['Phone', b.phone],
    ['Shape', b.shape],
    ['Length', b.length],
    ['Quantity', b.quantity],
    ['Deadline', b.deadline],
    ['Styles', b.styles],
    ['Finishes', b.finishes],
    ['Same on all fingers', b.uniformity],
    ...b.fingers.map(([label, value]): [string, string] => [label, value]),
    ['Dream design', b.dreamDesign],
    ['Photos', b.photos],
    ['Reference', o.id],
    ['Submitted', Number.isNaN(submitted.getTime()) ? '' : formatEastern(submitted)],
  ];
}

function renderOrder(o: OrderRow, token: string, filter: string) {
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
          ${orderFields(o).map(([label, value]) => field(label, value))}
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
            <a class="btn btn-secondary btn-sm" href="${filter ? `/admin/orders.xlsx?status=${filter}` : '/admin/orders.xlsx'}" download>Download to Excel</a>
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
 * GET /admin/orders.xlsx: the orders the page lists under the same ?status=
 * filter, as an Excel file: a header row, then one row per order with its
 * status and one column per field. Anyone but the studio gets the plain 404.
 */
admin.get('/orders.xlsx', async (c) => {
  await ensureCustomOrdersTable(c.env.DB);
  const filter = readFilter(c.req.query('status'));
  const orders = await studioOrders(c.env.DB, c.get('user_id'), filter);
  if (!orders) return c.notFound();
  // The labels come from a blank order, so a filter with no orders still downloads the header row.
  const header = ['Status', ...orderFields({ id: '', brief_json: '{}', created_at: 0, status: 'new' }).map(([label]) => label)];
  const rows = orders.map((o) => [customOrderStatusLabel(o.status), ...orderFields(o).map(([, value]) => value)]);
  c.header('Cache-Control', 'no-store');
  c.header('Content-Type', XLSX_TYPE);
  c.header('Content-Disposition', `attachment; filename="custom-orders${filter ? `-${filter}` : ''}.xlsx"`);
  return c.body(xlsx('Custom orders', [header, ...rows]));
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
