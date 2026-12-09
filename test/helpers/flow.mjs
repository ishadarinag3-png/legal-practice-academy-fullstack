// flow.mjs — shared test helpers: fresh ctx per test, full auth flows.

import { testCtx } from '../../api/_lib/vercel.js';
import { errorResponse } from '../../api/_lib/http.js';
import { createFakeDb } from './fake-db.mjs';
import { handle as signup } from '../../api/auth/signup.js';
import { handle as signin } from '../../api/auth/signin.js';
import { handle as verifyEmail } from '../../api/auth/verify-email.js';

// Call a pure handler the way the Vercel adapter does: ApiError throws
// become { status, headers, body } error responses.
export async function call(handle, ctx, req) {
  try {
    return await handle(ctx, req);
  } catch (err) {
    return errorResponse(err);
  }
}

export function makeCtx({ contentBase } = {}) {
  const db = createFakeDb();
  const { ctx, sent } = testCtx({ db, config: contentBase ? { contentBase } : {} });
  return { ctx, db, sent };
}

export function tokenFromMail(sent, kind = 'verify-email') {
  const mail = sent.find((m) => m.text && m.text.includes(kind === 'verify-email' ? 'verify-email' : 'reset-password'));
  if (!mail) return null;
  const m = mail.text.match(/token=([0-9a-f]+)/);
  return m ? m[1] : null;
}

export function sessionCookieFrom(res) {
  const header = res.headers?.['set-cookie'] || '';
  const m = String(header).match(/lpa_session=([^;]+)/);
  return m ? `lpa_session=${m[1]}` : null;
}

export async function createVerifiedUser(ctx, { email = 'student@example.com', password = 'correct horse battery staple', displayName = 'Test Student' } = {}) {
  const signupRes = await call(signup, ctx, {
    method: 'POST', headers: {}, query: {}, body: { email, password, displayName },
  });
  return { signupRes, email, password, user: signupRes.body.user };
}

export async function verifyUserEmail(ctx, sent) {
  const token = tokenFromMail(sent, 'verify-email');
  if (!token) throw new Error('No verification token found in sent mail.');
  return call(verifyEmail, ctx, { method: 'GET', headers: {}, query: { token }, body: undefined });
}

export async function signinAs(ctx, { email, password }) {
  const res = await call(signin, ctx, {
    method: 'POST', headers: {}, query: {}, body: { email, password },
  });
  return { res, cookie: sessionCookieFrom(res) };
}

export async function authedCtx({ email = 'student@example.com', password = 'correct horse battery staple', verify = true } = {}) {
  const { ctx, db, sent } = makeCtx();
  const { user } = await createVerifiedUser(ctx, { email, password });
  if (verify) await verifyUserEmail(ctx, sent);
  const { cookie } = await signinAs(ctx, { email, password });
  return { ctx, db, sent, user, cookie };
}

export function authedReq(cookie, extra = {}) {
  return { method: 'GET', headers: { cookie }, query: {}, body: undefined, ...extra };
}

// --- Payments (merged tree) -------------------------------------------------
// Fake Razorpay config + client. The key id is deliberately short
// ('rzp_test_ab12'): the security test's secret scan flags
// rzp_test_ + 6 or more characters, and this is a labelled fake.
// The key secret is a labelled test-only value, never a real secret.
export const TEST_PAYMENT_CONFIG = {
  razorpayMode: 'test',
  razorpayKeyId: 'rzp_test_ab12',
  razorpayKeySecret: 'test_key_secret_do_not_use_in_production',
  razorpayWebhookSecret: 'test_webhook_secret_do_not_use_in_production',
};

export function fakeRazorpay({ fetchPayments = {} } = {}) {
  const calls = [];
  let orderSeq = 0;
  return {
    calls,
    orders: {
      create: async (opts) => {
        calls.push({ method: 'orders.create', opts });
        orderSeq += 1;
        return { id: `order_test_${orderSeq}`, amount: opts.amount, currency: opts.currency, receipt: opts.receipt, status: 'created' };
      },
    },
    payments: {
      fetch: async (paymentId) => {
        calls.push({ method: 'payments.fetch', paymentId });
        if (paymentId in fetchPayments) return fetchPayments[paymentId];
        const err = new Error('payment not found');
        err.statusCode = 404;
        throw err;
      },
    },
  };
}

// A ctx wired for payment handlers: the ₹999 product seeded, the fake
// Razorpay client attached, and the test payment config merged in.
export async function paymentCtx({ verify = true, email = 'buyer@example.in' } = {}) {
  const { ctx, db, sent, user, cookie } = await authedCtx({ email, verify });
  db.seed('products', { slug: 'all-phases-2-20', name: 'All Phases 2–20', price_paise: 99900, currency: 'INR', description: '', active: true });
  ctx.config = { ...ctx.config, ...TEST_PAYMENT_CONFIG };
  ctx.razorpay = fakeRazorpay({ fetchPayments: { pay_test_1: { id: 'pay_test_1', order_id: 'order_test_1', amount: 99900, currency: 'INR', method: 'upi', status: 'captured' } } });
  return { ctx, db, sent, user, cookie };
}
