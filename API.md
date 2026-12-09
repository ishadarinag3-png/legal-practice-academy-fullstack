# API Reference — Phases 0–2 (merged tree)

Base URL (preview): `https://legal-practice-academy-preview.vercel.app`
Local: `http://localhost:3000` (or wherever the functions run).

**Conventions for every endpoint**

- JSON in, JSON out. `Content-Type: application/json`.
- Errors: `{ "error": "<code>", "message": "<human-readable>" }`.
- Every response carries: `X-Content-Type-Options: nosniff`,
  `Referrer-Policy: no-referrer`, `Cache-Control: no-store`.
- State-changing endpoints (POST/PUT/DELETE) reject a request whose
  `Origin` header is present and is not the site's own origin (`403
  bad_origin`). Same-origin browser calls always pass.
- Unknown request fields are rejected (`400 validation_error`).
- Authenticated endpoints (except public content) allow 100 req/min per
  user; the public content endpoints allow 60 req/min per IP; create-order
  allows 10 req/min per IP; verify allows 60 req/min per IP. Over the
  limit: `429 rate_limited` with a `Retry-After` header (seconds). The
  payment webhook is exempt from rate limiting by design (server-to-server;
  idempotency is its protection) and has no Origin check. `verify-email`,
  `reset-password`, `complete-setup`, `signout` and `me` have no rate limit
  by design (32 random bytes, single-use, short-lived tokens).
- Sessions: cookie `lpa_session`, `HttpOnly`, `Secure` (except localhost),
  `SameSite=Lax`, `Path=/`, 30-day sliding expiry, 90-day absolute cap.
- Amounts are integers in paise everywhere. No amount, price, role or
  unlock status is ever accepted from the client.

## Health

### `GET /api/health`

Auth: none. Always returns 200 (the point is to report DB state, not to fail).

Response:

```json
{ "ok": true, "db": "up" }
```

`db` is `"up"`, `"down"` or `"not-configured"` (no `DATABASE_URL`).

## Auth

### `POST /api/auth/signup`

Auth: none. Rate limit: 10/min per IP.

Request:

```json
{ "email": "student@example.com", "password": "at-least-8-chars", "displayName": "Test Student" }
```

`displayName` is optional. `email` is lower-cased and trimmed.

Success — `201`:

```json
{
  "user": { "id": "uuid", "email": "student@example.com", "displayName": "Test Student", "role": "user", "emailVerified": false },
  "emailSent": true,
  "message": "Account created. Please check your email to verify your address."
}
```

`emailSent` is `false` when Resend is not configured; the account is still
created (the owner must configure email — see RUNBOOK.md). The account works
for progress sync immediately; checkout stays blocked until verified (Phase 2).

Errors: `400 validation_error` (bad email, password < 8 chars, unknown
field — including `role` or `is_admin`, which are never accepted),
`409 email_exists` ("An account with this email already exists. Try signing
in."), `429 rate_limited`.

### `POST /api/auth/signin`

Auth: none. Body: `{ "email", "password" }`.

Success — `200`, sets the `lpa_session` cookie:

```json
{
  "user": { "id": "uuid", "email": "student@example.com", "displayName": "Test Student", "role": "user", "emailVerified": true },
  "unlocked": []
}
```

`unlocked` is the list of product slugs the user holds (e.g.
`["all-phases-2-20"]` after a Phase 2 purchase).

Errors: `401 invalid_credentials` ("Email or password is incorrect." —
the same message for an unknown email and a wrong password),
`423 locked` (5 failed sign-ins → locked 15 min; or 20 failures from one
IP in 15 min), `400 validation_error`.

### `POST /api/auth/signout`

Auth: session cookie (ignored if absent — signing out is idempotent).
Body (optional): `{ "everywhere": true }` deletes ALL sessions for the user.

Success — `200`, clears the cookie:

```json
{ "signedOut": true }
```

### `GET /api/auth/me`

Auth: session cookie.

Success — `200`:

```json
{
  "user": { "id": "uuid", "email": "student@example.com", "displayName": "Test Student", "role": "user", "emailVerified": true },
  "unlocked": []
}
```

Errors: `401 unauthorized` (no/invalid/expired session).

### `GET /api/auth/verify-email?token=<hex>`

Auth: none. Single-use token, 24-hour expiry.

Success — `200`:

```json
{ "verified": true, "message": "Your email address is verified. You can now sign in." }
```

Errors: `400 invalid_token` (expired, already used, or unknown token).

The verification **email links to the `/verify-email` page**
(`verify-email.html`), which calls this endpoint and shows the result in
plain language (verified / link did not work / no link / could not reach
the server). This endpoint itself still works directly — an old mailed
link that points at the API still verifies — it is just no longer what
the email links to. (Phase 3, Worker C — closes nit N2 / the
"email-verify needs a real page" gap.)

### `POST /api/auth/forgot-password`

Auth: none. Rate limit: 10/min per IP. Body: `{ "email" }`.

Success — `200`, **always the same answer** whether or not the account exists:

```json
{ "message": "If an account exists for that email, a password-reset link has been sent." }
```

When the account exists, a reset email is sent (1-hour, single-use token).
When it does not, nothing is sent and nothing is revealed.

Errors: `400 validation_error`.

### `POST /api/auth/reset-password`

Auth: none. Body: `{ "token", "password" }` (new password, min 8 chars).

Success — `200`:

```json
{ "reset": true, "message": "Your password has been changed. Please sign in with your new password." }
```

After a reset, **all sessions for the user are deleted** — the person who
reset the password must sign in again with the new password.

Errors: `400 invalid_token` (expired, already used, or unknown),
`400 validation_error`.

### `POST /api/auth/complete-setup`

First-owner setup only. Body: `{ "token", "password", "displayName?" }`.
The token comes from `scripts/seed.mjs` (24 h, single-use) and only works
for an account with role `owner` and no password set yet.

Success — `200`:

```json
{ "setup": true, "message": "Owner account is ready. Please sign in with your new password." }
```

The account is marked email-verified at the same time.

Errors: `400 invalid_token`, `400 validation_error`.

## My data (`/api/me/*`)

All require a session cookie. All apply the 100 req/min per-user limit.

### `GET /api/me/entitlements`

Success — `200`:

```json
{ "unlocked": ["all-phases-2-20"], "emailVerified": true }
```

Errors: `401 unauthorized`.

### `GET /api/me/progress`

Success — `200`:

```json
{
  "completedChapters": [1, 2, 3],
  "studySecondsByDay": { "2026-12-09": 900 }
}
```

### `PUT /api/me/progress`

Merges the browser's state into the server's (ARCHITECTURE.md §7.4).
**Completed chapters = union**: a PUT only ever ADDS chapters, it never
removes one the server already knows. **Study seconds are a delta**: send
the seconds studied SINCE THE LAST SYNC, and the server adds them to
today's total.

Request:

```json
{ "completedChapters": [3, 4], "studySeconds": 300, "lastChapter": 4 }
```

All fields optional; `completedChapters` defaults to `[]`.
`studySeconds` is 0–86400. `lastChapter` is accepted and ignored for now
(kept for the Phase 3 client).

Success — `200`: `{ "completedChapters": [1, 2, 3, 4] }` (the merged list).

Errors: `401 unauthorized`, `400 validation_error` (chapter outside 1–200,
negative seconds, unknown field).

### `GET /api/me/bookmarks`

Success — `200`:

```json
{ "bookmarks": [{ "chapterNo": 5, "sectionId": "c5-3", "createdAt": "2026-12-09T12:00:00.000Z" }] }
```

### `POST /api/me/bookmarks`

Request: `{ "chapterNo": 5, "sectionId": "c5-3" }`.
Success — `201`: `{ "bookmarked": true, "chapterNo": 5, "sectionId": "c5-3" }`.
Adding the same bookmark twice is harmless (one row).
`sectionId` is `null` for a chapter-level bookmark ("Bookmark chapter");
see "Progress sync (Phase 3)" — migration 004.

Errors: `401 unauthorized`, `400 validation_error`.

### `DELETE /api/me/bookmarks`

Request: `{ "chapterNo": 5, "sectionId": "c5-3" }` (`sectionId: null`
deletes a chapter-level bookmark).
Success — `200`: `{ "bookmarked": false, "chapterNo": 5, "sectionId": "c5-3" }`.

### `GET /api/me/notes`

Success — `200`:

```json
{ "notes": [{ "chapterNo": 7, "body": "S. 9 CPC — remember this.", "updatedAt": "2026-12-09T12:00:00.000Z" }] }
```

One note per chapter per user.

### `PUT /api/me/notes`

Request: `{ "chapterNo": 7, "body": "…" }` (max 20,000 chars).
Success — `200`: `{ "chapterNo": 7, "body": "…", "updatedAt": "…" }`.
An empty/blank body **deletes** the note for that chapter:
`200 { "chapterNo": 7, "body": "", "deleted": true }`.

Errors: `401 unauthorized`, `400 validation_error`.

## Progress sync (Phase 3)

When the learner is **signed in**, the browser (`assets/sync.js`)
syncs progress, bookmarks and notes to the `/api/me/*` endpoints above.
When signed out, everything stays local-only — no network calls, no
prompts, no forced sign-in. The local copy is always kept as the offline
cache; the 8 localStorage keys are never renamed
(`lpa-phase1-preview-v132`, `lpa-civil-study-v1`, `lpa-phase03-checks`,
`lpa-theme`, `lpa-font-size`, `lpa-bookmarks`, `lpa-notes`,
`lpa-recent-visits`). One new key holds the sync bookkeeping:
`lpa-sync-state-v1` = `{ migrated, lastSyncedAt, sent: { day, seconds } }`.

**Merge rule (ARCHITECTURE.md §7.4).** On sign-in the client FIRST
fetches the server state, then merges — never overwrites:
- Completed chapters = **union** of server and browser lists. A PUT
  only ever adds chapters.
- Study seconds = **per-day totals**; the client sends SECONDS STUDIED
  SINCE ITS LAST SYNC (a delta, tracked in `lpa-sync-state-v1`) and the
  server adds them to today's total. Only today's seconds can upload —
  the endpoint credits today only, so past-day totals merge into the
  local display and are never sent.
- Bookmarks = **union by (chapter, section)**. `sectionId` is `null`
  for a chapter-level bookmark ("Bookmark chapter") — migration 004
  made `bookmarks.section_id` nullable with a unique index using
  `NULLS NOT DISTINCT`, so one user has at most one chapter-level
  bookmark per chapter.
- Notes = the copy with the **later `updatedAt` wins per chapter**
  (an exact tie goes to the server, deterministically).

**Migration (first sign-in after Phase 3).** The first sync uploads the
learner's existing browser-saved progress. It cannot wipe saved
progress: the merge is a union, so local chapters, bookmarks and notes
survive even when the server list is empty (proven by
`test/sync-merge.test.mjs` "migration no-wipe" and
`test/sync-engine.test.mjs` "migration no-wipe end-to-end").

**Offline / failed sync.** A failed sync is retried with exponential
backoff (1 s, 2 s, 4 s, 8 s, 16 s, capped at 30 s; 5 attempts total),
then waits for the next trigger (a local change, coming back online, or
the next sign-in). The local copy is always kept, and the already-sent
study seconds are recorded the moment the progress PUT lands, so a
retry never sends the same delta twice. The learner sees plain language
in the footer (`#lpa-sync-status`): "Saved on this device", "Saving to
your account…", "Saved to your account", "Sync failed — will retry,
nothing lost".

**Known limits (stated, not hidden).**
- Un-marking a chapter complete, or deleting a bookmark/note locally,
  does not propagate to the server (union merge); the next sync re-adds
  the server copy locally.
- If a progress PUT is applied by the server but its response is lost on
  the network, the retry sends the same delta once more. The Phase 1
  API has no idempotency key for study seconds.
- Chapter 21–40 notes boxes still say "saved only in this browser"
  until a content re-import (`content-source/` is the byte-identical
  import source and is not edited for wording).
- Sync has not been tested against a deployed server (no live
  deployment exists yet).

## Content

### `GET /api/content/index`

Auth: none. Rate limit: 60/min per IP. Chapter metadata for all 200
chapters — no lesson text, so no entitlement check. The index
**synthesises** all 200 rows: chapters 1–40 come from the `chapters`
table when imported, chapters 41–200 from the roadmap titles; it never
carries `content_html` and has no `imported` flag.

Success — `200`:

```json
{
  "chapters": [
    { "chapter_no": 1, "phase_no": 1, "title": "Nature and Scope of Civil Law", "status": "live", "section_count": 26, "mcq_count": 20, "word_count": 12345, "requires_unlock": false },
    { "chapter_no": 41, "phase_no": 5, "title": "Section 9 CPC — jurisdiction of Civil Courts", "status": "not-available", "section_count": 0, "mcq_count": 0, "word_count": 0, "requires_unlock": true }
  ]
}
```

All field names are snake_case. `status` is `live`, `draft` or
`not-available`.

### `GET /api/content/chapter/:n`

Auth: none for ch. 1–20; session (+ unlock) for ch. 21–200.
Rate limit: 60/min per IP. All field names are snake_case. This is the
ONLY chapter route in the merged tree (the Phase 1 `api/content/[n].js`
route was deleted; review §2 C-1).

- **Chapters 1–20** (Phase 1, free): anyone. Metadata only — the API
  never serves lesson text for these chapters; the static files serve
  them. Success — `200`:

  ```json
  {
    "chapter_no": 1, "phase_no": 1, "title": "Nature and Scope of Civil Law",
    "status": "live", "source": "static",
    "section_count": 26, "mcq_count": 20, "word_count": 12345,
    "content_html": null,
    "content_sha256": null
  }
  ```

- **Chapters 21–40**: the caller must be signed in AND hold the
  `all-phases-2-20` unlock.
  - Not signed in: `401 unauthorized`, no content bytes.
  - Signed in, no unlock: `403 locked`, no content bytes.
  - Signed in with unlock, content imported: `200` as above with
    `"source": "database"` and the full `content_html` + `content_sha256`.
  - Signed in with unlock, content NOT yet imported:
    `503 content_not_imported` — "its text has not been moved to the
    server yet".
- **Chapters 41–200**: `404 not_available` — "This chapter has not been
  written yet." (Even for unlocked users. The UI must say so honestly.)
- Invalid `n` (not an integer, or outside 1–200): `400 validation_error`.

### `GET /api/content/phase/:n` (Phase 3, Worker C)

Auth: none. Rate limit: 60/min per IP. Phase front matter — metadata
ONLY, exactly like the index: no lesson text, so no entitlement check.
A locked phase answers 200 with metadata; the chapter list carries
titles/status/counts but never `content_html`.

Success — `200`:

```json
{
  "phase_no": 3,
  "title_en": "Identification of substantive legal rights",
  "title_pa": "ਕਾਨੂੰਨੀ ਹੱਕਾਂ ਦੀ ਪਛਾਣ",
  "chapter_from": 21, "chapter_to": 30,
  "status": "live",
  "free": false, "requires_unlock": true,
  "section_count": 251, "mcq_count": 100, "word_count": 51400,
  "chapters": [
    { "chapter_no": 21, "title": "Contractual Rights", "status": "live", "section_count": 25, "mcq_count": 10, "word_count": 6414, "requires_unlock": true }
  ]
}
```

- `title_en` is verbatim from the syllabus roadmap; `title_pa` is the
  Punjabi phase title **as stored** — it exists only for phases 2–4 and
  is `null` for phases 1 and 5–20 (no Punjabi phase title is stored for
  them anywhere; this API never invents translations).
- `status` is `live` (all 10 chapters live), `not-available` (none live)
  or `partial` (some live — e.g. mid-import).
- `free` is `true` only for Phase 1; `requires_unlock` is `true` for
  phases 2–20 (the ₹999 `all-phases-2-20` product). Note the honest
  nuance: chapters 11–20 (Phase 2) are still in the public static files
  (paywall enforced by the API, not by removing public files yet — see
  README "OWNER DECISIONS O1–O5" O3), so Phase 2's `requires_unlock: true`
  states the product rule, not what the static files do today.
- `section_count` / `mcq_count` / `word_count` are totals over the
  chapters that have counts; when **no** chapter in the phase has counts
  yet the total is `null` (unknown, not zero). After the import,
  outline-only phases report `0`.
- The Phase 3 front-matter block (title pages / illustrations / chapter
  navigator) is **not** served here: it is locked content
  (`docs/CONTRACT-NOTES.md` D-1) and stays unpublished until a
  phase-level content endpoint for unlocked users exists.

Errors: `400 validation_error` — invalid `n` (not an integer, or outside
1–20), or an unknown query field (params are validated with zod
`.strict()`).

## Payments (Razorpay TEST mode only)

The price is read from the `products` table (99,900 paise = ₹999 for
`all-phases-2-20`); the browser sends no amount and no amount in a request
body is ever read. All three endpoints require all three Razorpay secrets
(`RAZORPAY_KEY_ID`, `RAZORPAY_KEY_SECRET`, `RAZORPAY_WEBHOOK_SECRET`) to
be set — non-payment endpoints never import the payment config at module
load (nit N15).

### `POST /api/payments/create-order`

Auth: session. The buyer's email must be verified. Rate limit: 10/min per
IP (before auth) + 100/min per user (after auth).

Success — `201`:

```json
{ "order_id": "order_ABC123", "amount": 99900, "currency": "INR", "key_id": "rzp_test_…", "receipt": "<order uuid>", "product": "all-phases-2-20" }
```

Errors: `401 unauthorized`, `403 email_not_verified` (verify the email
first), `409 already_unlocked`, `500 product_unavailable`.

### `POST /api/payments/verify`

Auth: session. The browser forwards Razorpay Checkout's answer; the
server checks it. Rate limit: 60/min per IP. Checks, in order: order
exists → order belongs to this user → **HMAC signature verified FIRST**
(then the already-paid idempotent answer) → payment really captured at
Razorpay → captured amount equals the order amount. Only then is the
payment recorded and the unlock granted (one transaction; replays are
no-ops). A receipt email is sent best-effort.

Request (snake_case, `.strict()`):

```json
{ "razorpay_order_id": "order_ABC123", "razorpay_payment_id": "pay_XYZ789", "razorpay_signature": "<hex>" }
```

Success — `200`: `{ "ok": true, "unlocked": ["all-phases-2-20"], "order_id": "…", "payment_id": "…" }`.

Errors: `400 invalid_signature`, `400 payment_not_captured`,
`400 amount_mismatch`, `400 validation_error`, `403 order_not_yours`,
`404 order_not_found`, `502 payment_lookup_failed` (Razorpay could not be
reached — the webhook can still unlock the buyer).

### `POST /api/payments/webhook`

Auth: `X-Razorpay-Signature` HMAC-SHA256 over the RAW request body,
keyed with the webhook secret. No session, no rate limit, no Origin check
(server-to-server; idempotency is the protection). This is the source of
truth for payments.

- `payment.captured` → record payment + unlock in one transaction;
  replays answer 200 and change nothing. Success — `200`:
  `{ "ok": true, "processed": "payment.captured", "paymentCreated": true, "unlockCreated": true }`.
- `payment.failed` → mark the order `failed`. `200`.
- `refund.processed` → mark the payment + order `refunded`, revoke the
  unlock. `200`.
- Any other event (incl. `order.paid`) → `200`, ignored.
- Unknown order / amount mismatch → `200`, ignored (audited).

Errors: `401 missing_signature`, `401 invalid_signature`,
`400 invalid_json`, `400 unreadable_body`, `405 method_not_allowed`.

## Admin (Phase 3, Worker A)

Every endpoint below requires a session cookie and a role read from the
database (never from the client). `401 unauthorized` when not signed in,
`403 insufficient_role` when the role is too low. All apply the 100
req/min per-user limit. Reads are not audit-logged; every state-changing
action writes an `audit_log` row naming its actor.

### `GET /api/admin/users`

Owner and admin. List/search/paginate users. Query: `page` (default 1),
`limit` (default 20, max 100), `q` (matches email or display name).

Success — `200`:

```json
{
  "users": [
    { "id": "uuid", "email": "student@example.com", "displayName": "Test Student", "role": "user", "emailVerified": true, "createdAt": "2026-12-09T12:00:00.000Z", "entitlements": ["all-phases-2-20"] }
  ],
  "page": 1, "limit": 20, "total": 3
}
```

Errors: `401 unauthorized`, `403 insufficient_role`,
`400 validation_error` (bad page/limit).

### `GET /api/admin/users/:id`

Owner and admin. Detail: user + active entitlements (with granted date
and granted-by) + payments + progress summary.

Success — `200`:

```json
{
  "user": { "id": "uuid", "email": "student@example.com", "displayName": "Test Student", "role": "user", "emailVerified": true, "createdAt": "…", "lastSignInAt": "…" },
  "entitlements": [{ "slug": "all-phases-2-20", "grantedAt": "…", "grantedBy": "payment" }],
  "payments": [{ "id": "uuid", "razorpay_payment_id": "pay_…", "amount_paise": 99900, "method": "upi", "status": "captured", "created_at": "…", "order_id": "uuid", "razorpay_order_id": "order_…" }],
  "progress": { "completedChapters": [1, 2], "completedCount": 2 }
}
```

Errors: `401 unauthorized`, `403 insufficient_role`, `404 not_found`,
`400 validation_error` (id is not a UUID).

### `POST /api/admin/users/:id/role`

**Owner only.** Change a user's role. Body (`.strict()`):
`{ "role": "user" | "admin" | "owner" }`.

Two refusals, in this order: demoting the last owner in the table is
`403 last_owner`; changing your own role is `403 cannot_change_own_role`.
Audit-logged as `admin.role_changed` (`detail: { from, to }`).

Success — `200`: `{ "user": { "id": "uuid", "email": "…", "displayName": "…", "role": "admin", "emailVerified": true, "createdAt": "…" } }`.

Errors: `401 unauthorized`, `403 insufficient_role` (non-owner),
`403 last_owner`, `403 cannot_change_own_role`, `404 not_found`,
`400 validation_error` (bad role value, unknown field).

### `POST /api/admin/entitlements/grant`

Owner and admin. Grant a phase unlock manually (the manual fallback for
exceptional cases, e.g. a buyer who paid outside Razorpay). Body
(`.strict()`): `{ "userId": "uuid", "productSlug?": "all-phases-2-20", "reason?": "…" }`.
Recorded with `granted_by: 'admin'` and audit-logged as
`admin.entitlement_granted`.

Success — `200`: `{ "granted": true, "userId": "uuid", "product": "all-phases-2-20" }`.

Errors: `401 unauthorized`, `403 insufficient_role`, `404 not_found`
(no such user or product), `409 already_unlocked`,
`400 validation_error`.

### `POST /api/admin/entitlements/revoke`

Owner and admin. Revoke a phase unlock. Body (`.strict()`):
`{ "userId": "uuid", "productSlug?": "all-phases-2-20", "reason?": "…" }`.
Revoking sets `revoked_at` / `revoked_reason` on the unlock row ONLY —
**payment records are never deleted or altered**; only the entitlement
changes. A re-grant afterwards works (a new active unlock row). No active
unlock is `404 not_found`. Audit-logged as `admin.entitlement_revoked`.

Success — `200`: `{ "revoked": true, "userId": "uuid", "product": "all-phases-2-20" }`.

Errors: `401 unauthorized`, `403 insufficient_role`, `404 not_found`,
`400 validation_error`.

### `GET /api/admin/payments`

Owner and admin. List payments, newest first, with the buyer's email and
the Razorpay order/payment references. Query: `page`, `limit`,
`status` (`captured` | `failed` | `refunded`). The admin GUI shows
payment status; it does not move money — refunds stay manual, from the
Razorpay dashboard.

Success — `200`:

```json
{
  "payments": [
    { "id": "uuid", "user_id": "uuid", "email": "buyer@example.in", "razorpay_order_id": "order_…", "razorpay_payment_id": "pay_…", "amount_paise": 99900, "method": "upi", "status": "captured", "created_at": "…" }
  ],
  "page": 1, "limit": 20, "total": 1
}
```

Errors: `401 unauthorized`, `403 insufficient_role`,
`400 validation_error` (bad status).

### `GET /api/admin/products` and `PUT /api/admin/products`

GET: owner and admin. PUT: **owner only**. View/change the unlock price.

GET success — `200`:

```json
{ "products": [{ "id": "uuid", "slug": "all-phases-2-20", "name": "All Phases 2–20", "price_paise": 99900, "currency": "INR", "description": "", "active": true }] }
```

PUT body (`.strict()`): `{ "pricePaise": 149900, "slug?": "all-phases-2-20" }`.
`pricePaise` is an integer in paise, ₹1 (100) to ₹1,00,000 (10,000,000).
**A price change applies to NEW orders only and never retroactively
changes past payments**: orders and payments store `amount_paise` when
they are created; this endpoint updates only the `products` row, and the
next `create-order` reads the new price from the table. Audit-logged as
`admin.price_changed` (`detail: { from_paise, to_paise }`).

PUT success — `200`: `{ "product": { … "price_paise": 149900 … } }`.

Errors: `401 unauthorized`, `403 insufficient_role` (PUT as non-owner),
`404 not_found` (no such product), `400 validation_error` (zero/negative/
fractional price, out of bounds, unknown field).

### `GET /api/admin/content`

Owner and admin. Phases/chapters overview (counts, what is free, what is
locked, what is not yet written). **READ-ONLY in Phase 3 — content
editing is not in scope**; lesson text changes stay a reviewed git
change. Rows missing from the `chapters` table are synthesised honestly,
exactly like `GET /api/content/index`.

Success — `200`:

```json
{
  "totals": { "chapters": 200, "free": 20, "locked": 20, "notAvailable": 160, "draft": 0, "sections": 1031, "mcqs": 578 },
  "phases": [{ "phase_no": 1, "chapters": 10, "free": 10, "locked": 0, "notAvailable": 0, "draft": 0, "sections": 260, "mcqs": 200 }]
}
```

Errors: `401 unauthorized`, `403 insufficient_role`. Other methods: `405`.

### `GET /api/admin/audit`

Owner and admin. List audit-log entries, newest first, paginated.
Query: `page`, `limit`, `action` (e.g. `admin.role_changed`),
`actor` (a user UUID). The log is append-only; listing it is not itself
audit-logged.

Success — `200`:

```json
{
  "entries": [
    { "id": "uuid", "actor_user_id": "uuid", "action": "admin.role_changed", "target_type": "user", "target_id": "uuid", "detail": { "from": "user", "to": "admin" }, "created_at": "…" }
  ],
  "page": 1, "limit": 20, "total": 2
}
```

Errors: `401 unauthorized`, `403 insufficient_role`,
`400 validation_error` (bad actor UUID).

### `GET /api/admin/backup` (Vercel Cron) and `POST /api/admin/backup` (owner)

Triggers the daily logical backup on demand. Auth: **owner role only**
(POST), OR a Vercel Cron call carrying `Authorization: Bearer
<CRON_SECRET>` (GET — Vercel Cron invokes its path with GET; the old
POST-only handler answered the daily cron with 405, review B3). A GET
without the cron secret is 401; any other method is 405.

Success — `200`:

```json
{
  "backup": {
    "exportedAt": "2026-12-09T14:35:00.152Z",
    "rowCounts": { "users": 0, "products": 1, "chapters": 200 },
    "fileName": "lpa-backup-2026-12-09T14-35-00-152Z.json.gz",
    "url": "https://…",
    "stored": "vercel-blob"
  }
}
```

The backup uploads to Vercel Blob via the `@vercel/blob` SDK. Without
`BLOB_READ_WRITE_TOKEN` the backup **fails loudly (500)** — there is no
local-file fallback and nothing is written to function disk.

Errors: `401 unauthorized`, `403 forbidden` (non-owner), `405` (wrong method).

## Error codes (complete list)

| Status | Code | Meaning |
|---|---|---|
| 400 | `validation_error` | Bad input (zod): bad email, short password, chapter outside 1–200, unknown field, bad token shape |
| 400 | `invalid_token` | Verification/reset/setup token expired, used, or unknown |
| 401 | `unauthorized` | No/invalid/expired session |
| 401 | `invalid_credentials` | Email or password is incorrect (generic on purpose) |
| 403 | `last_owner` | Refusing to demote the last owner (role change) |
| 403 | `cannot_change_own_role` | Nobody changes their own role |
| 403 | `forbidden` | Not allowed (generic) |
| 403 | `bad_origin` | Request Origin is not the site's own origin |
| 403 | `locked` | Chapter is locked — sign in + unlock required (no content bytes) |
| 403 | `insufficient_role` | The action needs a higher role |
| 404 | `not_found` | Unknown route |
| 404 | `not_available` | Chapter not yet written (41–200) |
| 405 | `method_not_allowed` | Wrong HTTP method for the endpoint |
| 409 | `email_exists` | An account with this email already exists |
| 423 | `locked` | Account/IP locked after too many failed sign-ins (15 min) |
| 429 | `rate_limited` | Too many requests (`Retry-After` header, seconds) |
| 400 | `invalid_signature` | Payment/webhook signature did not verify (no unlock granted) |
| 400 | `payment_not_captured` | The payment was not captured at Razorpay (no unlock granted) |
| 400 | `amount_mismatch` | The captured amount does not match the order amount |
| 400 | `invalid_json` | Webhook body is not valid JSON |
| 400 | `unreadable_body` | Webhook body could not be read |
| 401 | `missing_signature` | Webhook arrived without X-Razorpay-Signature |
| 403 | `email_not_verified` | Checkout requires a verified email |
| 403 | `order_not_yours` | The order belongs to a different account |
| 404 | `order_not_found` | No such Razorpay order |
| 409 | `already_unlocked` | The buyer already holds the unlock |
| 500 | `product_unavailable` | The unlock product is not available right now |
| 502 | `payment_lookup_failed` | Razorpay could not be reached to confirm the payment |
| 503 | `content_not_imported` | Unlocked chapter whose text is not on the server yet |

## What Phase 3 adds (merged tree — Workers A, B and C)

Admin GUI (Worker A): the admin endpoints above plus `admin.html`, the
owner/admin dashboard page. Progress sync (Worker B): the frontend syncs
progress, bookmarks and notes to `/api/me/*` when signed in, with a
no-wipe one-time migration from localStorage. Verify-email page (Worker C):
`verify-email.html`, closing nit N2, and `GET /api/content/phase/:n`
(above). The visual teaching work is paused by the owner.
