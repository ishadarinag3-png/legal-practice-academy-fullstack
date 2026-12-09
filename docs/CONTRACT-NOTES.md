# Contract notes — Phase 2 additions and Worker C reconciliation

> **MERGED-TREE NOTE (2026-12-09):** this is Phase 2's standalone
> record, kept for the audit trail. The reviewer reconciled every item
> in it (review §2) and the merged tree implements those decisions:
> G-1 rate-limit wiring is DONE (B2 — every payment/content endpoint
> enforces its limit, proven by `test/rate-limit-enforcement.test.mjs`);
> C-1–C-5 applied (Phase 2 content route/casing stands, Phase 1 auth +
> entitlements stand, merged import, Phase 1 pins stand, Phase 2
> `api.js` as base with Phase 1's `/api/me/*` functions restored);
> D-1/D-2 kept; the Phase 2 copy of `002_chapters.sql` was deleted.
> The merged tree's current state is `README.md` + `API.md`, not this file.

Phase 2 was built in parallel with Worker C's Phase 1, to the same
`ARCHITECTURE.md`. Where the architecture did not specify something Phase 2
needed, Phase 2 built the minimal addition and documented it here. Where
Worker C built the same thing, both versions are listed so the reviewer can
reconcile them into one. **Nothing in this file changes the owner's paywall
rule** (Phase 1 free; phases 2–20 locked; ₹999 one-time unlocks all).

## Additions Phase 2 made (reviewer: keep, or fold into Phase 1)

### D-1 — `assets/phase-meta.js` (generated metadata bootstrap)

The architecture says to remove `phase03-content.js` and
`phase04-content.js` from the public site, but those files did two jobs:
they carried the 20 locked chapters AND the public metadata (chapter
selector options, phase home sections, roadmap entries, directory links,
counters). Removing them outright would have broken the home page.

Phase 2 therefore splits them:

- **Kept public, as generated `assets/phase-meta.js` (+ `assets/phase34.css`):**
  chapter titles, Punjabi title subtitles, section/MCQ/table counts and
  the photo disclaimer — all already public in the roadmap, or public
  metadata under `GET /api/content/index`. The strings are copied
  byte-identical from the source files by `scripts/extract-phase-meta.mjs`
  (never hand-typed); the generator is re-runnable and the file says so.
- **Moved to the database:** the 20 chapter articles (via
  `scripts/import-content.mjs`).
- **Deliberately NOT shipped publicly:** the phase-3 front-matter block
  (title pages, chapter navigator, "PREMIUM ILLUSTRATED EDITION",
  illustrations). It is preserved byte-identical in
  `content-source/phase03-front-matter.html` (SHA-256 in
  `docs/import-report.json`). Serving it to unlocked users needs a
  phase-level content endpoint — a Phase 3/4 decision. Until then,
  unlocked users get the 20 chapters but not that front-matter block.
- **Deliberately NOT shipped publicly:** the phase-4 section's hero
  graphic (it is chapter 31's article art — locked content). The
  generated phase-4 section has the cards but no hero image.

### D-2 — Minimal sign-in / sign-up dialog in `assets/api.js`

The architecture specifies the auth endpoints but no Phase 1/2 sign-in UI,
and a paywall is unusable without a way to sign in. `assets/api.js`
therefore includes a small native `<dialog>` (email + password, sign-in /
create-account toggle, reusing the site's styles). It calls only the
documented endpoints (`POST /api/auth/signin`, `POST /api/auth/signup`).
Phase 3's account pages may replace it.

### D-3 — Section counts: the "teaching sections" method

The home-page metric counts **teaching sections** (1,031 for chapters
1–40), per the Phase 0 audit method (Worker C's `countChapterStats`):
the raw numbered-id total is 1,042, but 11 ids in chapters 11–20 are not
teaching sections — nine "Chapter N Execution & Completion Report"
sections (ch. 11–19 s26) plus chapter 20's "Comprehensive Practical
Assessment" (s26) and "Master Acceptance Report" (s27). Teaching: 260
(ch. 1–10) + 250 (ch. 11–20) + 251 (ch. 21–30) + 270 (ch. 31–40) = 1,031.
`assets/phase-meta.js` shows 1,031. (An earlier Phase 2 draft showed
1,042 — the raw count — and was corrected.) The study script's
"25 sections" for chapters 11–20 already encodes the teaching count.

### D-4 — `db/migrations/002_chapters.sql` is Worker C's file, verbatim

Worker C had already written the canonical `002_chapters.sql`
(`phase1/db/migrations/`). The Phase 2 copy is byte-identical DDL plus a
copy note at the top. **The reviewer keeps ONE copy in the merged tree.**
Consequences of adopting C's file (a superseding of the first Phase 2
draft, which seeded rows and used different status strings):

- Status values are `'live'` / `'draft'` / `'not-available'` (hyphenated).
  The `status` field in `GET /api/content/index` synthesis was aligned
  to `'not-available'`. (The 404 *error code* stays `'not_available'`,
  underscore — both workers use that.)
- Counts are `NOT NULL DEFAULT 0`; there is **no seed data** in 002.
  Metadata for chapters 1–20 and 41–200 is filled by the import scripts
  (see C-4); the endpoints synthesise missing rows honestly meanwhile.
- The paywall is enforced by the endpoint + `unlocks` table, never by
  the `status` column.

## Duplications with Worker C's Phase 1 (reviewer: pick one of each)

### C-1 — The content endpoints (the big one)

| | Phase 2 (`phase2/api/content/`) | Phase 1 (`phase1/api/content/`) |
|---|---|---|
| Chapter URL | `GET /api/content/chapter/:n` (ARCHITECTURE.md §10.2) | `GET /api/content/:n` |
| Response fields | snake_case (`chapter_no`, `content_html`, …) — matches the DB columns | camelCase (`chapterNo`, `contentHtml`, …) |
| Chapters 1–20 | Returns metadata only, `content_html: null, source: 'static'` — the static files serve them, so free chapters never wait on the database (ARCHITECTURE.md §2 F5) | Serves the article HTML from `index.html` through the API (`source: 'static-file'`) |
| Missing import (unlocked, 21–40) | 503 `content_not_imported` — **aligned to C's code** | 503 `content_not_imported` |
| Index | Synthesises all 200 rows (1–20 live, 41–200 `not-available`, title null) | Returns only DB rows + `{imported: bool}`; empty before the first import |
| Rate limiting | `deps.rateLimit` hook, tested but not wired (see G-1) | Wired: 60/min per IP via `checkPublicContentRateLimit` |

The Phase 2 browser client (`assets/api.js`) is tolerant of **both**
response shapes: it reads `content_html` or `contentHtml`, and
`chapter_no`/`chapterNo`, `section_count`/`sectionCount`,
`mcq_count`/`mcqCount` from the index. The chapter *route* is not
tolerant — it is fixed to `/api/content/chapter/:n` (change `API.chapter`
in `assets/api.js` if the reviewer picks C's route). Either endpoint
serves the same `chapters` table; the table columns are identical in
both (see D-4).

### C-2 — `api/_lib/auth.js` (session verification)

Both workers wrote a `getSessionUser(pool, req)`: cookie `lpa_session` →
SHA-256 → `sessions JOIN users`, `expires_at > now()`. Same contract,
two copies. Reconcile into one shared helper; they must not drift. (This
file is the read side only — session creation/sliding-expiry belongs to
Worker C's sign-in.)

### C-3 — `api/me/entitlements.js`

Phase 2's `GET /api/me/entitlements` (`{unlocked: [...]}`) duplicates
Worker C's endpoint of the same path. Same contract, two copies —
reconcile into one.

### C-4 — The import scripts (both exist, different scope)

| | Phase 2 (`phase2/scripts/import-content.mjs`) | Phase 1 (`phase1/scripts/import-content.mjs`) |
|---|---|---|
| Reads from | `phase2/content-source/` (the Phase 2 copies) | the base tree (`fix-round-3/working-copy/`) |
| Imports 1–20 | No (metadata only via endpoints; text stays static) | Yes — metadata + counts + `content_html` stored |
| Imports 21–40 | Yes — articles, counts, SHA-256, verified by DB re-read | Yes — articles, counts, SHA-256 |
| Imports 41–200 | No (title stays NULL; the audit did not verify those titles) | Yes — roadmap titles from `index.html`, status `'not-available'` |
| Front matter | Preserved byte-identical in `content-source/phase03-front-matter.html` | Dropped (the phase-3 directory/front-matter strings are not articles) |
| Report | `docs/import-report.json` + stdout | stdout |

The reviewer picks one import script for the merged tree. If C's is
picked, the front-matter preservation step must be carried over (it is
the only place that block survives). Both scripts verify by SHA-256 and
fail closed; both are idempotent.

### C-5 — Other shared helpers (same pattern as C-2)

`api/_lib/razorpay.js` (mode/key-prefix guard, HMAC verification),
`api/_lib/email.js` (Resend receipt sender) and `api/_lib/db.js` (pool
singleton) also exist in both trees with the same contracts. Reconcile
into one copy each. `api/_lib/payments.js` (order/payment/unlock
recording) is Phase 2-only as far as Phase 2 knows.

## Gaps and known limits

### G-1 — Rate-limit enforcement: table and helper exist, wiring pending (updated)

The gap recorded at first draft ("no rate-limit table in the
architecture") is now closed at the foundation level: Worker C's 001
creates `rate_limits` and `phase1/api/_lib/rate-limit.js` implements
`checkRateLimit` / `checkUserRateLimit` (100/min/user) /
`checkPublicContentRateLimit` (60/min/IP, 429 + `Retry-After`). What
remains is **wiring**: the Phase 2 chapter, create-order and verify
handlers expose a `deps.rateLimit` hook (tested: the hook is consulted
and a limited verdict returns 429), but they do not yet call C's helper.
The merged tree should wire them (or the merged handler should).

### L-1 — Externally-referenced images stay public

Chapter HTML (text, MCQs, answers, embedded base64 diagrams) is fully
locked. But image *files* the chapters link to (`assets/study-figures/*`,
`assets/worker-b-chapter-21..40.svg`) are still public static files in
Phase 2. Gating them is Phase 4 work (BUILD-PLAN §6, item 4.2). A buyer
cannot read a lesson from them, but the pictures are reachable by direct
link.

### L-2 — nav.js prev/next bypasses the `showChapter` wrapper

`assets/nav.js` captured the original `showChapter` at its load time, so
its prev/next buttons call the original directly and bypass `api.js`'s
wrapper. This is safe, not a leak: the original shows the lock-panel
placeholder for chapters 21–40 (placeholders are created in DOM order,
so the original index math works). For *unlocked* users, the `update()`
wrapper (which runs on every navigation, because the study script's
`showChapter` ends by calling the global `update()`) detects a visible
unloaded placeholder and fetches it. Verified in the DOM-stub tests for
the direct path; the nav.js path is covered by the same placeholder +
update-hook design and needs a live-browser check.

### L-3 — Post-injection wiring (replicated, not native)

Because chapters 21–40 are injected after page load, three behaviours
the old static scripts gave at load time are replicated by `api.js`
after injection: chapter 30/35 "Next chapter →" buttons, the Phase 3
completion checklists (`lpa-phase03-checks`, same key and shape), and
the personal-notes box loading its stored text on open (the save path
already works — it is delegated). The Phase 3 "final integrated
assessment" button's inline `onclick` (which would throw once chapters
load asynchronously) is replaced at init with a handler that opens
chapter 30 first, then scrolls to `c30-26`.

## Boundaries

- **001 / 002:** 001 (Worker C) creates 13 tables + `schema_migrations`
  + `rate_limits`. 002 (Worker C, copied here) creates `chapters` only,
  no seeds. Apply 001 first.
- **Product seeding:** the `all-phases-2-20` product row is seeded by
  Phase 1's `scripts/seed.mjs` (idempotent upsert), not by any
  migration. `POST /api/payments/create-order` answers 500
  `product_unavailable` until it exists.
- **No content changes:** the import is byte-identical or it fails (the
  upsert runs in one transaction; verification re-reads every stored row
  and compares bytes + SHA-256; a mismatch rolls everything back).
  Lesson text is never edited, shortened or translated by Phase 2.
- **No secrets:** `.env.example` lists names only. No real Razorpay
  keys, no real card/payment details, no test secrets in the repo. The
  integration test uses a local-only disposable database role.
