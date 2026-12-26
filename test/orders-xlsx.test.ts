// The Download to Excel button on /admin/orders and the /admin/orders.xlsx route
// it links to. The .tsx route uses extensionless imports Node cannot load, so it
// is bundled once with esbuild (as in turnstile-routes.test.ts), under a tiny app
// that sets user_id from a header the way the site's auth middleware sets it
// from the session, and driven with app.request() over the in-memory D1.
import { test, before } from 'node:test';
import assert from 'node:assert/strict';
import { crc32 } from 'node:zlib';
import { build } from 'esbuild';
import { STUDIO_EMAIL } from '../src/lib/admin.ts';
import { XLSX_TYPE } from '../src/lib/xlsx.ts';
import { addUser, memoryDb } from './helpers/memory-db.ts';

type App = { request: (path: string, init: RequestInit, env: object) => Promise<Response> };
let app: App;

before(async () => {
  const out = await build({
    stdin: {
      contents: `import { Hono } from 'hono';
        import admin from './src/routes/admin';
        const app = new Hono();
        app.use('*', async (c, next) => { const id = Number(c.req.header('x-test-user')); if (id) c.set('user_id', id); await next(); });
        app.route('/admin', admin);
        export default app;`,
      resolveDir: process.cwd(), loader: 'ts',
    },
    bundle: true, format: 'esm', platform: 'node', write: false, logLevel: 'silent',
  });
  app = (await import(`data:text/javascript;base64,${Buffer.from(out.outputFiles[0].text).toString('base64')}`)).default;
});

/** The files of a stored (method 0) zip by name, each CRC checked, read from its central directory. */
function unzip(bytes: Uint8Array): Map<string, string> {
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  const end = bytes.length - 22;
  assert.equal(view.getUint32(end, true), 0x06054b50, 'end of central directory record');
  const count = view.getUint16(end + 10, true);
  let at = view.getUint32(end + 16, true);
  const files = new Map<string, string>();
  for (let i = 0; i < count; i++) {
    assert.equal(view.getUint32(at, true), 0x02014b50, `central entry ${i}`);
    const crc = view.getUint32(at + 16, true);
    const size = view.getUint32(at + 20, true);
    const nameLen = view.getUint16(at + 28, true);
    const local = view.getUint32(at + 42, true);
    const name = new TextDecoder().decode(bytes.subarray(at + 46, at + 46 + nameLen));
    assert.equal(view.getUint32(local, true), 0x04034b50, `local header of ${name}`);
    const start = local + 30 + view.getUint16(local + 26, true) + view.getUint16(local + 28, true);
    const data = bytes.subarray(start, start + size);
    assert.equal(crc32(data), crc, `crc of ${name}`);
    files.set(name, new TextDecoder().decode(data));
    at += 46 + nameLen + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
  return files;
}

/** The sheet's rows as arrays of cell text, unescaped. */
function sheetRows(files: Map<string, string>): string[][] {
  const xml = files.get('xl/worksheets/sheet1.xml');
  assert.ok(xml, 'no sheet1.xml in the workbook');
  const unescape = (s: string) => s.replace(/&lt;/g, '<').replace(/&gt;/g, '>').replace(/&quot;/g, '"').replace(/&amp;/g, '&');
  return [...xml.matchAll(/<row [^>]*>(.*?)<\/row>/g)].map(([, row]) =>
    [...row.matchAll(/<c [^>]*t="inlineStr"><is><t xml:space="preserve">(.*?)<\/t><\/is><\/c>/g)].map(([, v]) => unescape(v)));
}

const brief = {
  firstName: 'Olive', lastName: 'Old', email: 'olive@example.test', phone: '555-0100', state: 'NY',
  shape: 'Almond', length: 'Short', quantity: '2', deadline: '2026-12-20',
  styles: ['French Tip', 'Foil'], finishes: ['Matte'], uniformity: 'No, I want variety',
  fingers: { thumb: 'crystals', index: 'dots', middle: 'gold', ring: 'stripe', pinky: 'plain' },
  dreamDesign: '=HYPERLINK("http://x.test") & <b>frost</b>\u0001', photoNames: ['nails.png', 'idea.jpg'],
};

function seed() {
  const { sql, db } = memoryDb();
  const add = (id: string, status: string, createdAt: number, json: string) =>
    sql.prepare(`INSERT INTO custom_orders (id, email, status, brief_json, created_at) VALUES (?, 'c@example.test', ?, ?, ?)`)
      .run(id, status, json, createdAt);
  add('FOTHY-CO-OLD', 'awaiting-review', 1_700_000_000, '{}');
  add('FOTHY-CO-FULL', 'done', 1_765_000_000, JSON.stringify(brief));
  add('FOTHY-CO-SPAM', 'spam', 1_765_100_000, '{"firstName":"http://spam.test"}');
  return { db, studio: addUser(sql, STUDIO_EMAIL), other: addUser(sql, 'someone@example.test') };
}

const HEADER = [
  'Status', 'Name', 'Email', 'Phone', 'State we ship to', 'Shape', 'Length', 'Quantity', 'Deadline', 'Styles', 'Finishes',
  'Same on all fingers', 'Thumb', 'Index', 'Middle', 'Ring', 'Pinky', 'Dream design', 'Photos', 'Reference', 'Submitted',
];

const get = (path: string, env: object, user?: number) =>
  app.request(path, { headers: user ? { 'x-test-user': String(user) } : {} }, env);

// Catches: the download readable by a signed-out visitor or another account, or a
// 403/401 that hints the route exists instead of the site's plain 404.
test('orders.xlsx is a 404 for everyone but the studio', async () => {
  const { db, other } = seed();
  for (const user of [undefined, other, 9999]) {
    const res = await get('/admin/orders.xlsx', { DB: db }, user);
    assert.equal(res.status, 404, `GET /admin/orders.xlsx as user ${user}`);
    assert.notEqual(res.headers.get('content-type'), XLSX_TYPE, `content type as user ${user}`);
  }
});

// Catches: a missing or broken download, a file Excel cannot open (bad zip or
// CRC), an order or field left out, a column out of line with its header, the
// Spam filter ignored, or a customer's text run as a formula or breaking the XML.
test('orders.xlsx downloads one row per order, one column per field, by the status filter', async () => {
  const { db, studio } = seed();
  const res = await get('/admin/orders.xlsx', { DB: db }, studio);
  assert.equal(res.status, 200);
  assert.equal(res.headers.get('content-type'), XLSX_TYPE);
  assert.match(res.headers.get('content-disposition') ?? '', /^attachment; filename="custom-orders\.xlsx"$/);
  const files = unzip(new Uint8Array(await res.arrayBuffer()));
  for (const part of ['[Content_Types].xml', '_rels/.rels', 'xl/workbook.xml', 'xl/_rels/workbook.xml.rels']) {
    assert.ok(files.has(part), `no ${part} in the workbook`);
  }
  const rows = sheetRows(files);
  assert.deepEqual(rows[0], HEADER);
  // Newest first, Spam hidden by the default filter; 'awaiting-review' shows as New.
  assert.deepEqual(rows.slice(1).map((r) => [r[0], r[19]]), [['Done', 'FOTHY-CO-FULL'], ['New', 'FOTHY-CO-OLD']]);
  assert.deepEqual(rows[1], [
    'Done', 'Olive Old', 'olive@example.test', '555-0100', 'NY', 'Almond', 'Short', '2', '2026-12-20',
    'French Tip, Foil', 'Matte', 'No, I want variety', 'crystals', 'dots', 'gold', 'stripe', 'plain',
    '=HYPERLINK("http://x.test") & <b>frost</b>', 'nails.png, idea.jpg', 'FOTHY-CO-FULL', 'Dec 6, 2025 12:46 AM EST',
  ]);
  // An order with every field blank keeps every column, each empty.
  assert.equal(rows[2].length, HEADER.length);
  assert.ok(rows[2].slice(1, 19).every((v) => v === ''), `blank order row: ${JSON.stringify(rows[2])}`);

  const spam = sheetRows(unzip(new Uint8Array(await (await get('/admin/orders.xlsx?status=spam', { DB: db }, studio)).arrayBuffer())));
  assert.deepEqual(spam.slice(1).map((r) => [r[0], r[1], r[19]]), [['Spam', 'http://spam.test', 'FOTHY-CO-SPAM']]);

  const none = sheetRows(unzip(new Uint8Array(await (await get('/admin/orders.xlsx?status=in-progress', { DB: db }, studio)).arrayBuffer())));
  assert.deepEqual(none, [HEADER], 'a filter with no orders downloads the header row only');
});

// Catches: no button on the page, or one that downloads every order instead of the shown filter.
test('the orders page has a Download to Excel button for the current filter', async () => {
  const { db, studio } = seed();
  for (const [path, href] of [
    ['/admin/orders', '/admin/orders.xlsx'], ['/admin/orders?status=spam', '/admin/orders.xlsx?status=spam'],
  ]) {
    const page = await (await get(path, { DB: db }, studio)).text();
    assert.match(page, new RegExp(`<a class="btn[^"]*" href="${href.replace(/[.?]/g, '\\$&')}" download>Download to Excel</a>`), `button on ${path}`);
  }
});
