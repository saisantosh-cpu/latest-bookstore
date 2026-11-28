# S LV BOOK CENTER — Established in 1997

React + Vite + Tailwind bookstore with an admin dashboard, live order
notifications, and phone-number order lookup, backed by Firebase Firestore.

## 🔒 Security hardening (latest update)

Order pricing, stock checks, and coupon validation now happen **entirely on
the server** (`/api/create-order.js`) using the Firebase Admin SDK — the
browser can no longer set or influence price, discount, tax, total, or
stock. Firestore/Storage rules were rewritten so books, orders, and coupons
are properly locked to verified admins at the database level, not just
hidden in the UI. **This means checkout now requires one new setup step**
(a Firebase Admin service account, section 3 below) and **local testing now
requires `vercel dev`, not plain `npm run dev`.** If a payment succeeds but
stock runs out in the exact same instant (two people buying the last
copy), the payment is never silently kept: a refund obligation is
recorded for you to refund manually (see **Manual refunds** below). A runnable test script
(`scripts/security-test.mjs`) exercises the real checkout endpoints,
including that race condition. See the full breakdown at the end of this
file.

**Since then, a second pass added:**
- **Rate limiting** on `create-order`, `get-order`, and `cancel-order`
  (`api/_lib/rateLimit.js`, Firestore-backed, IP-based, fails open if
  Firestore itself is unreachable so an infra hiccup never blocks checkout
  for everyone). The counters live in a `rate_limits` collection that
  `firestore.rules` blocks all direct client access to.
- **Security headers** (`vercel.json`): CSP, `X-Frame-Options`,
  `Strict-Transport-Security`, `Referrer-Policy`, `Permissions-Policy`. The
  CSP whitelists exactly the external hosts this app actually calls
  (Firebase, Cashfree checkout, Cloudinary, EmailJS, Google Fonts) — if you
  add a new external script/API later, you'll need to add its host here too
  or the browser will silently block it.
- **A Cashfree webhook** (`api/cashfree-webhook.js`) as a backstop for
  payments that succeed but never get confirmed because the customer's
  browser never calls back (closed tab, lost connection, crash). Optional
  but recommended before going live — see step 6 above.
- **Production no longer silently falls back to the (client-only, spoofable)
  mock login** if Firebase env vars are missing on a real deployment. It now
  shows a loud red banner and disables sign-in instead of quietly running
  insecure. Local `vite dev` without Firebase configured still works as
  before, unaffected.

## What's new in this version

- **Books load 24 at a time with pagination** ("Load More"), not the whole
  catalog at once — much lighter on Firestore reads as your catalog grows.
  Books are stored in Firestore (`store_books` collection), so admin
  changes show live to every customer. Since automatic seeding was removed
  (it was reading the entire collection just to check if it was empty), run
  `node scripts/seed-books.mjs` once to add starter books to a fresh
  project — see the script's own comments for setup.
- **Phone number is now required at checkout**, and orders are saved to
  Firestore (in addition to the browser's local "My Orders") so the admin can
  see them from any device.
- **Admin dashboard → Orders tab**: live list of every order, updates
  instantly (no refresh needed) when a customer checks out. A toast pops up
  in-app, and — once you click "Enable desktop alerts" — you'll also get a
  browser notification even if the Orders tab isn't focused.
- **Phone lookup**: type a phone number into the search box on the Orders tab
  to see every past order placed with that number.
- **Order status**: mark orders pending / confirmed / shipped / delivered /
  cancelled from a dropdown on each order.
- **Amazon-style cart button**: once a book is in the cart, its "Add to
  Cart" button becomes a quantity stepper (− / count / +) right on the book
  card, instead of staying stuck on "Add to Cart".
- **Cancel order**: customers can cancel their own order from Order History
  (only while it's still "pending" or "confirmed" — not after it ships).
  Order History now reads live from Firestore, same as the admin dashboard.
- **Order confirmation emails** to customers via EmailJS (optional — see
  setup below; the app works fine without it, emails are just skipped).
- **Bulk upload books via CSV** — Admin Dashboard → Books has a "Bulk Upload
  (CSV)" button plus a "Template" download so you know the exact column
  format. Note: CSV can only carry image *links* (URLs), not actual photo
  files — for real photos, add/edit that book afterward using the existing
  "upload from your device" option.
- **Guest checkout** — customers no longer need an account to buy something.
  Logged-in customers still get order history; guests get a printable
  invoice link right on the confirmation page instead.
- **Coupon codes at checkout, now admin-managed** — Admin Dashboard has a
  new "Coupons" tab to create, disable, and delete discount codes (code +
  percentage off). No more editing a code file — everything's live in
  Firestore. Comes with 3 starter codes (`FIRST10`, `WELCOME50`,
  `BOOKLOVER20`) the first time you connect a fresh Firebase project.
- **Printable invoice** for every order — a "Print Invoice" link on the
  confirmation page, Order History, and the admin Orders tab opens a clean,
  printable bill at `/invoice/<order id>`.
- **Stock now actually decreases** when an order is placed (and is restored
  if the order is cancelled) — previously the stock number was just
  decorative. This uses a Firestore transaction, so it stays correct even if
  two people order the same book at the same moment.
- **Admin can now set a book's stock quantity** in the Add/Edit Book form —
  this was missing before, so every new book defaulted to 0 stock.
- **Real login with working "Forgot password"** via Firebase Authentication —
  replaces the old hardcoded demo accounts. Anyone can sign up with their own
  email/password, and a real password-reset email works out of the box.
- **Cash on Delivery** is now a payment option at checkout, alongside real
  online payment.
- **Analytics page for admins** (Profile → View Analytics): revenue, total
  orders, books sold, average order value, orders by status, best-selling
  books, and a 14-day revenue chart. Cancelled orders are excluded from
  revenue/books-sold figures.
- **Admin can upload a cover image file directly** (JPG/PNG/WEBP/GIF, up to
  5MB) instead of only pasting a URL — stored in Firebase Storage. Pasting a
  URL still works too; it's "either/or," whichever is easier.
- **Real payment via Cashfree** (sandbox by default — fake money, real
  flow). Cash on Delivery works without it; online payment is refused until
  Cashfree is configured.

> ⚠️ If you set up Firestore rules before this update, **re-publish
> `firestore.rules`** — it now also covers the `store_books` collection.

## 1. Local setup

```bash
npm install
cp .env.example .env
```

## 2. Create a Firebase project (free tier is enough)

1. Go to https://console.firebase.google.com → **Add project** → follow the
   steps (you can leave Google Analytics off).
2. Once created, click the **`</>` (Web) icon** to register a web app. Give it
   any nickname.
3. Firebase will show you a `firebaseConfig` object — copy each value into
   your `.env` file:

   ```
   VITE_FIREBASE_API_KEY=AIzaSy...
   VITE_FIREBASE_AUTH_DOMAIN=your-project.firebaseapp.com
   VITE_FIREBASE_PROJECT_ID=your-project
   VITE_FIREBASE_STORAGE_BUCKET=your-project.appspot.com
   VITE_FIREBASE_MESSAGING_SENDER_ID=123456789
   VITE_FIREBASE_APP_ID=1:123456789:web:abcdef
   ```

4. In the Firebase console sidebar, go to **Build → Firestore Database →
   Create database**. Start in **production mode** (any region is fine).
5. Go to the **Rules** tab of Firestore, delete what's there, and paste in the
   contents of `firestore.rules` from this project. Click **Publish**.
6. Go to **Build → Authentication → Get started**. Under the **Sign-in
   method** tab, enable **Email/Password** (the first option in the list) and
   save. This is what powers real login, signup, and "Forgot password."
7. Run `npm run dev`. Go to `/login` → **New Account** → sign up with your
   own email and password (the old `admin@example.com` demo login no longer
   works now that real accounts are in place).
8. **To make your account an admin**: in the Firebase console, go to
   **Firestore Database → Data → users**, find the document with your email,
   click it, and change the `role` field from `user` to `admin`. Refresh the
   app (or log out and back in) — you'll now see the Admin Panel.

## 3. Set up the Firebase Admin SDK (REQUIRED — checkout will not work without this)

Since the security hardening pass, **all order creation, pricing, stock
checks, and coupon validation happen on the server**, not in the browser —
the server needs its own elevated credentials (separate from the public
`VITE_FIREBASE_*` keys) to do this. Without this step, adding to cart and
browsing still works, but checkout will show a clear error instead of
completing.

1. Firebase console → ⚙️ **Project Settings** → **Service accounts** tab.
2. Click **Generate new private key** → confirm → a `.json` file downloads.
   **Keep this file private — never commit it or share it.** It grants full
   admin access to your Firebase project.
3. Open that JSON file. Copy 3 values into `.env`:
   ```
   FIREBASE_ADMIN_PROJECT_ID=<the "project_id" value>
   FIREBASE_ADMIN_CLIENT_EMAIL=<the "client_email" value>
   FIREBASE_ADMIN_PRIVATE_KEY=<the "private_key" value, including the -----BEGIN/END----- lines>
   ```
   The private key contains real newlines in the JSON file — when pasted
   into a single `.env` line, that's fine as long as it stays inside quotes
   or the `\n` sequences remain intact (the app converts `\n` back to real
   newlines automatically).
4. Restart `npm run dev` (or `vercel dev`, see section 6 below) after saving `.env`.

> ⚠️ **Testing checkout locally now requires `vercel dev`, not plain
> `npm run dev`** — checkout calls serverless functions in `/api`, which
> plain Vite doesn't run. Browsing books/cart works fine either way; only
> completing a purchase needs `vercel dev` (see section 6 below) or an actual
> Vercel deployment.

## 4. Set up Firebase Storage (for uploading cover images)

This step is only needed if you want the "upload from your device" option
for book covers. If you're happy always pasting an image URL, skip this —
that keeps working with no setup at all.

1. In the Firebase console → **Build → Storage → Get started**.
2. Firebase will ask you to **upgrade to the Blaze (pay-as-you-go) plan** —
   this requires linking a billing card, since Google changed this rule in
   Feb 2026. You won't be charged unless you go far beyond the free quota
   (5GB storage / 1GB download per day is free either way).
3. Choose **production mode**, pick the same region as your Firestore
   database, and click **Done**.
4. Go to the **Rules** tab (under Storage, not Firestore's Rules tab — they're
   separate). Delete the default rules and paste in the contents of
   `storage.rules` from this project. Click **Publish**.
5. Restart `npm run dev`. In Admin Dashboard → Add/Edit Book, you'll now see
   an "Or upload from your device" button next to the image URL field.

If you'd rather not link a card at all, Cloudinary is a good free
alternative with no card required — set `CLOUDINARY_CLOUD_NAME`,
`CLOUDINARY_API_KEY`, and `CLOUDINARY_API_SECRET` (from cloudinary.com →
Console → **Settings → API Keys** — use a *signed* key/secret pair, not an
unsigned upload preset) in your environment. Uploads are signed
server-side by `api/upload-image.js`, which verifies the caller is a
signed-in admin before Cloudinary ever sees the request — see
`.env.example` for details. If neither Cloudinary nor Firebase Storage is
configured, the upload button is simply unavailable and pasting an image
URL keeps working.

## 5. (Optional) Set up order confirmation emails

1. Go to https://www.emailjs.com → sign up (free tier: 200 emails/month).
2. **Email Services** → Add New Service → connect Gmail (or any provider) →
   copy the **Service ID**.
3. **Email Templates** → Create New Template. Use these variables in the
   template body: `{{to_name}}`, `{{to_email}}`, `{{order_id}}`,
   `{{order_total}}`, `{{order_items}}`. Set the "To email" field to
   `{{to_email}}`. Copy the **Template ID**.
4. **Account** → **General** → copy your **Public Key**.
5. Add all three to `.env`:
   ```
   VITE_EMAILJS_SERVICE_ID=service_xxxxxxx
   VITE_EMAILJS_TEMPLATE_ID=template_xxxxxxx
   VITE_EMAILJS_PUBLIC_KEY=xxxxxxxxxxxxxxx
   ```
6. Restart `npm run dev` and place a test order — check the inbox of the
   email you used at checkout.

If you skip this section, checkout still works exactly the same — the app
just won't send an email.

**Contact form:** submissions now go through `/api/contact.js` (rate
limiting, validation, a honeypot field), which sends via EmailJS's REST
API on your `VITE_EMAILJS_CONTACT_TEMPLATE_ID` template — no extra setup
needed beyond the steps above. EmailJS rejects non-browser requests by
default; either turn on **Account → Security → Allow non-browser
requests** in your EmailJS dashboard, or set `EMAILJS_PRIVATE_KEY` (from
**Account → API Keys**) in your environment and it's used automatically.

## 6. Online payments — Cashfree (the only online gateway)

Online payment at checkout is **Cashfree only**; Cash on Delivery needs no
gateway. (Razorpay was retired — see "Razorpay retirement" at the end.) If
Cashfree is not configured, online checkout is refused with a clear error — there
is no demo / "free order" fallback.

**Setup (sandbox first)**

1. Create a Cashfree account → Payment Gateway → **Developers → API Keys**,
   and use the **Test** pair.
2. Add to `.env` and to Vercel's environment variables (server-only, no `VITE_`):
   ```
   CASHFREE_APP_ID=...
   CASHFREE_SECRET_KEY=...
   CASHFREE_ENV=sandbox
   APP_BASE_URL=https://<your-deployed-domain>
   CRON_SECRET=<a long random string>
   ```
   (`APP_BASE_URL` is used for the per-order webhook URL; `CRON_SECRET` protects
   the daily cleanup job — see below. Optional: `CASHFREE_WEBHOOK_TOLERANCE_SECONDS`,
   default 900.)
3. **Webhook**: Cashfree dashboard → **Developers → Webhooks** → add
   `https://<your-deployed-domain>/api/cashfree-webhook` (payment success /
   failed / user-dropped). Sandbox must reach a public https URL, so test on a
   Vercel preview deployment, not `localhost`. The signature is made with your
   `CASHFREE_SECRET_KEY` — there is no separate webhook secret.
4. Whitelist domain: Cashfree needs your site domain approved for live mode.

**How it works**: `create-order` creates a Cashfree order for the
server-computed total → browser opens Cashfree's modal → browser calls
`/api/verify-cashfree-payment` with **only the order id**; the server asks
Cashfree directly for the payment outcome (paid / pending / failed) →
stock + coupon are finalized in one atomic transaction (shared with the webhook).
`/api/cashfree-webhook` is the backstop if the tab is closed.

**Webhook hardening**: the signature is checked over the exact raw bytes, the
timestamp must be plausible, an event older than the tolerance window is
re-confirmed with Cashfree's API instead of being trusted, the amount and the
INR currency must match, redeliveries are de-duplicated, and only a *success*
event can move an order (pending → confirmed), so a late "failed" event can never
undo a payment. In production an unconfigured webhook answers 500 (visible in
Cashfree's dashboard) rather than a silent 200.

**Late and duplicate payments**: a payment that succeeds on an order the cron
already expired is recorded as a refund obligation (nothing is refunded
automatically; see **Manual refunds**). A second, different successful payment on an already
paid order is recorded on the order (`paymentIssues`) for an admin to refund
manually. Amount mismatches are recorded the same way.

**Daily cleanup (`api/cron-expire-orders.js`, Vercel cron 03:00 UTC)**: for each
unpaid order older than 2 hours it first asks Cashfree — paid orders are
confirmed, still-pending ones are left alone, unpaid ones are expired — then
purges old counters, rate-limit windows and webhook markers. Requires
`CRON_SECRET`; without it the endpoint refuses to run. Deploy the new composite
index in `firestore.indexes.json` (`firebase deploy --only firestore:indexes`) if
it is not already there.

**Sandbox test checklist (run before going live)**

| # | Scenario | Expected |
|---|----------|----------|
| 1 | Pay with Cashfree test card / UPI success | Order `confirmed`, stock down, coupon used once, confirmation screen |
| 2 | Use a Cashfree failure test card / failure UPI | Toast "not charged", order stays `pending_payment`, stock + coupon unchanged, can retry |
| 3 | Close the modal without paying | Same as #2 |
| 4 | Pending payment (UPI not approved yet) | "Still processing" message, no double charge; webhook confirms later |
| 5 | Pay, then close the tab before the page returns | Webhook confirms the order (`confirmedVia: webhook`) |
| 6 | Dashboard → Webhooks → resend the success event | 200, no second stock decrement |
| 7 | Buy the last copy in two browsers | Second payer: order `stock_conflict_needs_refund` + a refund record; stock never negative; nothing refunded automatically |
| 8 | Coupon with usage limit 1, two payers | Second payer: refund record created (manual refund) |
| 9 | Cancel a paid Cashfree order in My Orders | Order `cancelled`, stock restored, refund record `refund_requested` in Admin → Refunds (no Cashfree call) |

Automated coverage for all of the above (against a fake Cashfree API):
`npm run test:api` (cases `CF1`–`CF31` and the `K*` cron cases). These do **not** replace a real
sandbox run — they cannot check Cashfree's real responses, your dashboard
webhook config, or the live modal.


## 7. Deploy to Vercel

1. Push this project to a GitHub repo.
2. On https://vercel.com → **Add New → Project** → import that repo.
   Vercel auto-detects Vite; leave the build settings as default
   (`npm run build`, output directory `dist`).
3. Before deploying, open **Environment Variables** and add the same six
   `VITE_FIREBASE_*` keys from your `.env` file, PLUS the 3
   `FIREBASE_ADMIN_*` keys from section 3 (checkout will not work on the
   live site without these — this is not optional). If you set up EmailJS
   (step 5), add those 3 `VITE_EMAILJS_*` keys too. For
   payments (step 6), add `CASHFREE_APP_ID`, `CASHFREE_SECRET_KEY`,
   `CASHFREE_ENV`, `APP_BASE_URL` and `CRON_SECRET` as well — Vercel runs
   the `/api` functions automatically, no extra config needed.
4. Deploy. `vercel.json` in this project is already set up so React Router
   routes (like `/books/123`) work correctly on refresh/direct links.
5. Any time you change an environment variable on Vercel, redeploy for it to
   take effect.

## Notes / next steps worth knowing about

- **Admin authorization** is enforced via a `role` field on each user's
  Firestore document, checked server-side in every `/api` function and in
  the Firestore/Storage rules — not via Firebase Auth "custom claims". That
  would be the more scalable standard approach, but requires deploying
  separate Firebase Cloud Functions infrastructure this project doesn't
  have; the role-field approach is genuinely secure (unforgeable from the
  client, verified server-side) at this project's scale. Ask if you want
  custom claims built later.
- **Not yet done** (flagged honestly, not silently skipped): book catalog
  pagination (the whole catalog loads on first visit), image
  optimization/WebP conversion, and route-level code-splitting for heavier
  pages (Checkout, Admin Dashboard, Analytics). These are performance
  improvements, not security issues — worth doing as a follow-up, not
  bundled into the security pass.
- **Desktop notifications** only fire while the admin has the site open in a
  browser tab (even in the background) — there's no push notification when
  the browser itself is closed. Adding that would mean setting up Firebase
  Cloud Messaging with a service worker, which is a reasonable next step if
  you want it.
- **Refunds are manual.** The app never calls a refund API. See **Manual refunds** below.

## Manual refunds (Phase 4)
All refunds are issued by the administrator in the payment gateway's dashboard
(Cashfree for new orders; Razorpay only for historical orders) and *recorded* in
**Admin → Refunds**. The app tracks what is owed and what was done; it moves no money.

- A refund obligation is created automatically when a **paid online** order is
  cancelled, when a payment hits a stock/coupon conflict, or when a payment
  arrives for an expired order. COD and unpaid orders owe nothing.
  Cancelling restores stock and records the obligation in **one transaction**.
- Status flow: `refund_requested` → `refund_pending` → `refunded`
  (or `refund_failed`, which can be re-opened). `refunded` requires the gateway
  refund ID, the processing date, and a tick confirming you saw it processed in
  the gateway dashboard.
- You can also **Record a manual refund** (e.g. a partial refund). Amounts can
  never exceed what is still refundable; duplicates and re-used gateway refund
  IDs are rejected; every change is kept in an append-only history.
- Orders cancelled by the old code that still say `paid_refund_failed` show up
  in a red box on the Refunds tab until you record a refund for them.
- Deploy the updated `firestore.rules` (new `refunds` collection, admin-read only).

## Cash on Delivery security (admin-controlled)
- Admin -> **COD Settings**: COD on/off, require phone OTP, max COD order value, max COD orders/day (stored in Firestore `settings/cod`, enforced server-side in `api/create-order.js`).
- Setup: enable **Phone** sign-in in Firebase Auth; deploy `firestore.rules` + `firestore.indexes.json`; set the Vercel env var `CRON_SECRET`.
- `api/cron-expire-orders.js` (daily Vercel cron) cancels unpaid orders older than 2 hours and purges old COD counters.
- With OTP on, COD requires a signed-in account whose verified phone matches the order phone.

## CashFree retirement (what to know)
Razorpay code, endpoints, SDK, CSP hosts and env vars were removed. Things that
still reference it **on purpose**, for orders paid before the switch:
- invoices still show a Razorpay payment reference (`razorpayPaymentId`);
- cancelling such an order restocks it and records a refund obligation with
  gateway `razorpay`; you refund it from the Razorpay dashboard and record it in
  Admin → Refunds (keep that account until the last refundable order has
  settled). No Razorpay API is ever called;
- any Razorpay payment that was still in flight at the switch is no longer
  confirmed automatically — check the Razorpay dashboard for captured payments
  without a matching order and refund them.
Remove `VITE_RAZORPAY_KEY_ID`, `RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET` and
`RAZORPAY_WEBHOOK_SECRET` from Vercel, and the webhook from the Razorpay dashboard.
