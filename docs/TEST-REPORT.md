# Test report — Phase 2 (paywall, TEST mode)

> **MERGED-TREE NOTE (2026-12-09):** this is Phase 2's standalone
> test record, kept for the audit trail. The merged suite supersedes it:
> `npm test` → **149 pass, 0 fail, 9 integration skipped** (no
> `DATABASE_URL`); with `DATABASE_URL` → **158 pass, 0 fail** (149 unit
> + 9 integration). The merged locked-word total is **104,579**, not
> 93,463 — the Phase 2 word counter replaced HTML tags with the empty
> string and undercounted; the merged tree uses one rule (tags → space).
> See `README.md` "Test results (merged tree)" for the current numbers.

All commands were run in
`scratch/full-stack/phase2/` on this VM (Node v24.22.1, npm 10.9.4;
the Vercel target is Node 22.x — local 24 only produces an EBADENGINE
warning on install, never a failure). Exit code 0 everywhere unless
stated.

## 1. Unit + API + frontend tests

Command:

```bash
npm test
```

Result: **62 tests, 57 pass, 0 fail, 5 skipped, exit 0** (duration
~3.0 s). The 5 skipped are the real-database integration tests, which
skip honestly when `LPA_TEST_DATABASE_URL` is not set (see §2).

What the 57 passing tests cover:

- `tests/content-extract.test.mjs` (8): the phase files split into 20
  articles; re-joining reproduces the source byte-identically; per-chapter
  counts match the audit.
- `tests/content-api.test.mjs` (11): locked chapter → 401 signed-out /
  403 signed-in with **zero content bytes**; unlocked → exact bytes;
  free chapters 1–20 open with `content_html: null, source: 'static'`;
  chapters 41–200 → 404; invalid chapter → 400; expired session → 401;
  revoked unlock → 403; unlocked but not imported → 503
  `content_not_imported`; index lists 200 chapters; security headers.
- `tests/entitlements.test.mjs`: `GET /api/me/entitlements` returns
  `{unlocked: [...]}` / `{unlocked: []}`; 401 without a session.
- `tests/payments.test.mjs`: signature unit tests (tampered checkout
  signature rejected; re-serialised webhook body fails HMAC);
  create-order (₹999 from the DB, client amount ignored, 401/403/409,
  cross-origin 403); verify (genuine → payment + unlock + audit;
  tampered → 400 + audit, nothing unlocked; wrong amount ₹1 →
  `amount_mismatch`; not captured → 400; other user's order → 403;
  idempotent double-verify → 1 payment + 1 unlock; zod 400); webhook
  (captured unlocks without verify; replay → 200, still 1 + 1; bad or
  missing signature → 401, nothing recorded; failed → order failed;
  refund → unlock revoked; unknown event → 200 ignored; malformed JSON
  → 400).
- `tests/frontend.test.mjs` (9): pure helpers (lock rules, ₹999 price,
  lock panel shows title + price + "Locked" and leaks no lesson text —
  checked against all 20 chapters' real bodies; deep-link mapping;
  create-order request carries no amount) and DOM-stub wiring
  (init creates 20 locked placeholders in chapter order; locked
  `showChapter(21)` shows the panel and fetches nothing; unlocked
  `showChapter(25)` fetches once and injects the exact bytes, no
  re-fetch; free chapters never touch the content API).
- `tests/compare-content.test.mjs`: all 20 API-served chapters
  byte-identical to the source files; logged-out requests 401 with zero
  lesson bytes.

## 2. Real-database integration tests

Command (password redacted; the role is a local-only disposable test
role on this VM — see §4):

```bash
LPA_TEST_DATABASE_URL='postgres://lpa_phase2_test:<redacted>@localhost:5432/lpa_phase2_test' \
  node --test tests/integration.test.mjs
```

Result: **5 tests, 5 pass, 0 fail, exit 0** (Postgres 16.16, local
cluster, database `lpa_phase2_test`). Proves against real Postgres:

- Migrations 001 (Worker C) + 002 apply cleanly; the real import stores
  20 chapters byte-identical to the source files (hashes re-checked
  from the database), totals 521 sections / 178 MCQs; re-running the
  import is a no-op (still 20 rows).
- Chapters 1–20 have no rows until the Phase 1 metadata import runs
  (002 carries no seeds by design).
- The real chapter endpoint: no session → 401; session without unlock →
  403 with zero lesson bytes; with a real unlock row → 200 with the
  exact stored bytes; free chapter 3 → 200 metadata-only.
- The real content index lists 200 chapters (ch 21 `live`, ch 41
  `not-available`, title null).
- A double verify against the real database writes **one** payment row
  and **one** unlock row (real `ON CONFLICT`), order `paid`, 99,900 paise.

## 3. Import script (real run, local Postgres)

Command:

```bash
DATABASE_URL='postgres://lpa_phase2_test:<redacted>@localhost:5432/lpa_phase2_test' \
  node scripts/import-content.mjs
```

Result: exit 0. **20 chapters imported; totals 521 sections, 178 MCQs,
93,463 words, 1,717,288 bytes.** Verification: "database re-read: all 20
stored rows byte-identical to the source files". Front matter preserved:
`content-source/phase03-front-matter.html` (3,771 bytes, SHA-256
`0b5bf4050e85e1f6…`). Full per-chapter hashes: `docs/import-report.json`.
Dry-run mode (`--dry-run`) was also run: same 20 chapters, no database
writes.

## 4. Phase-meta generator

Command: `node scripts/extract-phase-meta.mjs` (also `npm run extract-phase-meta`).

Result: exit 0. `assets/phase-meta.js` + `assets/phase34.css` written.
Verified: all six embedded metadata strings are byte-identical to the
source files; 20 chapter-selector options, 10 phase-4 cards; no lesson
text in either generated file (no section ids, no MCQ markup, no front
matter, no article body); `node --check` passes on the generated file.

## 5. Frontend patch

`index.html` was patched in exactly three places (verified by diff
against the pre-patch copy): two stylesheet links added after
`design-system.css` (`phase34.css`, `paywall.css`); the two phase
`<script src>` tags replaced by one `assets/phase-meta.js` tag at the
same position; `<script src="assets/api.js">` added last, before
`</body>`. Zero references to `phase03-content.js` /
`phase04-content.js` remain in the file. Everything else is
byte-identical to the base tree.

## 6. What was NOT run (honest gaps)

- **No live deployment or browser check.** The parent coordinator runs
  those. `scripts/compare-content.mjs` exists for the live proof
  (locked → 403 + zero bytes; unlocked → byte-identical) but has not
  been pointed at a deployment yet, because there is no deployment of
  this tree.
- **No real Neon database.** Migration + import proven on local
  Postgres 16.16 only.
- **No real Razorpay test-mode end-to-end.** No Razorpay test keys
  exist; the flow is proven with a fake Razorpay client + real HMAC
  vectors only.
- **No Resend send.** Receipt emails are best-effort and untested
  against the live service (no API key).
- **Rate-limit enforcement** is a tested hook, not wired enforcement
  (see `docs/CONTRACT-NOTES.md` G-1).
