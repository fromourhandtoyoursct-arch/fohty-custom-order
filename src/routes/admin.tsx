/**
 * Private studio pages. Only the studio's own account (STUDIO_EMAIL, signed in
 * with the emailed login link) can open them; everyone else gets the site's
 * plain 404, so nothing hints that the pages exist. Not linked from any nav.
 */
import { Hono } from 'hono';
import { html } from 'hono/html';
import { Layout } from '../views/layout';
import { ORDER_STATUSES, customOrderStatusLabel, isConfirmable, isOrderStatus, isStudioUser, setOrderStatus, studioOrders, type OrderRow } from '../lib/admin';
import { MAX_PHOTOS, photoKey, photoView, savedPhotos } from '../lib/order-photos';
import { XLSX_TYPE, xlsx } from '../lib/xlsx';
import { csrfToken } from '../lib/csrf';
import { easternDate, formatEastern } from '../lib/version';
import { readState, setPostChoice, studioPosts, type StudioPost } from '../lib/instagram';
import { formatMoneyCents } from '../lib/money';
import { unpaidGiftPurchases, type UnpaidGift } from '../lib/gift-purchases';
import { confirmCustomOrder, ensureCustomOrdersTable, readBrief } from '../lib/custom-orders';
import { longDate } from '../lib/buyer-emails';
import { getCatalog, getItemById, primaryImageUrl } from '../lib/catalog';
import { readyLabel, readySetIds, setReady } from '../lib/ready-sets';
import type { CatalogItem, CatalogSnapshot, Env, HonoVars } from '../types';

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

/**
 * Each photo as a thumbnail that opens full size, or its name when R2 does not
 * have it, marked sent with the order email when it was attached (#49). A HEIC (sent from a browser that could not convert it to JPEG) is a
 * named link: only Safari can draw one, so an <img> would be broken elsewhere.
 */
function photoList(ref: string, names: string[], attached: number[], saved: Map<string, string>) {
  return html`<dt>Photos</dt>
          <dd class="adm-photos">${names.map((name, n) => {
            const url = `/admin/orders/photo/${ref}/${n}`;
            const view = photoView(saved, ref, n);
            if (view === 'missing') return html`<span class="adm-photo-missing">${name}: ${attached.includes(n) ? 'sent with the order email' : 'photo not saved'}</span>`;
            if (view === 'file') return html`<a class="adm-photo adm-photo-file" href="${url}" target="_blank" rel="noopener">${name} (HEIC, open full size)</a>`;
            return html`<a class="adm-photo" href="${url}" target="_blank" rel="noopener"><img src="${url}" alt="${name}" loading="lazy"></a>`;
          })}</dd>`;
}

/**
 * Every field of an order as [label, value], in the order the page and the Excel download show them.
 * The page also adds "Nail sizes" after Length (renderOrder); the Excel download has no sizes column.
 */
function orderFields(o: OrderRow): [string, string][] {
  const b = readBrief(o.brief_json);
  const submitted = new Date(o.created_at * 1000);
  return [
    ['Name', b.name],
    ['Email', b.email],
    ['Phone', b.phone],
    ['State we ship to', b.state],
    ['Shape', b.shape],
    ['Length', b.length],
    ['Quantity', b.quantity],
    ['Deadline', b.deadline],
    ['Styles', b.styles],
    ['Finishes', b.finishes],
    ['Same on all fingers', b.uniformity],
    // The finger's text; the page adds its color (renderOrder), the Excel download does not.
    ...b.fingers.map(([label, value]): [string, string] => [label, value]),
    ['Dream design', b.dreamDesign],
    ['Photos', b.photos.join(', ')],
    ['Reference', o.id],
    ['Submitted', Number.isNaN(submitted.getTime()) ? '' : formatEastern(submitted)],
  ];
}

function renderOrder(o: OrderRow, token: string, filter: string, saved: Map<string, string>) {
  const b = readBrief(o.brief_json);
  // A finger's #RRGGBB code by its label (readBrief checks it, so it is safe in the style attribute);
  // a finger with none, or an order saved before #43, has no entry and shows its text alone.
  const colors = new Map<string, string>(b.fingers.filter(([, , color]) => color).map(([label, , color]) => [label, color]));
  const colorField = (label: string, value: string, color: string) => html`<dt>${label}</dt>
          <dd><span class="adm-swatch" style="background:${color}"></span> ${color}${value ? ` ${value}` : ''}</dd>`;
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
        ${isConfirmable(o) ? html`<form class="adm-status" method="post" action="/admin/orders/${encodeURIComponent(o.id)}/confirm">
          <input type="hidden" name="_csrf" value="${token}">
          <label>Price in dollars
            <input type="text" name="price" inputmode="decimal" required pattern="\\d{1,5}(\\.\\d{2})?" placeholder="65.00">
          </label>
          <label>Ship by
            <input type="date" name="ship_by" required>
          </label>
          <label>State we ship to
            <input type="text" name="state" required maxlength="40" placeholder="CT" value="${b.state}">
          </label>
          <button type="submit" class="btn btn-secondary btn-sm">Confirm</button>
        </form>` : ''}
        <dl class="adm-fields">
          ${orderFields(o).map(([label, value]) =>
            label === 'Photos' ? photoList(o.id, b.photos, b.attached, saved)
            // The size answer sits after Length, as on the form; an order with no answer has no line.
            : label === 'Length' && b.sizes ? html`${field(label, value)}
          ${field('Nail sizes', b.sizes)}`
            : colors.has(label) ? colorField(label, value, colors.get(label)!)
            : field(label, value))}
          ${o.paid_at === null ? '' : field('Paid', formatEastern(new Date(o.paid_at * 1000)))}
        </dl>
      </article>`;
}

/** A gift started on /subscriptions#gift and not paid yet, with the buyer's email so the studio can reach them. */
function renderUnpaidGift(g: UnpaidGift) {
  return html`<article class="adm-order adm-gift">
        <h2 class="adm-order-ref">${g.gift_kind === 'gift_subscription' ? 'Gift a Subscription' : 'Gift a Set'}</h2>
        <dl class="adm-fields">
          ${field('Sender', g.sender_name)}
          ${field('Sender email', g.sender_email)}
          ${field('Recipient', `${g.recipient_name} <${g.recipient_email}>`)}
          ${field('Amount', formatMoneyCents(g.amount_cents))}
          <dt>Pay link</dt>
          <dd><a href="${g.payment_link_url}" target="_blank" rel="noopener">${g.payment_link_url}</a></dd>
          ${field('Square order', g.square_order_id ?? '')}
          ${field('Started', formatEastern(new Date(g.created_at * 1000)))}
        </dl>
      </article>`;
}

/** The ?status= filter as one of ORDER_STATUSES, or '' (every order but Spam) for none or an unknown one. */
function readFilter(value: string | undefined): string {
  return isOrderStatus(value) ? value : '';
}

/**
 * GET /admin/orders: every saved custom order, newest first, by the ?status= filter,
 * then every gift started and not paid yet (src/lib/gift-purchases.ts), newest first.
 */
admin.get('/orders', async (c) => {
  await ensureCustomOrdersTable(c.env.DB);
  const filter = readFilter(c.req.query('status'));
  const orders = await studioOrders(c.env.DB, c.get('user_id'), filter);
  if (!orders) return c.notFound();
  const gifts = await unpaidGiftPurchases(c.env.DB);
  const token = csrfToken(c);
  const saved = orders.length > 0 ? await savedPhotos(c.env.ORDER_PHOTOS) : new Map<string, string>();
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
            <a class="btn btn-secondary btn-sm" href="/admin/instagram">Instagram posts</a>
            <a class="btn btn-secondary btn-sm" href="/admin/sets">Ready sets</a>
          </form>
          ${orders.length === 0
            ? html`<p class="adm-empty">No orders yet</p>`
            : orders.map((o) => renderOrder(o, token, filter, saved))}
          <h2 class="adm-title">Unpaid gifts</h2>
          ${gifts.length === 0
            ? html`<p class="adm-empty">No unpaid gifts</p>`
            : gifts.map(renderUnpaidGift)}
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
  const header = ['Status', ...orderFields({ id: '', brief_json: '{}', created_at: 0, status: 'new', confirmed_at: null, paid_at: null, closed_at: null }).map(([label]) => label)];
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

/**
 * POST /admin/orders/:id/confirm: the studio's Confirm on a New or In progress order, or one the
 * sweep closed unpaid, with its price, ship-by date and ship-to state (src/lib/custom-orders.ts confirmCustomOrder): makes the Square pay link
 * and emails the buyer the confirmation, once per order. Anyone but the studio, or a missing
 * order, gets the plain 404; every other outcome says what was and was not done.
 */
admin.post('/orders/:id/confirm', async (c) => {
  const form = await c.req.parseBody();
  await ensureCustomOrdersTable(c.env.DB);
  const id = c.req.param('id');
  const text = (v: unknown) => (typeof v === 'string' ? v : '');
  const r = await confirmCustomOrder(c.env, c.get('user_id'), id, text(form.price), text(form.ship_by), text(form.state), new Date());
  if (r.kind === 'not-found') return c.notFound();
  const page = (status: 200 | 400 | 409 | 502, body: ReturnType<typeof html>) => {
    c.header('Cache-Control', 'no-store');
    return c.html(Layout({ c, title: 'Confirm order', children: html`<section class="adm-page">
        <div class="wrap">
          <h1 class="adm-title">Confirm ${id}</h1>
          ${body}
          <p><a href="/admin/orders">Back to orders</a></p>
        </div>
      </section>` }), status);
  };
  const link = (url: string) => html`<p><a href="${url}" target="_blank" rel="noopener">${url}</a></p>`;
  switch (r.kind) {
    case 'bad-price': return page(400, html`<p class="adm-empty">Type the price in dollars, like 65 or 65.00. Nothing was confirmed or sent.</p>`);
    case 'bad-date': return page(400, html`<p class="adm-empty">Pick a ship-by date from today on. Nothing was confirmed or sent.</p>`);
    case 'bad-state': return page(400, html`<p class="adm-empty">Type the state we ship to, like CT or Connecticut. Nothing was confirmed or sent.</p>`);
    case 'not-open': return page(409, html`<p class="adm-empty">This order was already confirmed, or is not New, In progress or closed unpaid, so it was not confirmed again. Nothing was sent.</p>`);
    case 'square-failed': return page(502, html`<p class="adm-empty">Square could not make the pay link. Nothing was confirmed or sent; try again.</p>`);
    case 'email-failed': return page(502, html`<p class="adm-empty">Confirmed and the pay link was made, but the email to ${r.email} did not send. Send the buyer this link:</p>${link(r.url)}`);
    case 'sent': return page(200, html`<p>Confirmed at ${formatMoneyCents(r.cents)}, ships by ${longDate(r.shipBy)}. The confirmation email with this pay link went to ${r.email}:</p>${link(r.url)}`);
  }
});

/** How much of a caption the studio Instagram page shows. */
const CAPTION_START = 80;

function captionStart(caption: string | null): string {
  if (caption === null) return '';
  const chars = [...caption.trim()];
  return chars.length > CAPTION_START ? `${chars.slice(0, CAPTION_START).join('').trimEnd()}...` : chars.join('');
}

/** Showing or Hidden as the homepage has it (StudioPost.showing), and why when it is not the studio's own Hide. */
function postState(p: StudioPost): string {
  if (p.showing) return 'Showing';
  if (!p.chosen) return p.choice === null ? 'Hidden, looks like an event' : 'Hidden';
  return p.image_url === null ? 'Hidden, no picture from Instagram' : 'Hidden, no link from Instagram';
}

function renderPost(p: StudioPost, token: string) {
  // The button flips the studio's choice; a post with no picture or link stays off the site either way.
  const hidden = !p.chosen;
  const date = longDate(easternDate(new Date(p.posted_at * 1000)));
  const picture = p.image_url === null
    ? html`<span class="adm-ig-nopic">No picture</span>`
    : html`<img src="${p.image_url}" alt="" loading="lazy">`;
  return html`<article class="adm-order adm-ig-post">
        ${p.permalink === null ? picture : html`<a href="${p.permalink}" target="_blank" rel="noopener">${picture}</a>`}
        <div>
          <p class="adm-ig-date">${date} (${p.media_type === 'VIDEO' ? 'reel' : 'post'})</p>
          <p class="adm-ig-caption">${captionStart(p.caption)}</p>
          <p class="adm-ig-state">${postState(p)}</p>
          <form class="adm-status" method="post" action="/admin/instagram/${encodeURIComponent(p.id)}">
            <input type="hidden" name="_csrf" value="${token}">
            <input type="hidden" name="choice" value="${hidden ? 'show' : 'hide'}">
            <button type="submit" class="btn btn-secondary btn-sm">${hidden ? 'Show' : 'Hide'}</button>
          </form>
        </div>
      </article>`;
}

/**
 * GET /admin/instagram (#33): every saved Instagram post, newest first, with its picture, date,
 * the start of its caption, whether the homepage shows it, and one Hide or Show button.
 * Anyone but the studio gets the plain 404.
 */
admin.get('/instagram', async (c) => {
  if (!(await isStudioUser(c.env.DB, c.get('user_id')))) return c.notFound();
  const [posts, state] = await Promise.all([studioPosts(c.env.DB), readState(c.env)]);
  const token = csrfToken(c);
  c.header('Cache-Control', 'no-store');
  return c.html(
    Layout({
      c,
      title: 'Instagram posts',
      children: html`<section class="adm-page">
        <div class="wrap">
          <h1 class="adm-title">Instagram posts</h1>
          ${c.env.INSTAGRAM_TOKEN ? '' : html`<p class="adm-empty">Instagram is not connected yet.</p>`}
          ${state.captionsSent === false
            ? html`<p class="adm-empty">Instagram did not send captions, so events are not spotted automatically. Use Hide.</p>` : ''}
          <p class="adm-empty">${state.lastGoodAt === null ? 'No good sync yet.' : `Last good sync: ${formatEastern(new Date(state.lastGoodAt))}`}</p>
          <p><a href="/admin/orders">Back to orders</a> · <a href="/admin/sets">Ready sets</a></p>
          ${posts.length === 0
            ? html`<p class="adm-empty">No posts saved yet</p>`
            : posts.map((p) => renderPost(p, token))}
        </div>
      </section>`,
    })
  );
});

/**
 * POST /admin/instagram/:id: the studio's Hide or Show on one post (CSRF checked by the
 * site-wide middleware), then back to the page. Anyone but the studio, a choice that is
 * not hide or show, or a missing post gets the plain 404.
 */
admin.post('/instagram/:id', async (c) => {
  const form = await c.req.parseBody();
  const choice = form.choice;
  if (choice !== 'hide' && choice !== 'show') return c.notFound();
  if (!(await isStudioUser(c.env.DB, c.get('user_id')))) return c.notFound();
  if (!(await setPostChoice(c.env.DB, c.req.param('id'), choice))) return c.notFound();
  return c.redirect('/admin/instagram', 303);
});

/** The /admin/sets address that keeps the search text `q`. */
function setsPath(q: string): string {
  return q ? `/admin/sets?q=${encodeURIComponent(q)}` : '/admin/sets';
}

function renderSet(item: CatalogItem, snap: CatalogSnapshot, ready: boolean, token: string, q: string) {
  const img = primaryImageUrl(snap, item);
  return html`<article class="adm-order adm-ig-post">
        ${img === null ? html`<span class="adm-ig-nopic">No picture</span>` : html`<img src="${img}" alt="" loading="lazy">`}
        <div>
          <p class="adm-ig-caption">${item.name}</p>
          <p class="adm-ig-state">${readyLabel(ready)}</p>
          <form class="adm-status" method="post" action="/admin/sets/${encodeURIComponent(item.id)}">
            <input type="hidden" name="_csrf" value="${token}">
            <input type="hidden" name="ready" value="${ready ? '0' : '1'}">
            <input type="hidden" name="q" value="${q}">
            <button type="submit" class="btn btn-secondary btn-sm" aria-pressed="${ready ? 'true' : 'false'}">Ready to ship: ${ready ? 'On' : 'Off'}</button>
          </form>
        </div>
      </article>`;
}

/**
 * GET /admin/sets (#51): every set the site shows, in name order, with its photo, name, label and a
 * Ready to ship On or Off button, a search box (?q=, by name) and the count of ready sets.
 * Anyone but the studio gets the plain 404.
 */
admin.get('/sets', async (c) => {
  if (!(await isStudioUser(c.env.DB, c.get('user_id')))) return c.notFound();
  const [snap, ready] = await Promise.all([
    getCatalog(c.env, { waitUntil: c.executionCtx.waitUntil.bind(c.executionCtx) }),
    readySetIds(c.env.DB),
  ]);
  const q = String(c.req.query('q') ?? '').trim().slice(0, 100);
  const sets = [...snap.items].sort((a, b) => a.name.localeCompare(b.name));
  const shown = q ? sets.filter((s) => s.name.toLowerCase().includes(q.toLowerCase())) : sets;
  const readyCount = sets.filter((s) => ready.has(s.id)).length;
  const token = csrfToken(c);
  c.header('Cache-Control', 'no-store');
  return c.html(
    Layout({
      c,
      title: 'Ready sets',
      children: html`<section class="adm-page">
        <div class="wrap">
          <h1 class="adm-title">Ready sets</h1>
          <p class="adm-empty">${readyCount} of ${sets.length} ${sets.length === 1 ? 'set' : 'sets'} ready to ship</p>
          <form class="adm-filter" method="get" action="/admin/sets">
            <label>Search <input type="search" name="q" value="${q}"></label>
            <button type="submit" class="btn btn-secondary btn-sm">Search</button>
            <a class="btn btn-secondary btn-sm" href="/admin/orders">Custom orders</a>
            <a class="btn btn-secondary btn-sm" href="/admin/instagram">Instagram posts</a>
          </form>
          ${shown.length === 0
            ? html`<p class="adm-empty">${q ? 'No sets match' : 'No sets on the site'}</p>`
            : shown.map((s) => renderSet(s, snap, ready.has(s.id), token, q))}
        </div>
      </section>`,
    })
  );
});

/**
 * POST /admin/sets/:id: the studio's Ready to ship On (ready=1) or Off (ready=0) on one set (CSRF
 * checked by the site-wide middleware), then back to the page under the same search. Anyone but
 * the studio, another ready value, or a set the site does not show gets the plain 404.
 */
admin.post('/sets/:id', async (c) => {
  const form = await c.req.parseBody();
  if (form.ready !== '0' && form.ready !== '1') return c.notFound();
  if (!(await isStudioUser(c.env.DB, c.get('user_id')))) return c.notFound();
  const snap = await getCatalog(c.env, { waitUntil: c.executionCtx.waitUntil.bind(c.executionCtx) });
  const item = getItemById(snap, c.req.param('id'));
  if (!item) return c.notFound();
  await setReady(c.env.DB, item.id, form.ready === '1');
  const q = typeof form.q === 'string' ? form.q.trim().slice(0, 100) : '';
  return c.redirect(setsPath(q), 303);
});

/** GET /admin/orders/photo/:ref/:n: one saved photo, full size, for the studio only. */
admin.get('/orders/photo/:ref/:n', async (c) => {
  const { ref, n } = c.req.param();
  if (!/^FOTHY-CO-[A-Z0-9]+$/.test(ref) || !/^\d{1,2}$/.test(n) || Number(n) >= MAX_PHOTOS) return c.notFound();
  if (!(await isStudioUser(c.env.DB, c.get('user_id')))) return c.notFound();
  const photo = await c.env.ORDER_PHOTOS?.get(photoKey(ref, Number(n)));
  if (!photo) return c.notFound();
  return new Response(photo.body, {
    headers: {
      'Content-Type': photo.httpMetadata?.contentType ?? 'application/octet-stream',
      'Cache-Control': 'private, no-store',
      'X-Content-Type-Options': 'nosniff',
    },
  });
});

export default admin;
