// email.js — transactional email via Resend (ARCHITECTURE.md §8, decision 7).
// Free tier: 3,000 emails/month, max 100/day. If RESEND_API_KEY is unset,
// the mailer is a no-op that reports { sent: false, reason: 'no_resend_key' }
// and the auth endpoints still succeed with their generic messages — the
// caller must configure Resend before real users can verify or reset.
// The mailer is injected into handlers (ctx.mailer) so tests can use a fake.
// Plain, readable wording; no invented claims.

import { Resend } from 'resend';

export function createMailer({ apiKey = process.env.RESEND_API_KEY, from = process.env.EMAIL_FROM } = {}) {
  if (!apiKey) {
    return {
      configured: false,
      async send() {
        return { sent: false, reason: 'no_resend_key' };
      },
    };
  }
  const resend = new Resend(apiKey);
  return {
    configured: true,
    async send({ to, subject, html, text }) {
      const { data, error } = await resend.emails.send({
        from: from || 'Legal Practice Academy <no-reply@example.com>',
        to,
        subject,
        html,
        text,
      });
      if (error) throw new Error(`Resend error: ${error.message}`);
      return { sent: true, id: data?.id };
    },
  };
}

export function verificationEmail({ appUrl, token, displayName }) {
  // The link goes to the verify-email PAGE (verify-email.html), which
  // calls GET /api/auth/verify-email?token= and shows the result in plain
  // language. The API endpoint still works directly (old mailed links and
  // the page's fetch both use it) — it just is not what the email links to.
  const link = `${appUrl}/verify-email?token=${encodeURIComponent(token)}`;
  const name = displayName ? ` ${displayName}` : '';
  return {
    subject: 'Verify your Legal Practice Academy account',
    text: `Hello${name},\n\nThank you for creating a Legal Practice Academy account. Please verify your email address by opening this link (it works once, for 24 hours):\n\n${link}\n\nIf you did not create this account, you can ignore this email.\n\nLegal Practice Academy`,
    html: `<p>Hello${name},</p><p>Thank you for creating a Legal Practice Academy account. Please verify your email address by opening this link (it works once, for 24 hours):</p><p><a href="${link}">${link}</a></p><p>If you did not create this account, you can ignore this email.</p><p>Legal Practice Academy</p>`,
  };
}

export function passwordResetEmail({ appUrl, token }) {
  const link = `${appUrl}/api/auth/reset-password?token=${encodeURIComponent(token)}`;
  return {
    subject: 'Reset your Legal Practice Academy password',
    text: `Hello,\n\nSomeone asked to reset the password for your Legal Practice Academy account. Open this link to choose a new password (it works once, for 1 hour):\n\n${link}\n\nIf you did not ask for this, you can ignore this email — your password will not change.\n\nLegal Practice Academy`,
    html: `<p>Hello,</p><p>Someone asked to reset the password for your Legal Practice Academy account. Open this link to choose a new password (it works once, for 1 hour):</p><p><a href="${link}">${link}</a></p><p>If you did not ask for this, you can ignore this email — your password will not change.</p><p>Legal Practice Academy</p>`,
  };
}

export function ownerSetupEmail({ appUrl, token }) {
  const link = `${appUrl}/api/auth/complete-setup?token=${encodeURIComponent(token)}`;
  return {
    subject: 'Set up the Legal Practice Academy owner account',
    text: `Hello,\n\nThis email address was chosen as the first Owner account for Legal Practice Academy. Open this link once, within 24 hours, to set the owner password:\n\n${link}\n\nIf you were not expecting this, please ignore it.\n\nLegal Practice Academy`,
    html: `<p>Hello,</p><p>This email address was chosen as the first Owner account for Legal Practice Academy. Open this link once, within 24 hours, to set the owner password:</p><p><a href="${link}">${link}</a></p><p>If you were not expecting this, please ignore it.</p><p>Legal Practice Academy</p>`,
  };
}

// Purchase receipt (Phase 2's receipt template, adapted onto the Phase 1
// generic mailer). In test mode the receipt says so plainly — no real money
// moved. Email must NEVER break a payment: callers send it best-effort.
export function receiptEmail({ name, orderId, paymentId, amountPaise, mode = 'test' }) {
  const rupees = (amountPaise / 100).toFixed(2);
  const testNote =
    mode === 'test'
      ? '\nTEST MODE — no real money moved. This was a Razorpay test payment.\n'
      : '\n';
  const subject = `Your Legal Practice Academy unlock — ₹${rupees} (Order ${orderId})`;
  const text =
    `Dear ${name || 'learner'},\n\n` +
    `Thank you — your one-time payment of ₹${rupees} is confirmed.\n` +
    `You now have access to all of phases 2–20 of the Civil Practice course.\n\n` +
    `Order: ${orderId}\nPayment: ${paymentId}\n` +
    testNote +
    `\nIf you did not make this payment, reply to this email at once.\n\n` +
    `Legal Practice Academy\n`;
  return { subject, text };
}
