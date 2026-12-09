// config.js — one place that reads environment variables (names only).
// No secret value is ever logged or returned. See .env.example.

export function loadConfig(env = process.env) {
  const appUrl = env.APP_URL || 'http://localhost:3000';
  return {
    appUrl,
    databaseUrl: env.DATABASE_URL || '',
    ownerEmail: (env.OWNER_EMAIL || '').trim().toLowerCase() || null,
    sessionCookieName: env.SESSION_COOKIE_NAME || 'lpa_session',
    sessionCookieSecure: !appUrl.startsWith('http://localhost'),
    resendApiKey: env.RESEND_API_KEY || '',
    emailFrom: env.EMAIL_FROM || '',
    razorpayMode: env.RAZORPAY_MODE || 'test',
    razorpayKeyId: env.RAZORPAY_KEY_ID || '',
    razorpayKeySecret: env.RAZORPAY_KEY_SECRET || '',
    razorpayWebhookSecret: env.RAZORPAY_WEBHOOK_SECRET || '',
    contentBase: env.CONTENT_BASE || '',
  };
}
