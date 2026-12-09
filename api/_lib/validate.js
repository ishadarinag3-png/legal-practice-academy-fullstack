// validate.js — zod input validation (ARCHITECTURE.md §9.3).
// Every endpoint validates its body and URL parameters against a schema.
// Unknown fields are rejected (.strict()), IDs are validated before any query.

import { z } from 'zod';
import { badRequest } from './http.js';

export function parseBody(schema, body) {
  const result = schema.safeParse(body);
  if (!result.success) {
    const first = result.error.issues[0];
    throw badRequest(
      `Invalid request: ${first.path.join('.') || 'body'} — ${first.message}`,
      'validation_error',
    );
  }
  return result.data;
}

export function parseParams(schema, params) {
  const result = schema.safeParse(params);
  if (!result.success) {
    const first = result.error.issues[0];
    throw badRequest(
      `Invalid request: ${first.path.join('.') || 'params'} — ${first.message}`,
      'validation_error',
    );
  }
  return result.data;
}

export const emailSchema = z.string().trim().toLowerCase().email('Enter a valid email address.').max(254);
export const passwordSchema = z
  .string()
  .min(8, 'Password must be at least 8 characters.')
  .max(128, 'Password must be at most 128 characters.');
export const displayNameSchema = z.string().trim().min(1).max(100).optional();
export const chapterNoSchema = z.number().int().min(1).max(200);
export const chapterNoParamSchema = z.object({
  n: z.string().regex(/^\d+$/, 'Chapter number must be an integer.').transform(Number).refine((n) => n >= 1 && n <= 200, 'Chapter number must be between 1 and 200.'),
});

// GET /api/content/phase/:n — strict on purpose (Phase 3): unknown query
// fields are rejected, unlike the older chapter param schema.
export const phaseNoParamSchema = z.object({
  n: z.string().regex(/^\d+$/, 'Phase number must be an integer.').transform(Number).refine((n) => n >= 1 && n <= 20, 'Phase number must be between 1 and 20.'),
}).strict();

export const signupSchema = z.object({
    email: emailSchema,
    password: passwordSchema,
    displayName: displayNameSchema,
  }).strict();

export const signinSchema = z.object({
  email: emailSchema,
  password: z.string().min(1, 'Password is required.').max(128),
}).strict();

export const forgotPasswordSchema = z.object({ email: emailSchema }).strict();

export const resetPasswordSchema = z.object({
  token: z.string().min(1, 'Reset token is required.').max(256),
  password: passwordSchema,
}).strict();

export const completeSetupSchema = z.object({
  token: z.string().min(1, 'Setup token is required.').max(256),
  password: passwordSchema,
  displayName: displayNameSchema,
}).strict();

export const verifyEmailQuerySchema = z.object({
  token: z.string().min(1, 'Verification token is required.').max(256),
});

export const progressPutSchema = z.object({
  completedChapters: z.array(chapterNoSchema).max(200).optional().default([]),
  // studySeconds: seconds studied today (per-day total the browser reports).
  studySeconds: z.number().int().min(0).max(86400).optional(),
  // lpa-phase03-checks style per-chapter checklists are stored as progress
  // rows too (completed=true); the key itself is never renamed (see README).
  lastChapter: chapterNoSchema.optional(),
}).strict();

export const bookmarksPostSchema = z.object({
  chapterNo: chapterNoSchema,
  // sectionId is null for a chapter-level bookmark ("Bookmark chapter");
  // a string for a section bookmark. An empty string is still rejected.
  // (Phase 3, migration 004: bookmarks.section_id is nullable.)
  sectionId: z.string().trim().min(1).max(120).nullable(),
}).strict();

export const bookmarksDeleteSchema = z.object({
  chapterNo: chapterNoSchema,
  sectionId: z.string().trim().min(1).max(120).nullable(),
}).strict();

export const notesPutSchema = z.object({
  chapterNo: chapterNoSchema,
  body: z.string().max(20000),
}).strict();

// POST /api/payments/verify — Razorpay Checkout's answer, forwarded by the
// browser. All three fields are Razorpay ids/signatures; the server checks
// them, the browser is never trusted.
export const verifyBodySchema = z.object({
  razorpay_order_id: z.string().min(1).max(128),
  razorpay_payment_id: z.string().min(1).max(128),
  razorpay_signature: z.string().min(1).max(256),
}).strict();

// --- Admin GUI (Phase 3, Worker A) ------------------------------------------
// Every admin body schema is .strict(): unknown fields (including any
// client-supplied role/permission flag) are rejected. Query schemas are
// NOT strict — list endpoints accept only the documented params and ignore
// anything else, so a stray query param can never break a dashboard call.

export const adminUserIdParamSchema = z.object({
  id: z.string().uuid('User id must be a UUID.'),
});

export const adminRoleChangeSchema = z.object({
  role: z.enum(['user', 'admin', 'owner']),
}).strict();

export const entitlementGrantSchema = z.object({
  userId: z.string().uuid('User id must be a UUID.'),
  productSlug: z.string().min(1).max(100).optional().default('all-phases-2-20'),
  reason: z.string().trim().max(500).optional(),
}).strict();

export const entitlementRevokeSchema = z.object({
  userId: z.string().uuid('User id must be a UUID.'),
  productSlug: z.string().min(1).max(100).optional().default('all-phases-2-20'),
  reason: z.string().trim().max(500).optional(),
}).strict();

// Price in paise (integer). Sane bounds: ₹1 (100 paise) to ₹1,00,000
// (10,000,000 paise). A price change applies to NEW orders only — orders
// and payments store amount_paise at creation, so past records never move.
export const adminPriceUpdateSchema = z.object({
  pricePaise: z.number().int().min(100, 'Price must be at least ₹1 (100 paise).').max(10000000, 'Price must be at most ₹1,00,000.'),
  slug: z.string().min(1).max(100).optional().default('all-phases-2-20'),
}).strict();

export const adminListQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(10000).optional().default(1),
  limit: z.coerce.number().int().min(1).max(100).optional().default(20),
  q: z.string().trim().max(254).optional(),
});

export const adminPaymentsQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(10000).optional().default(1),
  limit: z.coerce.number().int().min(1).max(100).optional().default(20),
  status: z.enum(['captured', 'failed', 'refunded']).optional(),
});

export const adminAuditQuerySchema = z.object({
  page: z.coerce.number().int().min(1).max(10000).optional().default(1),
  limit: z.coerce.number().int().min(1).max(100).optional().default(20),
  action: z.string().trim().min(1).max(100).optional(),
  actor: z.string().uuid('Actor id must be a UUID.').optional(),
});
