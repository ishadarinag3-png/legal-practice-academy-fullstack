// fake-db.mjs — in-memory stand-in for the { query, transaction } db shape.
// It implements ONLY the SQL statements the Phase 1 handlers actually issue
// (see the match table below), with the same parameterised semantics: values
// are matched literally, so an injection string like "' OR '1'='1" matches
// no user. Anything it does not recognise throws, so a handler that issues
// unexpected SQL fails loudly instead of passing silently.
// Real-Postgres behaviour (migrations, constraints, concurrency) is covered
// by test/integration.test.mjs when DATABASE_URL is set.

import crypto from 'node:crypto';

const TABLES = [
  'users', 'sessions', 'products', 'orders', 'payments', 'unlocks',
  'progress', 'bookmarks', 'notes', 'study_stats', 'chapters',
  'password_resets', 'login_attempts', 'audit_log', 'rate_limits',
  'schema_migrations',
];

function norm(sql) {
  return sql.replace(/\s+/g, ' ').trim();
}

function isoNow() {
  return new Date().toISOString();
}

export class FakeDb {
  constructor() {
    this.tables = Object.fromEntries(TABLES.map((t) => [t, []]));
  }

  // Direct row insert for test setup (bypasses SQL).
  seed(table, row) {
    const full = { id: crypto.randomUUID(), created_at: isoNow(), updated_at: isoNow(), ...row };
    this.tables[table].push(full);
    return full;
  }

  snapshot() {
    return JSON.parse(JSON.stringify(this.tables));
  }

  restore(snap) {
    this.tables = JSON.parse(JSON.stringify(snap));
  }

  async transaction(fn) {
    const snap = this.snapshot();
    try {
      return await fn(this);
    } catch (err) {
      this.restore(snap);
      throw err;
    }
  }

  async query(sql, params = []) {
    const q = norm(sql);

    // --- health ---
    if (q === 'SELECT 1') return { rows: [{ '?column?': 1 }], rowCount: 1 };

    // --- users ---
    if (q.startsWith('SELECT id FROM users WHERE email = $1')) {
      const rows = this.tables.users.filter((u) => u.email === params[0]);
      return { rows: rows.map((u) => ({ id: u.id })), rowCount: rows.length };
    }
    if (q.startsWith('SELECT id, email, password_hash, display_name, role, email_verified_at FROM users WHERE email = $1')) {
      const rows = this.tables.users.filter((u) => u.email === params[0]);
      return { rows, rowCount: rows.length };
    }
    if (q.startsWith('SELECT id, role, password_hash FROM users WHERE id = $1')) {
      const rows = this.tables.users.filter((u) => u.id === params[0]);
      return { rows, rowCount: rows.length };
    }
    if (q.startsWith('SELECT id, email, display_name, role, email_verified_at') && q.includes('FROM users WHERE id = $1')) {
      // Single-user lookup by id (getSessionUser, and the role handler's
      // target read — the latter also selects created_at).
      const rows = this.tables.users.filter((u) => u.id === params[0]);
      return { rows, rowCount: rows.length };
    }
    if (q.startsWith('INSERT INTO users (email, password_hash, display_name, role)')) {
      const row = {
        id: crypto.randomUUID(),
        email: params[0],
        password_hash: params[1],
        display_name: params[2],
        role: 'user',
        email_verified_at: null,
        created_at: isoNow(),
        updated_at: isoNow(),
        last_sign_in_at: null,
      };
      this.tables.users.push(row);
      return {
        rows: [{
          id: row.id, email: row.email, display_name: row.display_name,
          role: row.role, email_verified_at: row.email_verified_at, created_at: row.created_at,
        }],
        rowCount: 1,
      };
    }
    if (q.startsWith('UPDATE users SET last_sign_in_at = now() WHERE id = $1')) {
      const u = this.tables.users.find((x) => x.id === params[0]);
      if (u) u.last_sign_in_at = isoNow();
      return { rows: [], rowCount: u ? 1 : 0 };
    }
    if (q.startsWith('UPDATE users SET email_verified_at = now(), updated_at = now() WHERE id = $1')) {
      const u = this.tables.users.find((x) => x.id === params[0]);
      if (u) { u.email_verified_at = isoNow(); u.updated_at = isoNow(); }
      return { rows: [], rowCount: u ? 1 : 0 };
    }
    if (q.startsWith('UPDATE users SET password_hash = $1, updated_at = now() WHERE id = $2')) {
      const u = this.tables.users.find((x) => x.id === params[1]);
      if (u) { u.password_hash = params[0]; u.updated_at = isoNow(); }
      return { rows: [], rowCount: u ? 1 : 0 };
    }
    if (q.startsWith('UPDATE users SET password_hash = $1, display_name = $2,')) {
      const u = this.tables.users.find((x) => x.id === params[2]);
      if (u) {
        u.password_hash = params[0];
        u.display_name = params[1];
        u.email_verified_at = isoNow();
        u.updated_at = isoNow();
      }
      return { rows: [], rowCount: u ? 1 : 0 };
    }

    // --- sessions ---
    if (q.startsWith('INSERT INTO sessions (user_id, token_hash, expires_at, user_agent, ip)')) {
      const row = {
        id: crypto.randomUUID(),
        user_id: params[0],
        token_hash: params[1],
        created_at: isoNow(),
        expires_at: params[2],
        last_seen_at: isoNow(),
        user_agent: params[3],
        ip: params[4],
      };
      this.tables.sessions.push(row);
      return { rows: [], rowCount: 1 };
    }
    if (q.includes('FROM sessions s JOIN users u ON u.id = s.user_id')) {
      const s = this.tables.sessions.find((x) => x.token_hash === params[0]);
      if (!s) return { rows: [], rowCount: 0 };
      const u = this.tables.users.find((x) => x.id === s.user_id);
      if (!u) return { rows: [], rowCount: 0 };
      return {
        rows: [{
          session_id: s.id, user_id: s.user_id, created_at: s.created_at, expires_at: s.expires_at,
          user_id2: u.id, email: u.email, display_name: u.display_name, role: u.role,
          email_verified_at: u.email_verified_at,
        }],
        rowCount: 1,
      };
    }
    if (q.startsWith('UPDATE sessions SET expires_at = $1, last_seen_at = $2 WHERE id = $3')) {
      const s = this.tables.sessions.find((x) => x.id === params[2]);
      if (s) { s.expires_at = params[0]; s.last_seen_at = params[1]; }
      return { rows: [], rowCount: s ? 1 : 0 };
    }
    if (q === 'DELETE FROM sessions WHERE id = $1') {
      const before = this.tables.sessions.length;
      this.tables.sessions = this.tables.sessions.filter((x) => x.id !== params[0]);
      return { rows: [], rowCount: before - this.tables.sessions.length };
    }
    if (q === 'DELETE FROM sessions WHERE token_hash = $1') {
      const before = this.tables.sessions.length;
      this.tables.sessions = this.tables.sessions.filter((x) => x.token_hash !== params[0]);
      return { rows: [], rowCount: before - this.tables.sessions.length };
    }
    if (q === 'DELETE FROM sessions WHERE user_id = $1 AND id <> $2') {
      const before = this.tables.sessions.length;
      this.tables.sessions = this.tables.sessions.filter((x) => !(x.user_id === params[0] && x.id !== params[1]));
      return { rows: [], rowCount: before - this.tables.sessions.length };
    }
    if (q === 'DELETE FROM sessions WHERE user_id = $1') {
      const before = this.tables.sessions.length;
      this.tables.sessions = this.tables.sessions.filter((x) => x.user_id !== params[0]);
      return { rows: [], rowCount: before - this.tables.sessions.length };
    }

    // --- password_resets (tokens) ---
    if (q.startsWith('INSERT INTO password_resets (user_id, purpose, token_hash, expires_at)')) {
      const row = {
        id: crypto.randomUUID(),
        user_id: params[0],
        purpose: params[1],
        token_hash: params[2],
        expires_at: params[3],
        used_at: null,
        created_at: isoNow(),
      };
      this.tables.password_resets.push(row);
      return { rows: [], rowCount: 1 };
    }
    if (q.startsWith('SELECT id, user_id, expires_at, used_at FROM password_resets')) {
      const rows = this.tables.password_resets.filter(
        (r) => r.token_hash === params[0] && r.purpose === params[1],
      );
      return { rows, rowCount: rows.length };
    }
    if (q === 'UPDATE password_resets SET used_at = $1 WHERE id = $2') {
      const r = this.tables.password_resets.find((x) => x.id === params[1]);
      if (r) r.used_at = params[0];
      return { rows: [], rowCount: r ? 1 : 0 };
    }
    if (q.startsWith('UPDATE password_resets SET used_at = now()')) {
      for (const r of this.tables.password_resets) {
        if (r.user_id === params[0] && r.purpose === params[1] && !r.used_at) r.used_at = isoNow();
      }
      return { rows: [], rowCount: 0 };
    }

    // --- login_attempts ---
    if (q.startsWith('INSERT INTO login_attempts (email, ip, success)')) {
      this.tables.login_attempts.push({
        id: crypto.randomUUID(), email: params[0], ip: params[1],
        attempted_at: new Date().toISOString(), success: params[2],
      });
      return { rows: [], rowCount: 1 };
    }
    if (q.includes('FROM login_attempts') && q.includes('count(*)')) {
      const minutes = Number(params[1]);
      const cutoff = Date.now() - minutes * 60 * 1000;
      let n = 0;
      if (q.includes('lower(email) = lower($1)')) {
        n = this.tables.login_attempts.filter(
          (a) => a.email.toLowerCase() === String(params[0]).toLowerCase() && a.success === false
            && new Date(a.attempted_at).getTime() > cutoff,
        ).length;
      } else {
        n = this.tables.login_attempts.filter(
          (a) => a.ip === params[0] && a.success === false
            && new Date(a.attempted_at).getTime() > cutoff,
        ).length;
      }
      return { rows: [{ n }], rowCount: 1 };
    }
    if (q.startsWith('DELETE FROM login_attempts WHERE lower(email) = lower($1) AND success = false')) {
      const before = this.tables.login_attempts.length;
      this.tables.login_attempts = this.tables.login_attempts.filter(
        (a) => !(a.email.toLowerCase() === String(params[0]).toLowerCase() && a.success === false),
      );
      return { rows: [], rowCount: before - this.tables.login_attempts.length };
    }

    // --- audit_log ---
    if (q.startsWith('INSERT INTO audit_log (actor_user_id, action, target_type, target_id, detail)')) {
      this.tables.audit_log.push({
        id: crypto.randomUUID(),
        actor_user_id: params[0], action: params[1], target_type: params[2],
        target_id: params[3], detail: JSON.parse(params[4]), created_at: isoNow(),
      });
      return { rows: [], rowCount: 1 };
    }

    // --- rate_limits ---
    if (q.startsWith('INSERT INTO rate_limits (key, window_start, count)')) {
      const [key, windowStart] = params;
      let row = this.tables.rate_limits.find((r) => r.key === key && r.window_start === windowStart);
      if (!row) {
        row = { key, window_start: windowStart, count: 1 };
        this.tables.rate_limits.push(row);
      } else {
        row.count += 1;
      }
      return { rows: [{ count: row.count }], rowCount: 1 };
    }

    // --- products / orders / payments (merged Phase 2 handlers) ---
    if (q.startsWith('SELECT id, slug, name, price_paise, currency, description, active FROM products WHERE slug = $1')) {
      const rows = this.tables.products.filter((p) => p.slug === params[0]);
      return { rows, rowCount: rows.length };
    }
    if (q.startsWith('SELECT id, user_id, product_id, razorpay_order_id, amount_paise, currency, status FROM orders WHERE razorpay_order_id = $1')) {
      const rows = this.tables.orders.filter((o) => o.razorpay_order_id === params[0]);
      return { rows, rowCount: rows.length };
    }
    if (q.startsWith('SELECT id, order_id, razorpay_payment_id, amount_paise, method, status FROM payments WHERE razorpay_payment_id = $1')) {
      const rows = this.tables.payments.filter((p) => p.razorpay_payment_id === params[0]);
      return { rows, rowCount: rows.length };
    }
    if (q.startsWith('SELECT email, display_name FROM users WHERE id = $1')) {
      const rows = this.tables.users.filter((u) => u.id === params[0]);
      return { rows: rows.map((u) => ({ email: u.email, display_name: u.display_name })), rowCount: rows.length };
    }
    if (q.startsWith('INSERT INTO orders (user_id, product_id, razorpay_order_id, amount_paise, currency, status)')) {
      const row = {
        id: crypto.randomUUID(), user_id: params[0], product_id: params[1],
        razorpay_order_id: params[2], amount_paise: params[3], currency: params[4],
        status: 'created', created_at: isoNow(), paid_at: null,
      };
      this.tables.orders.push(row);
      return {
        rows: [{
          id: row.id, razorpay_order_id: row.razorpay_order_id, amount_paise: row.amount_paise,
          currency: row.currency, status: row.status, created_at: row.created_at,
        }],
        rowCount: 1,
      };
    }
    if (q.startsWith('INSERT INTO payments (order_id, razorpay_payment_id, amount_paise, method, status, raw_payload)')) {
      const exists = this.tables.payments.some((p) => p.razorpay_payment_id === params[1]);
      if (exists) return { rows: [], rowCount: 0 };
      const row = {
        id: crypto.randomUUID(), order_id: params[0], razorpay_payment_id: params[1],
        amount_paise: params[2], method: params[3], status: 'captured',
        raw_payload: JSON.parse(params[4]), created_at: isoNow(),
      };
      this.tables.payments.push(row);
      return { rows: [{ id: row.id }], rowCount: 1 };
    }
    if (q.startsWith("UPDATE orders SET status = 'paid', paid_at = now() WHERE id = $1 AND status <> 'paid'")) {
      const o = this.tables.orders.find((x) => x.id === params[0]);
      if (o && o.status !== 'paid') { o.status = 'paid'; o.paid_at = isoNow(); }
      return { rows: [], rowCount: o ? 1 : 0 };
    }
    if (q.startsWith('INSERT INTO unlocks (user_id, product_id, order_id, granted_by)')) {
      const exists = this.tables.unlocks.some(
        (u) => u.user_id === params[0] && u.product_id === params[1] && !u.revoked_at,
      );
      if (exists) return { rows: [], rowCount: 0 };
      const row = {
        id: crypto.randomUUID(), user_id: params[0], product_id: params[1],
        order_id: params[2], granted_by: 'payment', granted_at: isoNow(),
        revoked_at: null, revoked_reason: null,
      };
      this.tables.unlocks.push(row);
      return { rows: [{ id: row.id }], rowCount: 1 };
    }
    if (q.startsWith("UPDATE orders SET status = 'failed' WHERE razorpay_order_id = $1 AND status = 'created'")) {
      const o = this.tables.orders.find((x) => x.razorpay_order_id === params[0]);
      if (o && o.status === 'created') o.status = 'failed';
      return { rows: [], rowCount: o ? 1 : 0 };
    }
    if (q.startsWith("UPDATE payments SET status = 'refunded' WHERE id = $1")) {
      const p = this.tables.payments.find((x) => x.id === params[0]);
      if (p) p.status = 'refunded';
      return { rows: [], rowCount: p ? 1 : 0 };
    }
    if (q.startsWith('UPDATE unlocks SET revoked_at = now(), revoked_reason = $1 WHERE order_id = $2 AND revoked_at IS NULL')) {
      let n = 0;
      for (const u of this.tables.unlocks) {
        if (u.order_id === params[1] && !u.revoked_at) { u.revoked_at = isoNow(); u.revoked_reason = params[0]; n += 1; }
      }
      return { rows: [], rowCount: n };
    }
    if (q.startsWith("UPDATE orders SET status = 'refunded' WHERE id = $1")) {
      const o = this.tables.orders.find((x) => x.id === params[0]);
      if (o) o.status = 'refunded';
      return { rows: [], rowCount: o ? 1 : 0 };
    }

    // --- unlocks (bulk: one query for many users, N-P3-8) ---
    if (q.includes('FROM unlocks u JOIN products p ON p.id = u.product_id') && q.includes('u.user_id = ANY($1)')) {
      const rows = this.tables.unlocks
        .filter((u) => params[0].includes(u.user_id) && !u.revoked_at)
        .map((u) => {
          const p = this.tables.products.find((x) => x.id === u.product_id);
          return { user_id: u.user_id, slug: p ? p.slug : null };
        });
      return { rows, rowCount: rows.length };
    }
    if (q.includes('FROM unlocks u JOIN products p ON p.id = u.product_id')) {
      const rows = this.tables.unlocks
        .filter((u) => u.user_id === params[0] && !u.revoked_at)
        .map((u) => {
          const p = this.tables.products.find((x) => x.id === u.product_id);
          return p && p.slug === params[1] ? { slug: p.slug, granted_at: u.granted_at, granted_by: u.granted_by } : null;
        })
        .filter(Boolean);
      // listUnlocks passes only userId; hasUnlock passes userId + slug.
      if (params.length === 1) {
        return {
          rows: this.tables.unlocks
            .filter((u) => u.user_id === params[0] && !u.revoked_at)
            .map((u) => {
              const p = this.tables.products.find((x) => x.id === u.product_id);
              return { slug: p ? p.slug : null, granted_at: u.granted_at, granted_by: u.granted_by };
            }),
          rowCount: 0,
        };
      }
      return { rows, rowCount: rows.length };
    }

    // --- progress ---
    if (q.startsWith('SELECT chapter_no FROM progress WHERE user_id = $1 AND completed = true')) {
      const rows = this.tables.progress
        .filter((r) => r.user_id === params[0] && r.completed)
        .sort((a, b) => a.chapter_no - b.chapter_no)
        .map((r) => ({ chapter_no: r.chapter_no }));
      return { rows, rowCount: rows.length };
    }
    if (q.startsWith('INSERT INTO progress (user_id, chapter_no, completed, completed_at)')) {
      const [userId, chapterNo] = params;
      let row = this.tables.progress.find((r) => r.user_id === userId && r.chapter_no === chapterNo);
      if (!row) {
        row = { user_id: userId, chapter_no: chapterNo, completed: true, completed_at: isoNow(), updated_at: isoNow() };
        this.tables.progress.push(row);
      } else {
        row.completed = true;
        row.completed_at = row.completed_at || isoNow();
        row.updated_at = isoNow();
      }
      return { rows: [], rowCount: 1 };
    }

    // --- study_stats ---
    if (q.startsWith('SELECT day, seconds_studied FROM study_stats WHERE user_id = $1')) {
      const rows = this.tables.study_stats
        .filter((r) => r.user_id === params[0])
        .sort((a, b) => (a.day < b.day ? -1 : 1))
        .map((r) => ({ day: r.day, seconds_studied: r.seconds_studied }));
      return { rows, rowCount: rows.length };
    }
    if (q.startsWith('INSERT INTO study_stats (user_id, day, seconds_studied)')) {
      const [userId, day, seconds] = params;
      let row = this.tables.study_stats.find((r) => r.user_id === userId && r.day === day);
      if (!row) {
        row = { user_id: userId, day, seconds_studied: seconds, updated_at: isoNow() };
        this.tables.study_stats.push(row);
      } else {
        row.seconds_studied += seconds;
        row.updated_at = isoNow();
      }
      return { rows: [], rowCount: 1 };
    }

    // --- bookmarks ---
    if (q.startsWith('SELECT chapter_no, section_id, created_at FROM bookmarks WHERE user_id = $1')) {
      const rows = this.tables.bookmarks
        .filter((r) => r.user_id === params[0])
        .map((r) => ({ chapter_no: r.chapter_no, section_id: r.section_id, created_at: r.created_at }));
      return { rows, rowCount: rows.length };
    }
    if (q.startsWith('INSERT INTO bookmarks (user_id, chapter_no, section_id)')) {
      const [userId, chapterNo, sectionId] = params;
      const exists = this.tables.bookmarks.some(
        (r) => r.user_id === userId && r.chapter_no === chapterNo && r.section_id === sectionId,
      );
      if (!exists) {
        this.tables.bookmarks.push({ user_id: userId, chapter_no: chapterNo, section_id: sectionId, created_at: isoNow() });
      }
      return { rows: [], rowCount: 1 };
    }
    if (q.startsWith('DELETE FROM bookmarks WHERE user_id = $1 AND chapter_no = $2 AND (section_id = $3')) {
      const before = this.tables.bookmarks.length;
      this.tables.bookmarks = this.tables.bookmarks.filter(
        (r) => !(r.user_id === params[0] && r.chapter_no === params[1] && r.section_id === params[2]),
      );
      return { rows: [], rowCount: before - this.tables.bookmarks.length };
    }

    // --- notes ---
    if (q.startsWith('SELECT chapter_no, body, updated_at FROM notes WHERE user_id = $1')) {
      const rows = this.tables.notes
        .filter((r) => r.user_id === params[0])
        .sort((a, b) => a.chapter_no - b.chapter_no)
        .map((r) => ({ chapter_no: r.chapter_no, body: r.body, updated_at: r.updated_at }));
      return { rows, rowCount: rows.length };
    }
    if (q.startsWith('INSERT INTO notes (user_id, chapter_no, body, updated_at)')) {
      const [userId, chapterNo, body] = params;
      let row = this.tables.notes.find((r) => r.user_id === userId && r.chapter_no === chapterNo);
      if (!row) {
        row = { user_id: userId, chapter_no: chapterNo, body, updated_at: isoNow() };
        this.tables.notes.push(row);
      } else {
        row.body = body;
        row.updated_at = isoNow();
      }
      return { rows: [{ chapter_no: row.chapter_no, body: row.body, updated_at: row.updated_at }], rowCount: 1 };
    }
    if (q.startsWith('DELETE FROM notes WHERE user_id = $1 AND chapter_no = $2')) {
      const before = this.tables.notes.length;
      this.tables.notes = this.tables.notes.filter(
        (r) => !(r.user_id === params[0] && r.chapter_no === params[1]),
      );
      return { rows: [], rowCount: before - this.tables.notes.length };
    }

    // --- chapters ---
    if (q.startsWith('SELECT chapter_no, phase_no, title, status, section_count, mcq_count, word_count FROM chapters WHERE phase_no = $1')) {
      const rows = this.tables.chapters
        .filter((r) => r.phase_no === params[0])
        .sort((a, b) => a.chapter_no - b.chapter_no);
      return { rows, rowCount: rows.length };
    }
    if (q.startsWith('SELECT chapter_no, phase_no, title, status, section_count, mcq_count, word_count FROM chapters ORDER BY chapter_no')) {
      const rows = [...this.tables.chapters].sort((a, b) => a.chapter_no - b.chapter_no);
      return { rows, rowCount: rows.length };
    }
    if (q.includes('FROM chapters WHERE chapter_no = $1')) {
      const rows = this.tables.chapters.filter((r) => r.chapter_no === params[0]);
      return { rows, rowCount: rows.length };
    }

    // --- Phase 3 Admin GUI (Worker A) ---------------------------------------
    // Users list + count (optional ILIKE search on email/display_name).
    if (q.startsWith('SELECT id, email, display_name, role, email_verified_at, created_at FROM users')) {
      let rows = [...this.tables.users];
      let limit, offset;
      if (q.includes('ILIKE')) {
        const needle = String(params[0]).replace(/%/g, '').toLowerCase();
        rows = rows.filter((u) => u.email.toLowerCase().includes(needle) || (u.display_name || '').toLowerCase().includes(needle));
        [limit, offset] = [params[1], params[2]];
      } else {
        [limit, offset] = [params[0], params[1]];
      }
      rows.sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
      rows = rows.slice(offset, offset + limit);
      return { rows, rowCount: rows.length };
    }
    if (q.startsWith('SELECT count(*)::int AS total FROM users')) {
      let rows = [...this.tables.users];
      if (q.includes('ILIKE')) {
        const needle = String(params[0]).replace(/%/g, '').toLowerCase();
        rows = rows.filter((u) => u.email.toLowerCase().includes(needle) || (u.display_name || '').toLowerCase().includes(needle));
      }
      return { rows: [{ total: rows.length }], rowCount: 1 };
    }
    if (q.startsWith('SELECT id, email, display_name, role, email_verified_at, created_at, last_sign_in_at FROM users WHERE id = $1')) {
      const rows = this.tables.users.filter((u) => u.id === params[0]);
      return { rows, rowCount: rows.length };
    }
    if (q.startsWith('SELECT id, role FROM users WHERE id = $1')) {
      const rows = this.tables.users.filter((u) => u.id === params[0]).map((u) => ({ id: u.id, role: u.role }));
      return { rows, rowCount: rows.length };
    }
    if (q.startsWith("SELECT id FROM users WHERE role = 'owner' FOR UPDATE")) {
      // B-P3-2 fix: the lock query — returns the owner rows so the handler
      // counts them (FOR UPDATE cannot be combined with an aggregate).
      const rows = this.tables.users.filter((u) => u.role === 'owner').map((u) => ({ id: u.id }));
      return { rows, rowCount: rows.length };
    }
    if (q.startsWith("SELECT count(*)::int AS n FROM users WHERE role = 'owner'")) {
      const n = this.tables.users.filter((u) => u.role === 'owner').length;
      return { rows: [{ n }], rowCount: 1 };
    }
    if (q.startsWith('UPDATE users SET role = $1, updated_at = now() WHERE id = $2')) {
      const u = this.tables.users.find((x) => x.id === params[1]);
      if (u) { u.role = params[0]; u.updated_at = isoNow(); }
      const rows = u ? [{ id: u.id, email: u.email, display_name: u.display_name, role: u.role, email_verified_at: u.email_verified_at, created_at: u.created_at }] : [];
      return { rows, rowCount: rows.length };
    }
    // Admin grant: INSERT without an order (manual grant, granted_by admin).
    if (q.startsWith('INSERT INTO unlocks (user_id, product_id, granted_by)')) {
      const exists = this.tables.unlocks.some(
        (u) => u.user_id === params[0] && u.product_id === params[1] && !u.revoked_at,
      );
      if (exists) return { rows: [], rowCount: 0 };
      const row = {
        id: crypto.randomUUID(), user_id: params[0], product_id: params[1],
        order_id: null, granted_by: 'admin', granted_at: isoNow(),
        revoked_at: null, revoked_reason: null,
      };
      this.tables.unlocks.push(row);
      return { rows: [{ id: row.id }], rowCount: 1 };
    }
    // Admin revoke: by user + product (payments are never touched).
    if (q.startsWith('UPDATE unlocks SET revoked_at = now(), revoked_reason = $1 WHERE user_id = $2 AND product_id = $3 AND revoked_at IS NULL')) {
      let n = 0;
      for (const u of this.tables.unlocks) {
        if (u.user_id === params[1] && u.product_id === params[2] && !u.revoked_at) {
          u.revoked_at = isoNow(); u.revoked_reason = params[0] ?? null; n += 1;
        }
      }
      return { rows: [], rowCount: n };
    }
    // Payments: user-detail join and admin list join share the FROM clause;
    // the list join also joins users (for the buyer email).
    if (q.includes('FROM payments p JOIN orders o ON o.id = p.order_id')) {
      if (q.includes('JOIN users u ON u.id = o.user_id')) {
        let rows = this.tables.payments.map((p) => {
          const o = this.tables.orders.find((x) => x.id === p.order_id);
          const u = o ? this.tables.users.find((x) => x.id === o.user_id) : null;
          return {
            id: p.id, razorpay_payment_id: p.razorpay_payment_id, amount_paise: p.amount_paise,
            method: p.method, status: p.status, created_at: p.created_at,
            user_id: o ? o.user_id : null, razorpay_order_id: o ? o.razorpay_order_id : null,
            email: u ? u.email : null,
          };
        });
        let limit, offset;
        if (q.includes('WHERE p.status = $1')) {
          rows = rows.filter((r) => r.status === params[0]);
          [limit, offset] = [params[1], params[2]];
        } else {
          [limit, offset] = [params[0], params[1]];
        }
        rows.sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
        rows = rows.slice(offset, offset + limit);
        return { rows, rowCount: rows.length };
      }
      const rows = this.tables.payments
        .map((p) => {
          const o = this.tables.orders.find((x) => x.id === p.order_id);
          return o && o.user_id === params[0]
            ? {
              id: p.id, razorpay_payment_id: p.razorpay_payment_id, amount_paise: p.amount_paise,
              method: p.method, status: p.status, created_at: p.created_at,
              order_id: o.id, razorpay_order_id: o.razorpay_order_id,
            }
            : null;
        })
        .filter(Boolean)
        .sort((a, b) => (a.created_at < b.created_at ? 1 : -1))
        .slice(params[2], params[2] + params[1]);
      return { rows, rowCount: rows.length };
    }
    if (q.startsWith('SELECT count(*)::int AS total FROM payments')) {
      let rows = [...this.tables.payments];
      if (q.includes('WHERE p.status = $1')) rows = rows.filter((r) => r.status === params[0]);
      return { rows: [{ total: rows.length }], rowCount: 1 };
    }
    if (q.startsWith('SELECT count(*)::int AS completed FROM progress WHERE user_id = $1 AND completed = true')) {
      const completed = this.tables.progress.filter((r) => r.user_id === params[0] && r.completed).length;
      return { rows: [{ completed }], rowCount: 1 };
    }
    if (q.startsWith('SELECT id, slug, name, price_paise, currency, description, active FROM products ORDER BY slug ASC')) {
      const rows = [...this.tables.products].sort((a, b) => (a.slug < b.slug ? -1 : 1));
      return { rows, rowCount: rows.length };
    }
    if (q.startsWith('UPDATE products SET price_paise = $1 WHERE slug = $2 RETURNING')) {
      const p = this.tables.products.find((x) => x.slug === params[1]);
      if (p) p.price_paise = params[0];
      const rows = p ? [{ id: p.id, slug: p.slug, name: p.name, price_paise: p.price_paise, currency: p.currency, description: p.description, active: p.active }] : [];
      return { rows, rowCount: rows.length };
    }
    // Audit list + count (optional action / actor filters).
    if (q.startsWith('SELECT id, actor_user_id, action, target_type, target_id, detail, created_at FROM audit_log')) {
      let rows = [...this.tables.audit_log];
      let limit, offset;
      const both = q.includes('WHERE action = $1 AND actor_user_id = $2');
      const byAction = !both && q.includes('WHERE action = $1');
      const byActor = !both && q.includes('WHERE actor_user_id = $1');
      if (both) {
        rows = rows.filter((r) => r.action === params[0] && r.actor_user_id === params[1]);
        [limit, offset] = [params[2], params[3]];
      } else if (byAction) {
        rows = rows.filter((r) => r.action === params[0]);
        [limit, offset] = [params[1], params[2]];
      } else if (byActor) {
        rows = rows.filter((r) => r.actor_user_id === params[0]);
        [limit, offset] = [params[1], params[2]];
      } else {
        [limit, offset] = [params[0], params[1]];
      }
      rows.sort((a, b) => (a.created_at < b.created_at ? 1 : -1));
      rows = rows.slice(offset, offset + limit);
      return { rows, rowCount: rows.length };
    }
    if (q.startsWith('SELECT count(*)::int AS total FROM audit_log')) {
      let rows = [...this.tables.audit_log];
      const both = q.includes('WHERE action = $1 AND actor_user_id = $2');
      const byAction = !both && q.includes('WHERE action = $1');
      const byActor = !both && q.includes('WHERE actor_user_id = $1');
      if (both) rows = rows.filter((r) => r.action === params[0] && r.actor_user_id === params[1]);
      else if (byAction) rows = rows.filter((r) => r.action === params[0]);
      else if (byActor) rows = rows.filter((r) => r.actor_user_id === params[0]);
      return { rows: [{ total: rows.length }], rowCount: 1 };
    }

    // --- backup: SELECT * FROM <table> ---
    const selectAll = q.match(/^SELECT \* FROM ([a-z_]+)$/);
    if (selectAll && this.tables[selectAll[1]]) {
      const rows = this.tables[selectAll[1]];
      return { rows: JSON.parse(JSON.stringify(rows)), rowCount: rows.length };
    }

    throw new Error(`FakeDb does not implement SQL: ${q.slice(0, 160)}`);
  }
}

export function createFakeDb() {
  return new FakeDb();
}
