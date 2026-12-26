/**
 * Hono context variables.  Used in middleware to pass data between layers.
 */
export type HonoVars = {
  csrf_token: string;
  csrf_skip: boolean;
  /** This response's CSP script nonce (lib/security-headers.ts), for any inline <script nonce>. */
  csp_nonce: string;
  cart_id: string;
  user_id?: number;
  /** The signed-in account's email, set with user_id from the session's users row. */
  user_email?: string;
  square_customer_id?: string;
};

/**
 * Worker environment bindings. Mirrors wrangler.jsonc.
 */
export interface Env {
  // Bindings
  DB: D1Database;
  CACHE: KVNamespace;
  SESSIONS: KVNamespace;
  ASSETS: Fetcher;
  /** Cloudflare version metadata: the running version's ID and upload time. */
  CF_VERSION_METADATA?: WorkerVersionMetadata;
  /** R2 bucket for custom order inspiration photos; unbound, the form sends names only. */
  ORDER_PHOTOS?: R2Bucket;

  // Vars
  SQUARE_API_BASE: string;
  SQUARE_VERSION: string;
  SQUARE_LOCATION_ID: string;
  /** Square's Connecticut sales tax (catalog TAX id) put on CT orders (src/lib/tax.ts); empty, no link is made. */
  SQUARE_CT_TAX_ID: string;
  SITE_ORIGIN: string;
  WEBHOOK_NOTIFICATION_URL: string;
  EMAIL_FROM: string;
  EMAIL_FROM_NAME: string;
  /** Cloudflare Turnstile widget site key; unset hides the widget. */
  TURNSTILE_SITE_KEY?: string;
  /** Comma-separated Square item IDs the website never shows or sells; unset hides none. */
  HIDDEN_ITEM_IDS?: string;
  /** Calendly booking page for the free consultation; empty or not https://calendly.com/, /consultation is not found. */
  CONSULTATION_URL?: string;

  // Secrets (set via `wrangler secret put`)
  SQUARE_ACCESS_TOKEN: string;
  SQUARE_WEBHOOK_SIGNATURE_KEY?: string;
  RESEND_API_KEY?: string;
  SESSION_HMAC_KEY?: string;
  /** Cloudflare Turnstile secret; unset skips the Siteverify check. */
  TURNSTILE_SECRET?: string;
  /** Pushover application token for studio phone alerts; unset (or no user key) sends none. */
  PUSHOVER_APP_TOKEN?: string;
  /** Pushover group key, or comma-separated user keys, the studio alerts go to. */
  PUSHOVER_USER_KEY?: string;
  /** Long-lived Instagram token (Instagram API with Instagram Login); unset, the Instagram sync does nothing. */
  INSTAGRAM_TOKEN?: string;
}

/** Square Catalog ITEM (subset we care about). */
export interface CatalogItem {
  id: string;
  name: string;
  description?: string;
  descriptionPlaintext?: string;
  imageIds: string[];
  variations: CatalogVariation[];
  categoryIds: string[];
  isArchived: boolean;
  presentAtLocationIds?: string[];
  updatedAt: string;
  ecomVisible: boolean;
}

export interface CatalogVariation {
  id: string;
  itemId: string;
  name: string;
  priceCents: number;
  currency: string;
  sku?: string;
  upc?: string;
  ordinal: number;
}

export interface CatalogCategory {
  id: string;
  name: string;
  isTopLevel: boolean;
  onlineVisible: boolean;
}

export interface CatalogImage {
  id: string;
  url: string;
  caption?: string;
}

export interface CatalogSnapshot {
  version: number;
  fetchedAt: number;
  items: CatalogItem[];
  categories: CatalogCategory[];
  imageById: Record<string, CatalogImage>;
}

/** Cart item stored in KV — only the trust-required minimum.
 * Prices/names are NEVER trusted from this; always re-resolved against Square Catalog. */
export interface CartItem {
  variation_id: string;
  qty: number;
  added_at: number;
}

export interface Cart {
  id: string;
  items: CartItem[];
  version: number;
  created_at: number;
  updated_at: number;
}

export interface HydratedCartLine {
  variation_id: string;
  qty: number;
  item_id: string;
  item_name: string;
  variation_name: string;
  unit_price_cents: number;
  currency: string;
  image_url: string | null;
  line_subtotal_cents: number;
  available: boolean;
  reason?: string; // if !available
}

export interface HydratedCart {
  id: string;
  version: number;
  lines: HydratedCartLine[];
  subtotal_cents: number;
  currency: string;
  any_unavailable: boolean;
}
