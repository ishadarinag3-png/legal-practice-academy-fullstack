// GET / PUT /api/admin/products — view/change the unlock price
// (Phase 3, Worker A).
// GET: owner and admin roles. PUT: owner only — the price is money, and
// only the owner changes it.
// A price change applies to NEW orders only and NEVER retroactively
// changes past payments: orders and payments store amount_paise at the
// moment they are created, and this handler updates only the products row
// (the next create-order reads the new price from the table). Every price
// change is audit-logged (admin.price_changed, with from/to paise).

import { vercelAdapter } from '../_lib/vercel.js';
import { ok, ApiError, checkOrigin, notFound } from '../_lib/http.js';
import { parseBody, adminPriceUpdateSchema } from '../_lib/validate.js';
import { getProduct } from '../_lib/payments.js';
import { requireAdmin } from '../_lib/admin.js';
import { audit } from '../_lib/audit.js';

function shape(p) {
  return {
    id: p.id,
    slug: p.slug,
    name: p.name,
    price_paise: p.price_paise,
    currency: p.currency,
    description: p.description,
    active: p.active,
  };
}

export async function handle(ctx, req) {
  const method = (req.method || 'GET').toUpperCase();
  if (method === 'GET') {
    await requireAdmin(ctx, req, ['owner', 'admin']);
    const { rows } = await ctx.db.query(
      'SELECT id, slug, name, price_paise, currency, description, active FROM products ORDER BY slug ASC',
    );
    return ok({ products: rows.map(shape) });
  }
  if (method !== 'PUT') {
    throw new ApiError(405, 'method_not_allowed', 'Use GET to view prices or PUT to change a price.');
  }
  checkOrigin(ctx, req);
  const actor = await requireAdmin(ctx, req, ['owner']);
  const { pricePaise, slug } = parseBody(adminPriceUpdateSchema, req.body);
  const product = await getProduct(ctx.db, slug);
  if (!product) throw notFound('No such product.');
  // Capture the old price BEFORE the update: some db layers return the
  // same row object the update then mutates, which would make the audit
  // record from_paise === to_paise.
  const fromPaise = product.price_paise;
  const { rows } = await ctx.db.query(
    `UPDATE products SET price_paise = $1 WHERE slug = $2
     RETURNING id, slug, name, price_paise, currency, description, active`,
    [pricePaise, slug],
  );
  if (rows.length === 0) throw notFound('No such product.');
  await audit(ctx.db, {
    actorUserId: actor.id,
    action: 'admin.price_changed',
    targetType: 'product',
    targetId: slug,
    detail: { from_paise: fromPaise, to_paise: pricePaise },
  });
  return ok({ product: shape(rows[0]) });
}

export default vercelAdapter(handle);
