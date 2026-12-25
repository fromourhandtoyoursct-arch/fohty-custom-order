/**
 * The "Do you know your nail sizes?" answer (#40): "Send me all 24", or a size per finger,
 * with a second row when the two hands differ. Saved in a custom order's brief as
 * `nailSizes` and, for a sizes answer, on the account (users.nail_sizes,
 * migrations/0013_nail_sizes.sql). Sizes are a preference: an empty finger never blocks an order.
 * The style quiz asks the same question and keeps the answer in its answers_json.
 */
import { html, raw } from 'hono/html';

/** The only sizes kept; anything else sent is dropped to an empty finger. */
export const NAIL_SIZES = ['XS', 'S', 'M', 'L', 'XL'] as const;
/** The fingers in the order the form, the saved JSON and the studio's line use. */
export const SIZE_FINGERS = [['thumb', 'Thumb'], ['pointer', 'Pointer'], ['middle', 'Middle'], ['ring', 'Ring'], ['pinky', 'Pinky']] as const;

/** Five sizes in SIZE_FINGERS order, '' for a finger not given; `right` is null when both hands match. */
export interface HandSizes { left: string[]; right: string[] | null }
export type NailSizesAnswer = 'all24' | HandSizes;

const size = (v: unknown): string => ((NAIL_SIZES as readonly unknown[]).includes(v) ? (v as string) : '');
const hand = (v: unknown): string[] | null => (Array.isArray(v) && v.length === SIZE_FINGERS.length ? v.map(size) : null);
const given = (h: string[] | null) => !!h && h.some(Boolean);

/**
 * The answer from the form's fields: null when the question was not answered,
 * 'all24' for "Send me all 24" or for "I know my sizes" with every finger empty.
 */
export function readSizesForm(get: (name: string) => string): NailSizesAnswer | null {
  const mode = get('nail_sizes');
  if (mode === 'all24') return 'all24';
  if (mode !== 'known') return null;
  const row = (side: string) => SIZE_FINGERS.map(([key]) => size(get(`size_${side}_${key}`)));
  const left = row('left');
  const right = get('sizes_differ') ? row('right') : null;
  return given(left) || given(right) ? { left, right } : 'all24';
}

/** A saved answer (a brief's `nailSizes` or a users.nail_sizes value, parsed) read back; null for anything else. */
export function readSizes(v: unknown): NailSizesAnswer | null {
  if (v === 'all24') return 'all24';
  if (!v || typeof v !== 'object' || Array.isArray(v)) return null;
  const raw = v as Record<string, unknown>;
  const left = hand(raw.left);
  if (!left) return null;
  const right = raw.right === null || raw.right === undefined ? null : hand(raw.right);
  return given(left) || given(right) ? { left, right } : 'all24';
}

/** The account's saved sizes (users.nail_sizes), or null when none are saved. */
export async function accountSizes(db: D1Database, userId: number): Promise<HandSizes | null> {
  const row = await db.prepare(`SELECT nail_sizes FROM users WHERE id = ?`).bind(userId).first<{ nail_sizes: string | null }>();
  const a = row?.nail_sizes ? readSizes(JSON.parse(row.nail_sizes)) : null;
  return a && a !== 'all24' ? a : null;
}

/** Saves a sizes answer on the account for next time; "Send me all 24" or no answer leaves the saved sizes as they are. */
export async function saveAccountSizes(db: D1Database, userId: number, a: NailSizesAnswer | null): Promise<void> {
  if (!a || a === 'all24') return;
  await db.prepare(`UPDATE users SET nail_sizes = ?, updated_at = unixepoch() WHERE id = ?`).bind(JSON.stringify(a), userId).run();
}

const attr = (on: boolean, name: string) => (on ? raw(` ${name}`) : '');

/**
 * The question's two answers as radios inside the page's own pill class (co-pill or sq-pill):
 * "I know my sizes" is chosen when the account has saved sizes, else "Send me all 24".
 */
export function sizePills(saved: HandSizes | null, pill: string) {
  return html`<label class="${pill}"><input type="radio" name="nail_sizes" value="all24"${attr(!saved, 'checked')} data-sz-mode><span>Send me all 24</span></label>
                    <label class="${pill}"><input type="radio" name="nail_sizes" value="known"${attr(!!saved, 'checked')} data-sz-mode><span>I know my sizes</span></label>`;
}

/** The studio's line: '' for no answer, "All 24", or each finger's size with "not given" for an empty one. */
export function sizesLine(v: unknown): string {
  const a = readSizes(v);
  if (!a) return '';
  if (a === 'all24') return 'All 24';
  const fingers = (h: string[]) => SIZE_FINGERS.map(([, label], i) => `${label} ${h[i] || 'not given'}`).join(', ');
  return a.right ? `Left hand: ${fingers(a.left)}; Right hand: ${fingers(a.right)}` : fingers(a.left);
}
