// vercel.js — adapts a pure handler (ctx, req) => response to a Vercel
// Serverless Function (req, res). The pure handler is what tests import.
// The adapter only does transport work: JSON body parsing, query parsing,
// cookie forwarding, and error serialisation. It never decides entitlements.

import { getDb } from './db.js';
import { loadConfig } from './config.js';
import { createMailer } from './email.js';
import { errorResponse } from './http.js';

function readRawBody(req) {
  return new Promise((resolve) => {
    if (req.body !== undefined && req.body !== null) {
      resolve(typeof req.body === 'string' ? req.body : JSON.stringify(req.body));
      return;
    }
    let raw = '';
    req.on('data', (chunk) => {
      raw += chunk;
    });
    req.on('end', () => resolve(raw));
  });
}

export function vercelAdapter(handle, { needsDb = true } = {}) {
  return async (req, res) => {
    const config = loadConfig();
    const ctx = {
      config,
      db: needsDb ? getDb() : null,
      mailer: createMailer({ apiKey: config.resendApiKey, from: config.emailFrom }),
      now: () => new Date(),
    };
    try {
      const isStateChanging = ['POST', 'PUT', 'PATCH', 'DELETE'].includes((req.method || 'GET').toUpperCase());
      // Read the request body ONCE as raw text. The JSON body is parsed
      // from that text; the raw bytes are also passed through as
      // req.rawBody, because the webhook handler verifies its signature
      // over the EXACT bytes Razorpay sent — parsing and re-serialising
      // JSON would change those bytes. Tests pass req.rawBody directly
      // (and req.body as the parsed object).
      let rawText = '';
      if (req.rawBody !== undefined && req.rawBody !== null) {
        rawText = Buffer.isBuffer(req.rawBody) ? req.rawBody.toString('utf8') : String(req.rawBody);
      } else if (isStateChanging) {
        rawText = await readRawBody(req);
      }
      let body;
      if (isStateChanging) {
        if (req.body !== undefined && req.body !== null && typeof req.body !== 'string') {
          body = req.body;
        } else if (rawText) {
          try {
            body = JSON.parse(rawText);
          } catch {
            body = undefined;
          }
        }
      }
      const rawBody = rawText ? Buffer.from(rawText, 'utf8') : null;
      const request = {
        method: req.method || 'GET',
        headers: req.headers || {},
        query: req.query || {},
        params: req.params || {},
        body,
        rawBody,
        ip: req.headers?.['x-forwarded-for']?.split(',')[0]?.trim() || req.socket?.remoteAddress || null,
      };
      const result = await handle(ctx, request);
      const headers = result.headers || {};
      for (const [k, v] of Object.entries(headers)) res.setHeader(k, v);
      res.status(result.status).json(result.body);
    } catch (err) {
      const result = errorResponse(err);
      for (const [k, v] of Object.entries(result.headers)) res.setHeader(k, v);
      res.status(result.status).json(result.body);
    }
  };
}

// Test helper: build a ctx with a fake db and a recording mailer.
export function testCtx({ db, mailer, config = {} } = {}) {
  const base = loadConfig({ ...process.env, APP_URL: 'http://localhost:3000' });
  const sent = [];
  return {
    ctx: {
      config: { ...base, ...config },
      db,
      mailer: mailer || {
        configured: true,
        async send(msg) {
          sent.push(msg);
          return { sent: true, id: 'test-mail-1' };
        },
      },
      now: () => new Date('2026-12-09T12:00:00.000Z'),
    },
    sent,
  };
}
