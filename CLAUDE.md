# FOHTY — From Our Hand To Yours
## Project Specification & Brand Guide
## This file is the single source of truth. Read it before every task.

---

## CRITICAL RULES

- **NEVER scope out, simplify, or skip features.** If a spec says build it, build it. If something is unclear, ask. Do not make assumptions or cut features to save time.
- **NEVER auto-promote to production.** Always use `wrangler versions upload` for preview, wait for approval, then `wrangler versions deploy` to promote.
- **NEVER use placeholder text that promises functionality.** If the site says "we will send you an email," it must actually send an email. No fake promises.
- **Test every interactive element** before reporting completion. Click every button, fill every form, verify every flow.

---

## BRAND IDENTITY

### Brand Name
From Our Hand To Yours (FOHTY)

### Tagline
Mix. Match. Make it uniquely yours.

### Sign-off (used everywhere)
"With love, From Our Hand To Yours"
- Playfair Display, italic
- NEVER use personal names (no Marina, no Liz)

### Brand Voice Rules
- "Fresh from our hand" — singular "hand" ALWAYS. Never "hands." Matches brand name.
- "your nail technician" or "our nail technician" — NEVER "Liz" by name
- "handcrafted" or "made by hand" — NEVER "painted"
- No em dashes anywhere on the site
- No star ratings or reviews (not real, don't display them)
- No size selectors on product pages (all sizes XS-XL included in every set)
- No shape selector grid on product pages (shape is per-product, displayed as text)

### Key Brand Phrases (use consistently)
- "Mix. Match. Make it uniquely yours." (tagline, appears in hero and footer)
- "Fresh from our hand" (CTA button, singular)
- "Made by hand, uniquely for you." (Our Story heading anchor)
- "Handcrafted by a Licensed Nail Technician" (trust line)
- "24 Nails. One Set. Multiple Looks." (differentiator)
- "Reusable & Built to Last." (differentiator)
- "Handcrafted by a Licensed Nail Tech." (differentiator)
- "More being made by hand soon." (end-of-grid placeholder)
- "Choose the set that is uniquely you." (shop page heading)
- "Two ways to get your unique set. Pick the path that fits you." (subscription experience section)

---

## COLORS

### Production Site Colors
- Primary sage: **#5C8B6E** (the true brand color)
- Dark sage: **#4a7a5c** (hover states, secondary accents)
- Deep sage: **#3d6b4f** (footer background, dark sections, gift section background)
- Sage faint: rgba(92,139,110,0.06) (selected card backgrounds)
- Cream: **#F5F0E8** (page backgrounds, input backgrounds)
- Heading text: **#2c4a38**
- Body text: **#5a7a68**
- Muted text: **#8aa898**
- Borders: **#b8d4c4**
- White: **#fefdfb** (card backgrounds)
- Error red: **#c0392b**

### Claude Design Environment
In Claude Design's rendering environment, the closest match to brand sage is **#96c8aa**. Use this value when working in Claude Design only. Production code uses #5C8B6E.

### Dark Background Text
All text on dark/sage backgrounds (footer, gift section, custom order hero) should be **#FFFFFF (white)** for maximum contrast. Do NOT use cream (#F5F0E8) on dark backgrounds — it looks washed out.

---

## FONTS

- **Headings:** Playfair Display (serif) — page titles, section headings, product names, card titles, prices, brand name
- **Body:** Jost (sans-serif) — body text, labels, buttons, navigation, inputs, descriptions, pills
- Import both from Google Fonts

---

## SITE STRUCTURE

### Navigation (top, every page)
Logo + "From Our Hand To Yours" | Our Story | Shop | Made For You, Monthly | Custom Order | Free Consultation (only while CONSULTATION_URL is an https://calendly.com/ address) | Search | Account | Bag

### Pages
1. **/** — Homepage
2. **/about** — Our Story
3. **/catalog** — Shop
4. **/product/[id]** — Product detail
5. **/subscriptions** — Made For You, Monthly (includes How It Works, pricing, experience choice, gift section, How to Apply, Shipping, Returns, Contact with anchor IDs)
6. **/custom-order** — Custom order form (4-step)
7. **/style-quiz** — Nail Tech's Pick style quiz
8. **/cart** — Shopping bag
9. **/login** — Account login
10. **/account** — Account dashboard (Orders, Subscriptions, Addresses, Settings tabs)
11. **/search** — Search results
12. **/consultation** — Free Consultation (button to the Calendly booking page; not found while CONSULTATION_URL is empty or not an https://calendly.com/ address)
13. **/petite-nails**: Petite Nails, the Petite sets (`itemSizeGroup` in src/lib/catalog.ts) in the Shop grid and order, with no filter rows and no Market Street note (src/routes/size-groups.tsx)
14. **/kids-nails**: Kids Nails, the Kids sets, as /petite-nails
15. **/admin/sets**: Ready sets, for the studio account only (everyone else gets the plain 404), linked beside Custom orders and Instagram posts: every set the site shows, in name order, with its photo, name and a "Ready to ship" On/Off button, a search box by name and the count of ready sets. Plain forms with CSRF, no JavaScript needed. Saved in `ready_sets` (src/lib/ready-sets.ts); a set with no row is made to order

### Footer (centered, single column, every page)
Background: #3d6b4f
1. Logo (48px) + "From Our Hand To Yours" — same line, centered
2. "Mix. Match. Make it uniquely yours." — italic
3. "Handcrafted by a Licensed Nail Technician"
4. Instagram + Facebook icons (live links, open new tab)
5. How to Apply • Shipping • Returns • Contact (anchor links to /subscriptions sections)
6. © 2026 From Our Hand To Yours LLC

### Social Links (must be LIVE)
- Instagram: https://www.instagram.com/fromourhandtoyours
- Facebook: http://facebook.com/Fromourhandtoyours

---

## PAGE SPECIFICATIONS

### Homepage (/)
- Hero: "Mix. Match. Make it uniquely yours." with "uniquely yours" in sage italic
- Differentiator strip below hero (single line of text)
- Six large choice links under it, in this order, each with a title, a small line and an arrow (two columns from 781px, one at 780px and below):
  1. "Fresh from our hand" / "Shop all our sets" to /catalog (filled deep sage, white text)
  2. "Create your own set for any occasion" / "Design it with us" to /custom-order
  3. "Made For You, Monthly" / "A new set in your mailbox, every month" to /subscriptions
  4. "Petite Nails" / "Sized for teens" to /petite-nails
  5. "Kids Nails" / "Sized for pre-teens" to /kids-nails
  6. "Get a free consultation" / "15 minutes by video" to the Calendly booking page (consultationUrl) in a new tab; left out while it gives no address
- No sets on the homepage: no product grid and no "More being made by hand soon." card (those stay on /catalog and /search)

### Our Story (/about)
- Label: "Our Story"
- Heading: "Two best friends. One shared passion. Made by hand, uniquely for you."
- Body copy (4 paragraphs about the brand, two best friends, licensed nail tech, 24 nails versatility)
- Body text color: #96c8aa
- No placeholder images
- CTA bottom: "Ready to find your set?" with "Shop Our Sets" + "Design a Custom Set" buttons

### Shop (/catalog)
- Heading: "Choose the set that is uniquely you.", with no subtext
- Three-row filter system:
  - Row 1 "Length:": All, Short, Medium, Long
  - Row 2 "Shape:": Almond, Coffin, Oval, Square, Holiday (Round, Squoval and Stiletto are hidden for now: `HIDDEN_FILTER_SHAPES` in `src/lib/catalog.ts`)
  - Row 3 "Size:": "Petite (teens)" and "Kids (pre-teens)", as `size=Petite` and `size=Kids` (`itemSizeGroup` in `src/lib/catalog.ts`). No All button: the active button's link removes the size filter. An unknown size value is ignored
  - The rows and the search text combine, and each row's links keep the other rows' values
- Active pill: sage background, white text
- Inactive pill: transparent, sage border and text
- Filters must be functional (filter by Square product tags/categories)
- Product grid with end-of-grid placeholder card
- Each set's card shows "Ready to ship" (switched on at /admin/sets) or "Made to order" under the price, small, in sage and Jost (`readyLabel` in src/lib/ready-sets.ts); the same on /search, category and size pages
- Note at the bottom, after the grid, with any filter (also when no sets match): heading "Shop with us in person", text "Find our press-on nails at Market Street Creatives, 100 Lawton Street, Torrington, Connecticut." with "Market Street Creatives" linking to https://marketstreetcreatives.ricoconsign.com/ in a new tab (rel noopener). Only on /catalog, not on category pages or /search
- NO old category pill bar (Almond, Coffin, Bridal, Holiday, Everyday): this was removed permanently

### Product Detail (/product/[id])
- Product images left, details right
- Category label, product name, price, description
- "Shape: [name]" text line
- "Want this design in a different shape? Design it custom." link to /custom-order
- Checkmark + size line: "Petite, for teens." on a Petite set, "Kids, for pre-teens." on a Kids set (`itemSizeGroup` in src/lib/catalog.ts), else "All sizes XS through XL included."
- Under the size line, small in sage and Jost: "Ready to ship" with "Ships in 2 to 3 business days." for a set switched on at /admin/sets, else "Made to order" with "Made by hand for you. Ships in 3 to 5 business days." (label in src/lib/ready-sets.ts, timing in src/lib/shipping-timing.ts). Gift cards, custom orders and monthly plans get no label; the product structured data does not change
- Quantity selector + "Add to Bag" button
- Expandable sections: How to Apply (7 steps, open by default; the last is "Repeat for all 10 fingers." then "Once applied, keep your hands out of water for at least 2 to 4 hours for best adhesion.", `WATER_WAIT` in src/lib/apply-guide.ts), How to Remove (6 steps, collapsed), Nail Care Tips (4 items, collapsed)
- NO star ratings, NO reviews, NO shape selector grid, NO size selector

### Made For You, Monthly (/subscriptions)
**Section order:**
1. How It Works (4 steps: Pick your plan, Choose your experience, We make it by hand, Fresh nails at your door)
2. Pricing ("A new set in your mailbox, every month.")
   - 3-month / 6-month toggle (must be functional, updates prices)
   - Classic card: $40/set 3-mo, $36/set 6-mo
   - Luxe card: $50/set 3-mo, $45/set 6-mo (badge: "Most Popular")
   - Choose Classic/Luxe buttons scroll to experience section
3. Experience choice ("Two ways to get your unique set")
   - "I Know What I Want" → /custom-order
   - "Nail Tech's Pick" → /style-quiz
   - NO duplicate choice screens — one decision point only
4. Gift section (dark #3d6b4f background)
   - "Gift a Set" (from $40) + "Gift a Subscription" (from $120)
   - Cards must be clickable, reveal forms with: Your Name, Recipient Name, Recipient Email, Delivery Date, Personal Message
   - Must connect to Square for payment and send actual emails
5. How to Apply Our Press-Ons (anchor: #how-to-apply) — 4 expandable steps; step 3 (Smooth & Secure) ends with "Once applied, keep your hands out of water for at least 2 to 4 hours for best adhesion." (`WATER_WAIT` in src/lib/apply-guide.ts)
6. Shipping (anchor: #shipping) — informational text only (Standard $5.99, Rush $14.99). Actual shipping selection happens at checkout.
7. Returns (anchor: #returns) — policy items
8. Contact (anchor: #contact) — form with Name, Email, Message, Submit

**Removed items (do not add back):**
- "Subscriptions are activating soon" text
- "How do you want your sets chosen?" standalone section (redundant with experience cards)
- Standalone Gift Card page (redirects to /subscriptions#gift)
- "Press On Club" name (replaced with "Made For You, Monthly")

### Custom Order (/custom-order)
- An account is required: a signed-out visitor is sent to sign in before the form starts, and the order is saved under the account. The email field is prefilled with the account's email and can be changed. The thanks page stays open to everyone.
- Hero banner: deep sage background, "From Our Hand To Yours" + tagline in white
- Three differentiator boxes (24 Nails, Reusable, Handcrafted)
- "Design Your Custom Set" heading + subtext
- Progress bar: You → Nails → Design → Finish
- 4-step form in white card:
  - Step 1 (You): First Name*, Last Name, Email*, Phone, State we ship to*. Name, email and state are required. The State box takes a code or full name, read with the state helper (src/lib/us-states.ts stateCode) on the page and the server, and a bad or missing one shows its inline error "Please enter your state, like CT or Connecticut." The 2-letter code is saved in the brief and shown in the studio email and on /admin/orders. The studio's Confirm form has the same State box, filled in from the brief; Confirm without a state is refused and makes no pay link and sends no email.
  - Step 2 (Nails): Shape pills (single-select), Length pills (single-select), "Do you know your nail sizes?" (see below), Quantity dropdown, Deadline date
  - Nail sizes question: pills "Send me all 24" (chosen at first, with the line "24 nails, XS through XL, so you can find your fit.") and "I know my sizes", which opens a box with a select per finger (Thumb, Pointer, Middle, Ring, Pinky; XS, S, M, L, XL), the checkbox "My left and right hands are different" (adds a Right hand row) and "We save these in your account for next time." An empty finger never blocks the order and any other size is dropped. Sizes given are kept on the order and on the account (users.nail_sizes); "Send me all 24" never clears them. When the account has saved sizes, this form and the style quiz open with "I know my sizes" chosen and those sizes filled in (the Right hand row shown when the hands differ). The studio email and /admin/orders show the sizes per finger ("not given" for an empty one) or "All 24"; customer emails never show sizes.
  - Step 3 (Design): Style pills (MULTI-select: Solid Color, French Tip, Ombre/Gradient, Glitter/Shimmer, Nail Art, Line Art, Foil, Crystals, Charms, Themed/Character, Other, Not Sure Yet), Finish pills (MULTI-select), Same design on all fingers (single-select with conditional finger builder)
    - Finger builder (only for "No, I want variety"): each finger shows its name, a nail filled with its color (an empty outline at first), a "Pick a color" link button ("Change color" once chosen) and a design-detail text box. The button opens the color picker pop-up (public/js/color-picker.js, math in public/js/color-math.js, no library): "Color for your <finger>", a hue and saturation wheel with a marker (drag or arrow keys), a nail preview with the `#RRGGBB` code, a "Lighter or darker" slider, 16 quick picks, a note that screens differ, and "Use on all fingers" / "Use this color". Close, Escape and the backdrop change nothing. The code goes in the finger's `color_<finger>` field; without JavaScript the buttons are not shown and the text boxes still work.
  - Step 4 (Final touches): Dream design textarea, Photo upload (made smaller in the browser, then attached to the studio's order email, up to 12 photos, 10MB each, 20MB in all), Submit
- Confirmation: checkmark, "You're All Set!", live Instagram link, sign-off
- Validation: inline red borders on empty required fields, error message below, NO scrolling to top, Steps 2-4 are preferences only (not required)

### Style Quiz (/style-quiz)
- An account is required: a signed-out visitor is sent to sign in before the quiz starts, and the order is saved under the account. The email field is prefilled with the account's email and can be changed. The thanks page stays open to everyone.
- 7 questions: Shape, Length, Nail sizes, Solid/Design (branches), Tone or Style, Placement (design only), Colors
- Nail sizes: its own screen right after Length, in the quiz's look, with the Custom Order form's question, words and choices ("Send me all 24" or "I know my sizes" with a size per finger). Both branches pass through it and the progress bar counts it; it never changes the tier or the price. The answer is kept in the quiz answers, sizes given are saved on the account like a custom order's, and the studio's paid brief shows the sizes per finger ("not given" for an empty one) or "All 24"; the customer's confirmation shows no sizes.
- Branching: Solid → Tone (bright/neutral) → Colors. Design → Style (simple/bold) → Placement (all/accent) → Colors
- Profile result with style name, spec tags, color palette, direction for nail tech
- Auto-assigns Classic or Luxe tier based on answers (solid/simple = Classic, bold = Luxe)
- Commitment selector (3-month or 6-month)
- Add to Cart → Cart with shipping selection → Checkout with contact/address/payment → Confirmation
- Fine print: Nail Tech's Pick sets are final sale, style profile is creative direction not a guarantee

---

## PRICING

### Products
- Individual sets: each set's price comes from the Square catalog (no fixed range)

### Subscriptions
| | Classic (3-mo) | Classic (6-mo) | Luxe (3-mo) | Luxe (6-mo) |
|---|---|---|---|---|
| Per set | $40 | $36 | $50 | $45 |
| Total billed | $120 | $216 | $150 | $270 |

### Shipping
- Standard: $5.99, delivered in 3 to 7 business days once shipped
- Rush: $14.99, ships in 1 to 2 business days, priority delivery
- All timing words come from src/lib/shipping-timing.ts (product page, bag, checkout, set thank-you email, /subscriptions, style quiz). The whole order ships together:
  - Every set in the bag Ready to ship (switched on at /admin/sets, one of each): Standard "Ships in 2 to 3 business days, then delivered in 3 to 7 business days." Rush "Ships in 1 to 2 business days, priority delivery."
  - Any set made to order (no ready_sets row, or a ready set with a quantity over 1): Standard "Ships in 3 to 5 business days, then delivered in 3 to 7 business days." Rush "We make yours first. Ships in 1 to 2 business days, priority delivery."
- A paid bag order switches off each Ready to ship set in it (one of each) at /admin/sets in one atomic step, once per order. A set another order took first is made to order for this one, and the buyer's thank-you uses the timing of what this order really took. A failed switch-off never fails the payment webhook. src/lib/paid-set-orders.ts
- Every paid bag order sends STUDIO_EMAIL one "New paid order: <first set name>" email (plus "and N more"): each set with its quantity and "READY: pull this set" or "MAKE this set", the shipping method, the ship-to name and address (or a note that it is missing), the buyer's email, the total and the Square order reference. A failed send fails the webhook, so Square retries it; the retry sends the buyer no second email
- Custom orders ship 3-5 business days after confirmed order
- No page or email says "1 to 2 business days" for a standard set, or "next business day"
- All orders receive tracking via email

### Gift Options
- Gift a Set: from $40
- Gift a Subscription: from $120

---

## POLICIES

### Returns
- Unopened, unused sets: returnable within 14 days, return shipping at customer's expense
- Custom orders: final sale, cannot be returned
- Nail Tech's Pick subscription sets: final sale
- Damaged/defective: contact with photos, free replacement
- Subscription changes/cancellations: before next billing cycle
- Blanket: "If you have any concerns about your order, please contact us right away and we will be happy to work something out."

### Tax
- Decided by the ship-to state we take (bag checkout address, style quiz address, custom order brief/Confirm state): Connecticut orders carry Square's "FOHTY" tax (`SQUARE_CT_TAX_ID` in wrangler.jsonc) on the whole order, shipping included; every other state pays no tax. Square's own tax rules are off (`auto_apply_taxes: false`). One helper: `orderTax` in src/lib/tax.ts
- With `SQUARE_CT_TAX_ID` empty or no known state, no payment link is made: the buyer gets the usual payment error and a log line is written
- The state used is kept with the order (`checkout_attempts.tax_state`, a custom order's brief `state`). When a paid order's Square shipping state is on the other side of CT from it, STUDIO_EMAIL gets one email (order reference, both states, "the tax may need a correction"); no refund or charge is made. src/lib/tax-state-email.ts
- Gift purchases carry no tax
- Pages still say "Tax: Calculated at checkout"
- Do NOT hardcode tax rates: the rate lives in Square only

---

## INTEGRATIONS

### Square
- Catalog API: pulls products, inventory, prices
- Checkout API: creates payment links for all purchases
- Subscriptions API: recurring billing for monthly plans
- Customers API: customer records, addresses
- All payments processed through Square — site never handles card data directly

### Email
- Every "we will send you" promise must actually send an email
- Login links, order confirmations, custom order confirmations, contact form submissions, gift card delivery — all must be live
- Store all form submissions in Cloudflare KV or D1 as backup

---

## DEPLOYMENT

- Hosting: Cloudflare Workers/Pages
- Repository: GitHub (connected to Cloudflare for auto-deploy)
- Workflow: `wrangler versions upload` → preview URL → approval → `wrangler versions deploy`
- NEVER auto-promote. Always wait for approval.
- Go-live, after approval and in this order:
  1. `npm run check:migrations` (exits non-zero while the live D1 has migrations to apply)
  2. If it lists pending migrations: `npm run migrate:remote`, then `npm run check:migrations` again until it exits zero
  3. `wrangler versions deploy`
- Lockdown (src/middleware/site-lock.ts; no deploy, takes effect within a minute):
  - Lock: `wrangler kv key put site:locked 1 --binding CACHE --remote`
  - Open: `wrangler kv key delete site:locked --binding CACHE --remote`- Domain: fromourhandtoyours.com (active in Cloudflare; .store deprecated)
- Preview domain: fothy.fromourhandtoyours-ct.workers.dev

---

## DO NOT LIST

These items were intentionally removed or excluded. Do not add them back:
- Star ratings or reviews on product pages
- Shape selector grid on product pages
- Size selector on product pages
- Old category pill bar (Almond, Coffin, Bridal, Holiday, Everyday) in nav
- "Press On Club" naming (replaced with "Made For You, Monthly")
- "Subscriptions are activating soon" text
- "How do you want your sets chosen?" standalone section
- Standalone Gift Card page (redirects to /subscriptions#gift)
- Personal names (Marina, Liz) anywhere on site
- "painted" or "painting" language
- "our hands" (plural) — always "our hand" (singular)
- Market Street Creatives reference on the website, except the approved note at the bottom of the Shop page
- Em dashes
- Hero placeholder image boxes on homepage (peach lace, linen, iris)
- TikTok icon (only Instagram + Facebook)
