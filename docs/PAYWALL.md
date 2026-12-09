# The ₹999 Paywall — how it works (Phase 2, TEST mode)

*Written in plain language for the owner. The technical contract lives in
`docs/CONTRACT-NOTES.md`; the test evidence in `docs/TEST-REPORT.md`.*

## The rule (decided by the owner, not changeable here)

- **Phase 1 (chapters 1–20) is FREE.** No sign-in, no payment, instant.
- **Phases 2–20 are LOCKED** — including phases 2–4, which are already
  written and were previously open on the site.
- **₹999, one time, unlocks ALL of phases 2–20.** One payment, not one
  payment per phase.
- The unlock belongs to the **buyer's account** (recorded in the
  database). It is **not** one shared password for everyone, and it
  follows the buyer across devices and sign-ins.

## What the buyer sees

1. The buyer reads Phase 1 freely. Everywhere else — the chapter list,
   the chapter selector, a direct link to chapter 21 or later — they see
   a clear panel: **"Locked — ₹999 unlocks all phases 2–20"**, with a
   **"Sign in"** button (if signed out) or an **"Unlock all phases 2–20
   — ₹999"** button (if signed in). No lesson text is shown: no section
   headings, no questions, no answers. Only the chapter title (which was
   already public in the roadmap) and the section/MCQ counts.
2. The buyer signs in (or creates an account with email + password).
   The account must have a **verified email**, so receipts and refunds
   can reach them.
3. The buyer clicks unlock. A Razorpay payment form opens (in TEST mode
   it is a practice form — no real money moves). They pay ₹999 by UPI or
   card.
4. The payment succeeds. The chapter opens immediately, and every
   locked chapter opens from then on — on this phone, on another phone,
   after signing out and back in. Their reading progress, bookmarks and
   notes keep working exactly as before.

## What the server checks (the buyer never sees this)

A lock that only hides chapters in the browser is not a lock — anyone
could download the chapter files directly. So Phase 2 moved chapters
21–40 **out of the public files and into the database**, and the server
checks every single request:

1. **The price comes from the database, never the browser.** When the
   buyer clicks unlock, the browser sends an empty request. The server
   reads ₹999 (99,900 paise) from the `products` table and creates the
   Razorpay order itself. A tampered browser cannot change the price.
2. **The payment signature is checked on the server.** Razorpay's answer
   comes back to the browser, which forwards it. The server re-computes
   the HMAC-SHA256 signature with the Key Secret (which never leaves the
   server). A forged answer fails here and unlocks nothing.
3. **The webhook is the source of truth.** Razorpay separately tells the
   server directly (`POST /api/payments/webhook`). The server checks that
   message's signature over the raw bytes, then — inside one database
   transaction — records the payment and the unlock together. A payment
   can never be recorded without its unlock, or vice versa.
4. **Every chapter fetch is checked again.** `GET /api/content/chapter/25`
   looks up the session cookie, then the `unlocks` table. Signed out →
   **401**. Signed in but not unlocked → **403 with no content bytes at
   all**. Unlocked → the exact chapter text from the database.
5. **Repeats are harmless.** Paying twice, or Razorpay sending the same
   webhook twice, cannot create a second payment row or a second unlock
   row — the database refuses duplicates (`UNIQUE` constraints), and the
   server treats a repeat as "already done".

## What is stored

- **Users:** email, password hash (scrypt — never plain text), display
  name, whether the email is verified.
- **Sessions:** server-side rows; the browser holds only a random token
  in a secure cookie it cannot read with JavaScript.
- **Products:** one row — `all-phases-2-20`, 99,900 paise, INR.
- **Orders:** one row per checkout attempt (Razorpay order id, amount,
  status: created / paid / failed / refunded).
- **Payments:** one row per Razorpay payment (payment id, amount, method,
  status, the raw Razorpay message for audit).
- **Unlocks:** one row per user per product (who, what, which order,
  when; a refund marks it revoked).
- **Chapters:** all 200 chapter rows (title, phase, status, counts) and
  the full text of chapters 21–40, each with its SHA-256 hash so any
  change is detectable. Chapters 1–20 keep their text in the public
  files; chapters 41–200 have no text yet and the API says so honestly.
- **Audit log:** every unlock granted/revoked, every rejected signature,
  every refund — append-only.
- **What is NEVER stored:** card numbers, UPI ids, CVVs, or any payment
  detail. Razorpay handles the money; the server only ever sees Razorpay's
  order/payment ids and the amounts.

## Test mode — practice payments (no real money)

While `RAZORPAY_MODE=test`, every payment is a practice run. Razorpay
publishes DIFFERENT test-card sets on different pages — both are listed
here with their source pages (verifier FAIL 5; the earlier claim that
`4111` does not appear in Razorpay's docs was wrong — it IS the domestic
Visa test card on the Standard Integration page). Re-check Razorpay's
docs on the day of integration; only a test-mode purchase proves the
path. Any future expiry date, any CVV, on all cards below.

**Hosted / web-integration page**
(`razorpay.com/docs/payments/payment-gateway/web-integration/hosted/integration-steps`,
crawled 2026-12-09 14:58 UTC):

- Visa (domestic): `4100 2800 0000 1007`
- Mastercard (domestic): `5500 6700 0000 1002`
- RuPay: `6527 6589 0000 1005`
- Diners: `3608 2800 0910 07`
- Amex: `3402 5600 0401 007`

**Standard Integration test page**
(`razorpay.com/docs/payments/international-payments/outward-remittances/standard-integration/test-integration`,
crawled 2026-12-09 15:00 UTC):

- Visa (domestic): `4111 1111 1111 1111`
- Mastercard (domestic): `5267 3181 8797 5449`
- Visa (international): `4012 8888 8888 1881`
- Mastercard (international): `5555 5555 5555 4444`

- **Test UPI (succeeds):** `success@razorpay`
- **Test UPI (fails):** `failure@razorpay`

No real money moves, no real card is charged, and no real Razorpay keys
exist anywhere in this phase.

## Switching test → live (exact owner steps)

Do these in order. Nothing here is automatic, and the site must not take
a real payment before step 6 is done.

1. **Start Razorpay KYC early — it takes days.** Create the Razorpay
   account (if there isn't one), and complete live-mode KYC: PAN card,
   bank account details, business/personal documents as Razorpay asks.
   Test mode needs no documents; **live mode does, and approval takes
   days**, so start this before anything else.
2. **Upgrade Vercel to Pro ($20/month).** Selling unlocks is commercial
   use, and Vercel's free Hobby plan is for non-commercial use only.
   Upgrade the `legal-practice-academy-preview` project to Pro **before
   the first real sale**. Test mode stays free.
3. **Add the LIVE keys to Vercel** (never to a file or chat): in the
   Vercel project settings → Environment Variables, set
   `RAZORPAY_KEY_ID` and `RAZORPAY_KEY_SECRET` to the **live** keys
   (they start with `rzp_live_`), and `RAZORPAY_WEBHOOK_SECRET` to the
   secret of a **live-mode** webhook pointing at
   `https://legal-practice-academy-preview.vercel.app/api/payments/webhook`
   with events `payment.captured`, `payment.failed`, `order.paid`,
   `refund.processed` enabled.
4. **Flip the mode:** set `RAZORPAY_MODE=live` in Vercel. The server
   refuses to run if the mode and the key prefix disagree, so a wrong
   combination fails loudly instead of charging wrongly.
5. **One real ₹999 test purchase, then refund it.** Buy the unlock
   yourself with a real card/UPI, check the chapter opens and the unlock
   survives signing out and back in, then refund the ₹999 from the
   Razorpay dashboard and check the chapter locks again. This is the
   only way to prove the live path end to end.
6. **Say "go live" explicitly.** Only after steps 1–5 pass does the
   paywall take real money. Until the owner says so, the site stays in
   test mode.

## Live costs (when real sales start)

- **Vercel Pro: $20/month** — a terms requirement for commercial use,
  not optional.
- **Razorpay: 2% + 18% GST per sale = ₹23.58 on a ₹999 sale.** The
  owner keeps ≈ **₹975.42** per sale. One ₹999 sale pays for about two
  and a half months of Vercel Pro.
- Test mode costs **$0/month** (Neon Free, Resend Free, Vercel Hobby).

## What Phase 2 does NOT do (honest limits)

- **Externally-referenced images stay public.** The chapter HTML itself
  (text, questions, answers, embedded diagrams) is fully locked, but a
  few picture files the chapters link to (`assets/study-figures/*` and
  the chapter SVGs) are still served as public static files. Gating
  them is Phase 4 work. A buyer cannot read a lesson from them — but
  the pictures themselves are reachable by direct link.
- **The phase-3 front-matter block** (title pages / chapter navigator /
  illustrations) is preserved but not yet served to unlocked users — it
  needs a phase-level content endpoint (Phase 3/4 decision).
- **No live check has been run yet.** No real Neon database, no real
  Razorpay test account, no live browser check — those are the parent
  coordinator's steps, after this code is merged and deployed. See
  `docs/TEST-REPORT.md` for exactly what was and was not verified.
