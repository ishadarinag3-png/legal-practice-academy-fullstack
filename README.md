# Legal Practice Academy — Full-Stack, Phases 0–3 (merged tree)

Legal Practice Academy civil-law website: real database, sign-up/sign-in,
password reset, server-side progress/bookmarks/notes, an
entitlement-checked content read API, and the Phase 2 paywall — ₹999
one-time unlock of phases 2–20 (Phase 1 free), paid in Razorpay **test
mode only**. This is the MERGED canonical tree: Phase 1's backend
(Worker C) + Phase 2's payments (Worker D), reconciled per the
independent review (`../review/review-fullstack.md`) and its
duplicate-reconciliation decisions (§2). Phase 3 starts from this tree.

Built to `../phase0/ARCHITECTURE.md` (the binding decision) and
`../phase0/BUILD-PLAN.md`, except where the reviewer explicitly ruled
otherwise (see "Reviewer rulings applied" below).

**Stack:** Node.js 22 LTS, plain JavaScript, no framework, no build step.
Vercel Serverless Functions (`api/`, one file per endpoint), Neon Postgres,
5 runtime dependencies (`pg` 8.13.1, `razorpay` 2.9.6, `resend` 4.2.0,
`zod` 3.23.8, `@vercel/blob` 2.9.0 — the 5th is a documented exception,
see below). Passwords: Node built-in `scrypt`. Sessions: server-side,
opaque token, SHA-256-hashed in the DB, `HttpOnly`/`Secure`/`SameSite=Lax`
cookie.

**What this tree does NOT do:** no progress sync or account page (other
Phase 3 workers), no visual teaching work (paused by the owner), no live
deploy (the parent handles repo/deployment/live checks). The public site
is unchanged: lesson text stays verbatim in files; chapters 21–40 are
served from the database only to unlocked, signed-in users.

## Quick start (local dev)

Prerequisites: Node.js 22.x (see note below), a Postgres database
(Neon Free in production; a local Postgres 16 works for dev — see below).

```bash
npm install
cp .env.example .env   # then fill in DATABASE_URL (names only in the example)
npm run migrate        # applies db/migrations in order; re-running is a no-op
npm run seed           # the ₹999 product row; owner account only with OWNER_EMAIL
npm run import-content # 200 chapter rows (40 live, 160 not-available), SHA-256 verified
npm test               # unit tests — no database, no env vars needed (see below)
```

Local Postgres used to verify this tree (this VM): PostgreSQL 16.16,
database `lpa_merged_test`, disposable test data only. The integration
tests run only when `DATABASE_URL` is set; without it they are SKIPPED
and reported as such — never silently passed.

```bash
# Example local DATABASE_URL (local Postgres without SSL):
DATABASE_URL='postgres://<user>:<password>@localhost:5432/lpa_merged_test?sslmode=disable'
```

SSL policy (`api/_lib/db.js`, `getSslConfig`): verification is ON by
default (Neon presents a publicly trusted certificate). `?sslmode=no-verify`
is for local dev against a self-signed certificate only; `?sslmode=disable`
for a server without SSL. **Never use no-verify/disable against a hosted
database.**

## Layout

```
api/
  _lib/           db.js (pool, SQL splitter, SSL policy) · passwords.js (scrypt)
                  auth.js (sessions, lockout, entitlements) · validate.js (zod)
                  rate-limit.js (DB-backed) · tokens.js (single-use tokens)
                  email.js (Resend + receipt template) · razorpay.js (mode/key
                  guard + signatures + both test-card sets)
                  content-files.js (read-only extraction from the static files)
                  backup.js (Blob SDK upload, fails loudly without a token)
                  payments.js (recordPaymentAndUnlock, one transaction)
                  entitlements.js (PRODUCT_SLUG) · http.js · config.js · vercel.js
  auth/           signup.js signin.js signout.js me.js verify-email.js
                  forgot-password.js reset-password.js complete-setup.js
  me/             entitlements.js progress.js bookmarks.js notes.js
  content/        index.js chapter/[n].js phase/[n].js
                  (GET /api/content/index,
                  GET /api/content/chapter/:n — the ONLY chapter route,
                  GET /api/content/phase/:n — phase front matter, metadata only)
  _lib/phase-meta.js  the 20 phase titles as stored (English verbatim from
                  the roadmap; Punjabi only where a source stores one)
verify-email.html static verify page: calls GET /api/auth/verify-email and
                  shows the result in plain language (Phase 3, Worker C)
  payments/       create-order.js verify.js webhook.js
  admin/          backup.js (POST owner, or GET with CRON_SECRET)
  health.js
assets/api.js     browser client (window.LPA: sign-in dialog, checkout,
                  chapter fetch/inject, getMe/getEntitlements/getProgress/
                  putProgress/getBookmarks/getNotes + Phase 3
                  postBookmark/deleteBookmark/putNote/isSignedIn)
assets/sync.js    Phase 3 progress sync (window.LPA_sync: merge rule,
                  migration, debounced + retried sync, status line)
db/migrations/    001_init.sql (15 tables incl. rate_limits + schema_migrations)
                  002_chapters.sql (chapters table)
                  003_roles.sql (least-privilege lpa_app role; needs
                  LPA_APP_PASSWORD; fails loudly as a non-superuser — N14)
                  004_bookmarks_nullable_section.sql (Phase 3: chapter-level
                  bookmarks, section_id nullable, NULLS NOT DISTINCT index)
                  *_down.sql      (dev-only rollback scripts, never auto-applied)
scripts/          migrate.mjs seed.mjs import-content.mjs backup.mjs restore.mjs
                  content-extract.mjs compare-content.mjs extract-phase-meta.mjs
test/             unit tests (node --test, fake in-memory DB) +
                  integration.test.mjs (real Postgres, skipped without DATABASE_URL)
docs/             RUNBOOK.md (owner operations) · VERIFICATION-NV.md (§11 results)
                  PAYWALL.md (paywall behaviour + test instruments)
                  CONTRACT-NOTES.md · TEST-REPORT.md
content-source/   phase03-content.js, phase04-content.js (byte-identical copies
                  of the removed public files — the import source) +
                  phase03-front-matter.html (preserved, not published)
.env.example      variable NAMES only — never values, never secrets
vercel.json       region bom1 · daily backup cron (02:00 UTC → GET /api/admin/backup)
.vercelignore    content-source/ and test/ are never deployed
```

## Key behaviours

- **Sign-up** (`POST /api/auth/signup`): email + password (min 8 chars) +
  display name. Duplicate email → 409, generic message. Role is always
  `user` — never accepted from the client. A verification email is sent
  (24 h, single-use) linking to the `/verify-email` page
  (`verify-email.html`, Phase 3 Worker C), which calls
  `GET /api/auth/verify-email?token=` and shows the result in plain
  language; the account works for progress sync immediately,
  checkout stays blocked until verified.
- **Sign-in** (`POST /api/auth/signin`): 5 failed attempts → account locked
  15 min; 20 failures from one IP in 15 min → that IP refused. Failures
  always answer "Email or password is incorrect." Success clears failures
  and sets the `lpa_session` cookie (30-day sliding expiry, 90-day absolute cap).
  Cookie name is `lpa_session` by default, overridable with
  `SESSION_COOKIE_NAME`.
- **Sign-out** (`POST /api/auth/signout`): deletes the session row; the
  cookie stops working immediately. `{ everywhere: true }` deletes all
  sessions for the user.
- **Password reset**: `forgot-password` always answers the same way
  (registered or not). Token: 1 h, single-use. After a reset, ALL sessions
  for the user are deleted.
- **Owner setup**: `seed.mjs` with `OWNER_EMAIL` creates the first Owner
  with NO password + a one-time 24 h setup token, printed ONCE to stdout
  for the operator to deliver securely. The owner sets the password at
  `POST /api/auth/complete-setup`. Only an account with role `owner` and no
  password can use it.
- **Progress/bookmarks/notes** (`/api/me/*` + `assets/sync.js`, Phase 3):
  server-side, authenticated, 100 req/min per user. Merge rule
  (ARCHITECTURE.md §7.4): completed chapters = union (PUT only adds);
  study seconds = per-day total where the client sends SECONDS SINCE ITS
  LAST SYNC (a delta, tracked in the new `lpa-sync-state-v1` key);
  bookmarks = union by (chapter, section); notes = later `updated_at`
  wins per chapter. When signed in, the browser fetches the server state
  first, merges without data loss, and uploads local-only items — the
  first sign-in sync IS the migration, and it cannot wipe saved progress
  (union merge; proven by the no-wipe tests). A failed sync retries with
  bounded exponential backoff, then waits for the next trigger; the local
  copy is always kept and the footer tells the learner in plain language
  what is saved where ("Saved on this device" / "Saved to your account" /
  "Sync failed — will retry, nothing lost"). Signed-out learners keep
  exactly the old local-only behaviour. The browser keeps writing to the
  same localStorage keys (`lpa-phase1-preview-v132`, `lpa-civil-study-v1`,
  `lpa-phase03-checks`, `lpa-theme`, `lpa-font-size`, `lpa-bookmarks`,
  `lpa-notes`, `lpa-recent-visits`) — **the keys are never renamed**.
  Chapter-level bookmarks have `sectionId: null` (migration 004 made
  `bookmarks.section_id` nullable, unique index `NULLS NOT DISTINCT`).
  Known limits: only today's study seconds can upload; un-completing a
  chapter or deleting a bookmark/note locally does not propagate to the
  server (union rule); a lost PUT response can double-send one study
  delta (no idempotency key on PUT progress). See API.md "Progress sync
  (Phase 3)".
- **Content** (`GET /api/content/index`, `GET /api/content/chapter/:n`,
  `GET /api/content/phase/:n`, snake_case — the ONLY chapter route; the
  Phase 1 `api/content/[n].js` route was deleted in the merge):
  ch. 1–20 free for anyone, metadata only (`content_html: null`,
  `source: 'static'` — the static files serve them); ch. 21–40 need
  sign-in + the `all-phases-2-20` unlock (401/403 with **no content bytes**);
  an unlocked request with no imported content is 503
  `content_not_imported`; ch. 41–200 return 404 `not_available` (not yet
  written). The index synthesises all 200 rows even before any import.
  `GET /api/content/phase/:n` (Phase 3, Worker C) returns one phase's
  front matter — titles in English and Punjabi **as stored** (Punjabi
  exists only for phases 2–4, `null` elsewhere — never invented),
  the 10-chapter list, section/MCQ/word-count totals, and free/locked
  status (Phase 1 free, phases 2–20 locked). Metadata only, no lesson
  text, no session needed; invalid `n` or unknown query fields → 400
  `validation_error` (zod `.strict()`). See `API.md`.
  Counts stored are the TRUE counts: **1,031 stored teaching sections**
  (260/250/251/270), **578 MCQs**, **104,579 words** in chapters 21–40 —
  see "Counts — one definition" below. The site displays 1,030, which is
  off by one (ch. 30 has 26 sections).
- **Paywall** (`POST /api/payments/create-order`, `POST
  /api/payments/verify`, `POST /api/payments/webhook` — Razorpay TEST mode
  only): price comes from the `products` table (₹999 = 99,900 paise); the
  client-supplied amount is ignored. `create-order` requires a verified
  email (403 `email_not_verified`); an already-unlocked buyer gets 409
  `already_unlocked`. `verify` checks the HMAC signature FIRST, then
  answers idempotently; it double-checks the payment at Razorpay
  (`payment_not_captured` / `amount_mismatch` / `payment_lookup_failed`).
  The webhook is the source of truth: `payment.captured` records the
  payment + unlock in ONE transaction (replays are no-ops via the unique
  constraints — proven on real Postgres: two identical verifies → 1
  payment row, 1 unlock row); `payment.failed` marks the order failed;
  `refund.processed` revokes the unlock. The webhook has NO rate limit
  and NO Origin check by design (server-to-server; idempotency is its
  protection). A receipt email is sent best-effort on unlock. See
  `docs/PAYWALL.md`.
- **Rate limits**: auth lockouts in `login_attempts`; authenticated
  endpoints 100/min per user; public content 60/min per IP; create-order
  10/min per IP; verify 60/min per IP → 429 with `Retry-After`. All
  counters are DB-backed (`rate_limits` table). The webhook is exempt by
  design (see above). `verify-email`, `reset-password`, `complete-setup`,
  `signout` and `me` have no rate limit by design (32 random bytes,
  single-use, short-lived tokens — recorded in `API.md`).
- **Backup**: daily logical backup (COPY-style export in pure Node, gzip,
  upload to Vercel Blob via the `@vercel/blob` SDK). **Without
  `BLOB_READ_WRITE_TOKEN` the backup FAILS LOUDLY — there is no local-file
  fallback** (a file written to function disk would be discarded when the
  invocation ends). The Vercel cron invokes `GET /api/admin/backup` with
  the `CRON_SECRET` bearer token; the owner triggers it with POST.
  Restore with `scripts/restore.mjs --force` (truncates first — dev/test
  databases only unless the owner directs it). The Phase 5 drill proves a
  restore; a backup never restored is not a backup.
- **Security rules (ARCHITECTURE.md §9)**: secrets only in env vars;
  no client-supplied trust flags (price/role/unlock are decided server-side
  from the DB); zod on every endpoint (unknown fields rejected);
  parameterised queries only; same-origin API (Origin check on
  state-changing endpoints, except the server-to-server webhook); security
  headers on every response; audit log for money/power actions.

## Admin GUI (Phase 3, Worker A)

`admin.html` is the owner/admin dashboard (no framework, no build step —
a plain page using `assets/design-system.css`, like the rest of the site).
It shows users, payments, unlocks, the ₹999 price, the content overview
and the audit log, and performs the admin actions (grant/revoke unlock,
change role, change price, trigger backup).

**How the owner reaches it:** sign in on the home page with the Owner
(or an admin) account — an **Admin** link then appears in the site's top
navigation (added by `assets/api.js` only for signed-in admins/owners;
ordinary users never see it). Or open `/admin.html` directly. Anyone who
is not signed in as an admin/owner sees a "sign in with an admin or owner
account" message and nothing else. The link is cosmetic only: every
`/api/admin/*` endpoint checks the role on the server, so a direct URL
without the right role still gets 401/403.

**What each action does:**

- **Users** — search and page through accounts (email, role, verified,
  unlocks). Click a user for the detail view: entitlements, payments,
  progress summary.
- **Change role** (owner only) — promote/demote a user. The owner cannot
  change their own role, and the last owner cannot be demoted.
- **Grant unlock** — give a user the all-phases-2-20 unlock manually
  (e.g. a buyer who paid outside Razorpay). **Revoke unlock** — take it
  away. Revoking never deletes or changes the payment record; only the
  entitlement changes. A grant after a revoke works.
- **Change price** (owner only) — the ₹999 price, in paise. Applies to
  NEW orders only; past payments and orders never change.
- **Payments** — newest first, with buyer email and Razorpay references.
  The dashboard shows payment status; it does not move money. Refunds
  stay manual, from the Razorpay dashboard.
- **Content overview** — read-only counts per phase (free / locked /
  not yet written / draft). Content is not edited here.
- **Audit log** — every admin action, filterable by action and actor.
  Append-only; nobody edits it through the app.
- **Backup** (owner only) — runs the same daily backup on demand.

See `API.md` (Admin section) for the endpoints, roles and error codes,
and `test/admin.test.mjs` (21 tests) for the covered behaviour.

## Counts — one definition (reviewer F1 / nit N1)

"**Stored teaching sections**" = **1,031** (260/250/251/270) — the figure
the importer stores and the API serves. It is NOT the raw count of
numbered section ids (**1,042** = 260/261/251/270) and NOT the strict
teaching-only count (**1,010** = 260/250/250/250, which also excludes
Phase 3's final-assessment section and Phase 4's report/checklist
sections). The 1,031 figure excludes the 11 Phase 2 report/capstone
sections in ch. 11–20 and includes Phase 3's final-assessment section
(c30-26) and Phase 4's report/checklist sections. Any document that says
"teaching sections" without qualification means this 1,031 figure.

Other verified counts: **143 `<img>` tags** (79 in `index.html` + 45
Phase 3 + 19 Phase 4); **45 embedded base64 SVG diagrams = 26
Graphviz-generated + 19 hand-authored** (not "45 Graphviz"); **578
MCQs** (400 + 100 + 78); **90 tables** (21 + 31 + 38); **104,579 words**
in chapters 21–40 (one word-count rule: tags are replaced with a space,
so words separated only by a tag boundary count separately — the Phase 2
script's empty-string replacement undercounted at 93,463 and was fixed
in the merge); **521 sections / 178 MCQs** in chapters 21–40.

## Reviewer rulings applied (from `../review/review-fullstack.md` §2)

- Phase 1's handler style stands (`handle(ctx, req)` + `vercelAdapter`);
  Phase 2's six handlers were rewritten onto it.
- Phase 2's content route/casing stands (`/api/content/chapter/:n`,
  snake_case, metadata-only for ch. 1–20); Phase 1's `api/content/[n].js`
  was deleted; Phase 1's API.md mislabel was fixed.
- Phase 1's auth and entitlements stand (camelCase user shape;
  `GET /api/me/entitlements` returns `{ unlocked, emailVerified }`).
- Merged import = Phase 1's script as base + Phase 2's front-matter
  preservation (`content-source/phase03-front-matter.html`, SHA-256
  `0b5bf405…`, 3,771 bytes) and `docs/import-report.json` report;
  `content_html` stays NULL for ch. 1–20; a dry run writes NOTHING (N10).
- Phase 1's dependency pins stand (see below); Phase 2's `assets/api.js`
  stands as the browser-client base, with Phase 1's `/api/me/*` client
  functions restored (`getMe`, `getEntitlements`, `getProgress`,
  `putProgress`, `getBookmarks`, `getNotes`); one global, `window.LPA`.
- Phase 1's `db/migrations/002_chapters.sql` stands; Phase 2's copy
  (byte-identical DDL) was deleted. Migrations 001 + 002 + 003 stand.
- Phase 1's `db/migrations/003_roles.sql` stands; it is skipped without
  `LPA_APP_PASSWORD` and fails loudly as a non-superuser (N14).

## Deviations from ARCHITECTURE.md (recorded for the reviewer)

1. **A 15th table, `rate_limits`.** §6.2 lists 14 tables, but §7.1/§9.5
   require DB-backed rate-limit counters and none of the 14 tables holds
   them. `rate_limits (key, window_start, count)` is the minimal table
   that satisfies the rule. (Architecture §6.2 still needs the fix — see
   "Open decisions" note below; the code is correct.)
2. **`password_resets.purpose` column** (`verify`/`reset`/`setup`).
   §6.2 lists one token table but §7.1 needs three token kinds (email
   verification 24 h, password reset 1 h, owner setup 24 h). One table
   with a purpose column, not three tables.
3. **Email verification link points at the verify page**
   (`/verify-email?token=`), not at the API endpoint. The architecture
   says "link with a single-use token" without fixing the URL; the API
   endpoint returns JSON, so the static page (`verify-email.html`, Phase 3
   Worker C) wraps it and shows the result in plain language. The API
   endpoint still works directly (old mailed links still verify). (Nit N2
   — RUNBOOK §4.3 wording fixed; the page itself is done in Phase 3.)
4. **Backup upload uses the `@vercel/blob` SDK (5th dependency)** — the
   reviewer rejected Phase 1's raw-REST Blob upload (wrong endpoint,
   `blob.vercel.sh`) and ruled the published SDK is the fix. The "exactly
   4 dependencies" rule is therefore broken by one documented, necessary
   dependency. No other 5th dependency exists.
5. **Node version in this VM is v24.22.1; `package.json` pins `22.x`.**
   The pin is what Vercel will run; local tests ran on 24. No behaviour
   difference was observed. The pin stands — do not "fix" it by changing
   the engines field without a reason. Behaviour on 22.x is NOT VERIFIED.
6. **`users.email` is `text`, not `citext`** (§6.2). The app lower-cases
   on write; the architecture text needs the fix, not the code (N5).

## OWNER DECISIONS O1–O5 — APPROVED 2026-12-09 ~23:08 IST (B9 closed)

The owner approved all five decisions ("Yes, approve all five — go
ahead"). Phases 0–2 were built pending this approval; the approval is
now on record, so Phase 3 proceeds on it.

- **O1** — APPROVED: Directus set aside as the foundation.
- **O2** — APPROVED: Vercel Pro $20/month budgeted for go-live (the
  daily backup cron needs a paid plan: Hobby cron runs at most once a
  day, which matches the backup cadence, but Pro is the go-live plan).
- **O3** — APPROVED: the honest-paywall approach (chapters 21–40 leave the
  public files in Phase 2; the paywall is enforced by the API, not by
  removing the public files yet).
- **O4** — APPROVED, and the Owner email was supplied 2026-12-09 ~23:24
  IST. Set it as `OWNER_EMAIL` in Vercel environment variables only
  (Preview + Production) — the address value is never written into the
  repo; the value and the seed flow live in the deployment instructions
  held outside the repo.
- **O5** — APPROVED: paywall wording for chapters 41–200 ("not yet written").

Also still owed: a free Neon account + project
(`legal-practice-academy`, Singapore `aws-ap-southeast-1`), a free
Resend account, a Razorpay test account + test keys (KYC started early —
PAN, bank account — it takes days). Vercel Pro upgrade + live keys at
go-live; one real ₹999 purchase + refund (stated for Phase 5, not due yet).

## What is NOT VERIFIED (honest limits)

- **No live verification.** No browser, no Vercel deployment, no Neon
  project, no Resend/Razorpay account was used in this tree (subagent has
  no browser; the parent handles deployment/live checks). Email sending,
  the Vercel cron trigger, the live Blob upload, and the Neon pooled
  connection string are **NOT VERIFIED** end-to-end — they are verified
  only to the extent the unit/integration tests cover them (mailer
  interface is faked in tests; Blob upload is proven only with a fake
  SDK `put` in tests — no real Blob store or token exists here).
  The `verify-email.html` page is verified only as static file content
  plus the API behaviour it calls — its rendering and fetch in a real
  browser are NOT VERIFIED. The integration suite's scratch-role path on
  a real Neon database is NOT VERIFIED (proven only on local Postgres).
- **Neon itself was not tested.** All real-Postgres tests ran against a
  local PostgreSQL 16.16. The schema is standard Postgres and the driver
  is the same, but the Neon free-tier behaviours (scale-to-zero wake,
  pooled host, 1 GB cap) are documentation claims, verified in
  `docs/VERIFICATION-NV.md`, not measurements.
- **No live Razorpay end-to-end.** No Razorpay call was made; no test
  keys exist. Test cards are recorded from Razorpay's docs (both
  published sets — see `docs/PAYWALL.md` and `api/_lib/razorpay.js`).
  The only proof that matters is a test-mode purchase (BUILD-PLAN 2.6).
- **No run on Node 22.x.** All tests ran on Node v24.22.1 (see above).
- **No live sync test.** The sync engine is proven against fake APIs
  and the real local Postgres, and the browser bootstrap against a stub
  DOM — but no real browser ever loaded `assets/sync.js`, and no sync
  ever ran against a deployed server. The sign-in merge, the retry
  timing in a real browser, and the footer status line on a real page
  are **NOT VERIFIED** live. The parent's live check must sign in on
  the deployed preview, confirm "Saved to your account", and confirm a
  second device sees the merged chapters.
- **The `lpa_app` role was NOT applied cluster-wide in this merge run.**
  `003_roles.sql` was skipped (no `LPA_APP_PASSWORD` in the test run);
  as a non-superuser it fails loudly with the superuser message (N14,
  proven by an integration test). The shared `lpa_app` role still carries
  a password that a previous verifier's report published in plain text
  (review nit N13) — the coordinator must drop/recreate it via 003 with a
  fresh password before any further local probe. Do not reuse or repeat
  that password.
- **Chapter images stay public — decided in Phase 3 (Worker C), no owner
  decision needed.** The 55 files in `assets/study-figures/` (32 webp,
  13 png, 10 jpg), the 40 per-chapter SVGs and the home-page photo are
  illustrations/diagrams supporting the lessons, not lesson text: they
  carry no sections, MCQs or answers. 32 of the 55 figures are referenced
  by the FREE chapters 1–20 in `index.html` (and all 20 free chapter
  SVGs), so gating them would need an allowlist whose mistake breaks free
  content. Gating would also need a new session-checked image endpoint
  plus rewriting the stored chapter HTML's image URLs, extra function
  invocations per image, and cache complications — for files that teach
  nothing on their own. The teaching text stays behind the paywall, and
  the 45 embedded base64 SVG diagrams are already gated inside the
  DB-served chapter HTML. The Phase 3 front-matter illustrations stay
  unpublished (locked content, CONTRACT-NOTES.md D-1). This is a technical
  decision: it changes nothing about price or access, so no owner
  approval is needed.
- **`nav.js` prev/next bypass and post-injection wiring** are accepted as
  designed and NOT VERIFIED live (L-2/L-3).

## Test results (Phase 3 merged tree)

Run on this VM, Node v24.22.1, after the Phase 3 review fixes
(B-P3-1, B-P3-2 and nits N-P3-1–N-P3-8):

```bash
npm test
# node --test test/*.test.mjs
# 250 tests, 237 pass, 0 fail; 13 integration tests SKIPPED (no DATABASE_URL)
# — the documented command passes with no env vars.
```

The bare suite went 158 (Phases 0–2) → 250 (+92): +25 admin GUI tests
(`test/admin.test.mjs`, incl. the B-P3-2 concurrent-demotion test and the
N-P3-4 no-op / N-P3-5 vanished-product / N-P3-8 bulk-entitlements tests),
+49 sync/bookmarks tests (18 merge + 14 engine + 3 browser + 7 client +
5 bookmarks-null + 1 migrations + 1 integration for 004),
+16 phase/verify-email tests (9 phase + 6 verify-email-page +
1 integration for the phase endpoint), +2 admin integration cases below
(the 13 skips are the integration tests, which need a database).

With a disposable local Postgres 16.16 (the suite provisions its own
scratch non-superuser role + database when connected as a superuser,
and drops them again — see below):

```bash
DATABASE_URL=<redacted>
npm run test:integration
# 13 tests, 13 pass, 0 fail (migrations + 003 non-superuser loud failure,
# seed, signup → signin → me → progress, import 200 rows byte-identical,
# chapter gating 401/403-zero-bytes/200-exact-bytes, content index 200,
# phase endpoint totals for Phase 3 (251 sections / 100 MCQs / 51,400 words),
# 004 chapter-level bookmarks, double verify → 1 payment + 1 unlock,
# admin payments ?status= filter on real Postgres (B-P3-1), two owners
# demoting each other concurrently leave at least one owner (B-P3-2),
# backup row counts)
```

Full suite with a database: **250 tests, 249–250 pass, 0–1 fail.** The
single intermittent failure is the pre-existing N10 dry-run test: the
integration suite's real import rewrites `docs/import-report.json`
mid-run while N10 holds before/after snapshots of it. Not a Phase 3
defect; bare-suite runs (dry-run mode) never rewrite the file.

### Integration tests and the database role (N-R2-2, fixed Phase 3)

The suite must run as a **non-superuser role that cannot create roles**
(`test/integration.test.mjs` header). Migration 003 creates/alters the
`lpa_app` role, so under a superuser (or CREATEROLE) connection it applies
instead of failing loudly — which broke the N14 test and, on re-runs, the
migrations test. The suite is now role-agnostic:

- **Non-superuser connection** (e.g. a dedicated `lpa_wc` role owning the
  test database): runs as given.
- **Superuser connection**: `test.before()` creates a scratch role
  `lpa_int_<hex>` (LOGIN, no superuser/createdb/createrole) with a random
  in-memory password — never written to any file, report or test — plus a
  scratch database owned by it, runs the suite there, and `test.after()`
  drops both again.
- **If scratch provisioning fails** (a hosted role that cannot create
  roles at all): every integration test SKIPS cleanly with a message
  naming the role — never a failure. Run as a plain non-superuser role
  instead; see `test/integration.test.mjs`.
- **Neon:** the default Neon role is superuser-like, so a Neon run takes
  the scratch-role path (or the clean skip). The Neon run itself is still
  NOT VERIFIED — no Neon project exists here.

CLI drills (same local database): `migrate` applies 001–002 and 004 and
re-running is a no-op (003 skipped without `LPA_APP_PASSWORD`);
`import-content` writes 200 chapter rows, SHA-256 PASS, 1,031 sections /
578 MCQs / 104,579 locked words; `import-content --dry-run` writes
NOTHING (report + front-matter files byte-identical before/after);
`node scripts/compare-content.mjs` needs a live base URL (NOT VERIFIED —
no deployment exists yet); the local equivalent
(`test/compare-content.test.mjs`) compares all 20 locked chapters
byte-identical through the real handler: 20/20 PASS.

Content comparison against the real chapter handler + real Postgres
(`scripts/live-compare.mjs`, dev-only): **locked 20/20 passed**
(logged-out fetch 401/403 with zero lesson bytes), **unlocked 20/20
byte-identical — COMPARE PASSED**. The static `index.html` is
byte-identical to `merged/index.html` after applying exactly the 9
documented sync/UI-string replacements (verified by script, not by eye)
— no lesson text changed.


## Owner still owes (O1–O5 approved 2026-12-09; accounts below are actions, not decisions)

O1–O5 are approved (see above). Still owed: a free Neon account + project
(`legal-practice-academy`, Singapore `aws-ap-southeast-1`); a free
Resend account (verification + reset emails cannot send without it); a
Razorpay test account + test keys.
