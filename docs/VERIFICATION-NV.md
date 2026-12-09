# §11 Verification — Worker C results (2026-12-09)

ARCHITECTURE.md §11 listed six NOT VERIFIED items and told Worker C to
verify each at build time, from the provider's public documentation or by
testing. Results below. Sources are the providers' own docs pages (re-check
on the day of use — prices and free tiers change).

## NV1 — Vercel Postgres (marketplace) free-tier numbers

**VERIFIED (product discontinued; exact numbers NOT VERIFIED).**
Vercel Postgres as a first-party product was discontinued in December 2024;
new Postgres databases on Vercel come from the **Neon integration on the
Vercel Marketplace**. Third-party summaries of the marketplace free tier
conflict (256 MB storage / 60 compute-hours vs 0.5 GB / 100 CU-hours), so
no exact marketplace number is quoted here. The architecture's decision
(direct Neon, not via the Vercel marketplace) stands and is unaffected:
one account, one dashboard, numbers verified from Neon directly (NV2/NV3/NV5).

Sources: Vercel Marketplace / Neon integration guides; Neon's own docs
(`neon.com/docs`).

## NV2 — Does Neon Free include any automatic backup / PITR?

**VERIFIED — yes, with a short window.** Neon Free includes **instant
restore (point-in-time restore, PITR)** with a **6-hour history window**
(capped at 1 GB of changes) and **1 manual snapshot**. Scheduled snapshots
are paid plans only (Launch: 7-day history, 100 snapshots; Scale: 30-day).
Neon's docs page "Backups" states this directly.

**Consequence:** the 6-hour window is far too short to be the backup
strategy, so the daily COPY-based backup in this phase (§9 item 10) is
still required and is shipped regardless. PITR is a bonus for "oops, I
deleted a row an hour ago", not a backup.

Source: `neon.com/docs/postgres/backup-restore/backups` (Neon Docs,
"Backups"); Neon pricing/history-window docs.

## NV3 — Does Neon Free allow a second, least-privilege database role?

**VERIFIED — yes.** Neon's "Manage roles" docs: roles created with SQL
(from psql, pgAdmin or the Neon SQL Editor) start with only the basic
`public`-schema privileges of a standalone Postgres install — they are
NOT granted `neon_superuser` — and must be selectively granted exactly
what they need. Up to 500 roles per branch. Console/CLI-created roles, by
contrast, get `neon_superuser` unless `--access read_only`/`read_write`
is passed.

**Consequence:** the architecture's fallback ("if role separation is not
possible on the free tier, record it honestly") is NOT needed. This phase
ships `db/migrations/003_roles.sql`, which creates `lpa_app` (LOGIN, own
password from `LPA_APP_PASSWORD`) with SELECT/INSERT/UPDATE/DELETE on the
app tables only, no DDL. **Verified by test on local PostgreSQL 16:**
`lpa_app` can SELECT/INSERT; `CREATE TABLE` fails with "permission denied
for schema public" and `DROP TABLE` fails with "must be owner of table".
On Neon the same file must be applied by the owner role; `migrate.mjs`
skips it with a warning when `LPA_APP_PASSWORD` is unset.

Sources: `neon.com/docs/manage/roles`, `neon.com/docs/manage/database-access`.

## NV4 — Razorpay's exact test-card list and live-activation checklist

**VERIFIED from Razorpay's docs (read 2026-12-09).** Current test
instruments (any future expiry, any CVV):

| Method | Test value |
|---|---|
| Visa (domestic) | `4100 2800 0000 1007` |
| Mastercard (domestic) | `5500 6700 0000 1002` |
| RuPay | `6527 6589 0000 1005` |
| Diners | `3608 2800 0910 07` |
| Amex | `3402 5600 0401 007` |
| Visa (international) | `4012 8888 8888 1881` |
| Mastercard (international) | `5555 5555 5555 4444` |
| UPI success / failure | `success@razorpay` / `failure@razorpay` |

The table above is the **hosted / web-integration page** set
(`razorpay.com/docs/payments/payment-gateway/web-integration/hosted/integration-steps`,
crawled 2026-12-09 14:58 UTC).

**Correction (merged-tree fix, verifier FAIL 5):** the earlier NV4 claim
that test card `4111 1111 1111 1111` "does NOT appear in Razorpay's
current test-integration docs" was WRONG. Razorpay publishes a
DIFFERENT card set on its Standard Integration test page
(`razorpay.com/docs/payments/international-payments/outward-remittances/standard-integration/test-integration`,
crawled 2026-12-09 15:00 UTC): domestic Visa `4111 1111 1111 1111`,
domestic Mastercard `5267 3181 8797 5449`, international
`5555 5555 5555 4444` and `4012 8888 8888 1881`. Both sets are now
recorded in `docs/PAYWALL.md`, in code (`api/_lib/razorpay.js`,
`RAZORPAY_TEST_CARDS`) and in `test/razorpay.test.mjs`. Use the set for
the integration path being tested and re-check Razorpay's docs on the
day of integration. The current list is also recorded in code
(`api/_lib/razorpay.js`, `RAZORPAY_TEST_CARDS`) and in
`test/razorpay.test.mjs`.

**Live-activation checklist** (not completed in Phase 1 — owner-driven,
Phase 2/5): Razorpay account → KYC (business/proprietorship details, PAN,
bank account for settlements) → switch Test → Live → generate live keys
(`rzp_live_…`) → webhook with events `payment.captured`,
`payment.failed`, `order.paid`, `refund.processed` → set the live keys +
webhook secret in Vercel Production + `RAZORPAY_MODE=live` → one real
₹999 purchase + refund. No Razorpay call was made in Phase 1.

Source: `razorpay.com/docs/payments/payment-gateway/web-integration/…/integration-steps`
and `/test-integration` (Razorpay Docs, last modified early December 2026).

## NV5 — Neon region availability for free projects (Singapore)

**VERIFIED.** Neon's Regions docs (updated 21 November 2026) list eight AWS
regions, including **AWS Asia Pacific (Singapore): `aws-ap-southeast-1`**.
The product-availability table states Postgres runs in **all** listed
regions (Object Storage, Functions, AI Gateway and Realtime are the ones
rolling out region by region — Singapore has all of them). Azure regions
are deprecated and cannot be used for new projects.

**Consequence:** create the project in `aws-ap-southeast-1` as decided.
No change to the architecture.

Source: `neon.com/docs/introduction/regions`.

## NV6 — No live verification, load test, or browser check

**Still NOT VERIFIED, by construction.** This subagent has no live browser
and made no deployment. What was verified instead, on this VM:

- All **158 tests pass** (149 unit with a fake in-memory DB + 9
  integration tests against **real PostgreSQL 16.16** on this VM, local
  install, disposable test database `lpa_merged_test`):
  migrations apply + re-run is a no-op (003 skipped without
  `LPA_APP_PASSWORD`; 003 as a non-superuser fails loudly with the
  superuser message); seed; signup → signin → me → progress; import of
  200 chapters with SHA-256 (21–40 byte-identical, 1–20 metadata-only
  with NULL `content_html`); locked chapter 401/403-zero-bytes/200-exact-
  bytes; content index lists 200; double verify → 1 payment + 1 unlock
  (real ON CONFLICT); backup export row counts. The buyer-flow
  regression test (sign-up → verify → sign-in → create-order → 201)
  and the rate-limit enforcement tests (61st chapter/index/verify call
  429; 11th create-order 429) run in the unit suite.
- CLI drills on the same database: `migrate` (incl. 003 as the owner
  role), `seed`, `import-content` (200 rows, 1,031 sections, 578 MCQs,
  104,579 locked words, SHA-256 PASS), `import-content --dry-run`
  (writes NOTHING — report + front-matter files byte-identical
  before/after), `backup` (`.json.gz` with row counts, via a fake Blob
  SDK `put` — no real Blob store/token exists), `restore --force`
  (200 chapters + 1 product restored — restore drill passed on test data).
- `lpa_app` least-privilege role verified (NV3 above) — but NOT applied
  cluster-wide in this merge run (003 skipped; see README "What is NOT
  VERIFIED").
- No live check of: the Vercel deployment, the Neon project, Resend email
  delivery, the Vercel Cron trigger, Blob upload, or any browser behaviour.
  Those belong to the parent's deployment/live-check step and to Phase 5.
