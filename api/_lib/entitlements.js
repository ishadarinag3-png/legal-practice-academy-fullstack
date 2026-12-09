// entitlements.js — the single source of truth for "has this user paid?".
// The answer always comes from the `unlocks` table. It is never taken from
// the browser, never from a cookie, and never from localStorage — so an
// unlock follows the user across sign-ins and devices, and a refund/
// revocation takes effect immediately.
// The canonical user shape in the merged tree is Phase 1's camelCase
// (api/_lib/auth.js getSessionUser); see api/_lib/payments.js.

export const PRODUCT_SLUG = 'all-phases-2-20';
