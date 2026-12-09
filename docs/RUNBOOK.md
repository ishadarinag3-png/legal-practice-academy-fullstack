# RUNBOOK — Phase 1 owner operations

Plain-language steps for the owner (or the parent on the owner's behalf).
No code editing is needed for any of these. Secrets are never pasted into
chat, email, or any file — they go into Vercel's dashboard only.

## 1. Create the Neon database (once)

1. Go to [neon.tech](https://neon.tech) and sign up with the owner's email
   (free plan, no card needed).
2. Create a project named `legal-practice-academy`, region **Singapore
   (`aws-ap-southeast-1`)** — verified available for free projects
   (docs/VERIFICATION-NV.md, NV5). Postgres is available in every Neon
   region; Singapore is the closest to Punjab.
3. In the project, create a database named `lpa` (or keep the default).
4. Open the **Connect** dialog, choose the **pooled** connection string
   (the host ends in `-pooler`), and copy it.
5. In Vercel (project `legal-practice-academy-preview` → Settings →
   Environment Variables), set `DATABASE_URL` to that string, for
   **Preview** and **Production** separately. Never paste it into chat.
6. Create a **`dev` branch** of the Neon project for preview deployments
   (Neon dashboard → Branches → Create branch). Its connection string goes
   into the Preview env vars; the `main` branch string goes into Production.

## 2. Create the Resend account (once, for emails)

1. Sign up at [resend.com](https://resend.com) (free: 3,000 emails/month,
   max 100/day, no card).
2. Verify a sending domain (or use Resend's test domain while testing).
3. Create an API key and set `RESEND_API_KEY` + `EMAIL_FROM` in Vercel
   env vars (Preview + Production).
4. Without these keys, sign-up and password reset still work, but no
   verification/reset email is sent (`emailSent: false` in the response).

## 3. Set the remaining Vercel env vars (once)

Copy the names from `.env.example` (values only in Vercel, never in a file):

- `APP_URL` — `https://legal-practice-academy-preview.vercel.app`
- `OWNER_EMAIL` — the owner's email (first Owner account; see §4)
- `SESSION_COOKIE_NAME` — `lpa_session`
- `BLOB_READ_WRITE_TOKEN` — from Vercel Storage → Blob (for daily backups)
- `CRON_SECRET` — any long random string you invent; set the same value in
  the Vercel Cron configuration for `/api/admin/backup`
- `RAZORPAY_*` — Phase 2 only (Worker D). Leave unset in Phase 1.

## 4. First Owner account (once)

1. Set `OWNER_EMAIL` in Vercel (or pass it to the seed script locally).
2. Run `DATABASE_URL='…' OWNER_EMAIL='owner@example.com' npm run seed`.
   The script prints a **one-time setup token** ONCE. Deliver it to the
   owner securely (in person, or an encrypted message) and then delete the
   output. Never commit it, never paste it into chat logs.
3. The owner opens
   `https://legal-practice-academy-preview.vercel.app/api/auth/complete-setup?token=…`
   — in practice the setup page posts `{ token, password }` to that
   endpoint — and sets the owner password (min 8 characters). The link
   works once, for 24 hours. After that the owner signs in normally.
   (Nit N2: today the link returns JSON from the API, not a page — the
   owner needs the setup page, or must POST the token + password
   directly. A Phase 3 account page will wrap this.)

## 5. Deploy the backend (each release)

1. `npm run migrate` against the target database (Preview → `dev` branch,
   Production → `main` branch). Re-running is a no-op for applied files.
   Never edit a migration after it has been applied — write a new numbered
   file instead.
   **003_roles.sql needs a superuser/owner role** (it creates/alters the
   `lpa_app` role): run it as the database owner, or it fails loudly with
   a clear message (N14). Without `LPA_APP_PASSWORD` it is skipped and the
   API runs as the owner role — recorded, not hidden.
2. `npm run seed` (idempotent — safe to re-run; it will not duplicate the
   product row or the owner account).
3. `npm run import-content` (idempotent; re-verifies SHA-256 every run).
4. Push to the preview repo; the parent verifies the preview deployment
   (health endpoint, sign-up → verify → sign-in → sign-out).

## 6. Check the daily backup (monthly, 2 minutes)

1. Open Vercel Storage → Blob and find the newest
   `lpa-backup-YYYY-MM-DDTHH-MM-SS-…json.gz` file. Its date should be
   yesterday (the cron runs at 02:00 UTC daily).
2. If there is no `BLOB_READ_WRITE_TOKEN` configured, the backup FAILS
   LOUDLY instead of writing anywhere — there is no local-file fallback
   (a file written to function disk would be discarded when the
   invocation ends). A missing backup means: set the token in Vercel env
   vars, redeploy, and trigger `POST /api/admin/backup` once as the owner
   to confirm it lands in Blob. Never look for a `backups/` folder — it
   does not exist in this tree.
3. If the newest backup is older than 2 days, tell the build team.
4. The backup's row counts are logged by the backup endpoint; spot-check
   that `users`/`products`/`chapters` counts look plausible.
5. **Restore drill (Phase 5, then yearly):** restore the latest backup
   into a fresh Neon branch with
   `DATABASE_URL='…' node scripts/restore.mjs <file> --force` and check
   the row counts match. A backup that has never been restored is not a
   backup.

## 7. Rotate a secret (whenever one may have leaked)

1. Generate the new value in the provider's dashboard (Neon: reset the
   database password / rotate the connection string; Resend: create a new
   API key and delete the old one; Razorpay: regenerate keys — Phase 2).
2. Set the new value in Vercel env vars (Preview + Production).
3. Redeploy the project (Vercel → Deployments → Redeploy) so the functions
   pick it up.
4. Delete/revoke the old value in the provider's dashboard.
5. If a database password leaked, also delete all sessions so any stolen
   session stops working: run
   `DELETE FROM sessions;` against the database (owner only, via the Neon
   SQL editor). Every user will need to sign in again — that is the point.

## 8. Lockouts and failed sign-ins (when a user is stuck)

- A user locked out after 5 wrong passwords waits 15 minutes; the lock
  clears itself. There is no manual unlock in Phase 1 (admin GUI is
  Phase 3). If it is urgent, the build team can delete that user's rows
  from `login_attempts` in the Neon SQL editor:
  `DELETE FROM login_attempts WHERE email = 'user@example.com';`
- Five wrong tries lock the account for 15 minutes (same rule as the
  Academy app). This is by design, not a bug.

## 9. What to check monthly (10 minutes, after go-live)

1. Vercel dashboard: function usage well under the allowance.
2. Neon dashboard: storage well under 1 GB, compute well under
   100 CU-hours.
3. Resend dashboard: emails well under 3,000/month.
4. Newest backup file exists and is dated yesterday.
5. Razorpay dashboard (Phase 2+): settlements arrived; failed payments reviewed.

If any check is over 70% of its limit, tell the build team — the fix is a
small upgrade, not a rebuild.
