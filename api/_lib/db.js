// db.js — Postgres access (ARCHITECTURE.md §4.1, §5).
// One pg Pool per process, max 1 connection per function instance (serverless
// functions open many short connections; the pooled Neon connection string
// (-pooler host) is built for that). SSL is always required.
// Handlers never use the pool directly: they receive a `db` object with
// query(text, params) and transaction(fn). Tests pass a fake db with the same
// shape, so unit tests run with no database at all.

import pg from 'pg';

const { Pool } = pg;

let pool = null;

// SSL policy. Neon (production) presents a publicly trusted certificate, so
// verification stays ON by default. Local dev Postgres (e.g. the Ubuntu
// package) uses a self-signed certificate; pass ?sslmode=no-verify in the
// local DATABASE_URL (or ?sslmode=disable for a server without SSL at all).
// Never use no-verify/disable against a hosted database.
export function getSslConfig(databaseUrl = '') {
  if (databaseUrl.includes('sslmode=disable')) return false;
  if (databaseUrl.includes('sslmode=no-verify')) return { rejectUnauthorized: false };
  return { rejectUnauthorized: true };
}

export function getPool(databaseUrl = process.env.DATABASE_URL) {
  if (pool) return pool;
  if (!databaseUrl) throw new Error('DATABASE_URL is not set.');
  pool = new Pool({
    connectionString: databaseUrl,
    max: 1,
    ssl: getSslConfig(databaseUrl),
  });
  pool.on('error', (err) => {
    // A broken idle connection must not crash the function.
    console.error('pg pool error', err.message);
  });
  return pool;
}

// Wrap a pg Pool (or PoolClient) in the { query, transaction } shape.
export function dbFromPool(poolOrClient) {
  return {
    query: (text, params = []) => poolOrClient.query(text, params),
    async transaction(fn) {
      const client = poolOrClient.connect ? await poolOrClient.connect() : poolOrClient;
      try {
        await client.query('BEGIN');
        const result = await fn(dbFromPool(client));
        await client.query('COMMIT');
        return result;
      } catch (err) {
        try {
          await client.query('ROLLBACK');
        } catch {
          // Ignore rollback errors; the original error is what matters.
        }
        throw err;
      } finally {
        if (poolOrClient.connect) client.release();
      }
    },
  };
}

export function getDb() {
  return dbFromPool(getPool());
}

// Split a migration file into statements. Lines starting with "--" are
// comments; statements end with ";" at line end. (Migrations are written by
// the build team, not by users — this splitter only needs to handle our own
// files, which avoid semicolons inside strings and dollar-quoted bodies
// except the DO $$ ... $$ block in 003_roles.sql, which has no inner
// semicolon at line start... it DOES contain semicolons. See note below.)
// NOTE: 003_roles.sql uses a DO $$ block whose inner statements end with ";".
// The splitter therefore tracks dollar-quote depth ($$ ... $$) as well as
// single-quote depth, and only splits on ";" outside both.
export function splitSqlStatements(sql) {
  const statements = [];
  let current = '';
  let i = 0;
  let inSingleQuote = false;
  let inDollarQuote = false;
  while (i < sql.length) {
    const ch = sql[i];
    const next2 = sql.slice(i, i + 2);
    // Line comments (-- ...) run to end of line. An apostrophe inside a
    // comment (e.g. "the owner's") must NOT open a string literal, or the
    // splitter swallows the following semicolons and mangles the file.
    if (!inSingleQuote && !inDollarQuote && next2 === '--') {
      const endOfLine = sql.indexOf('\n', i);
      const end = endOfLine === -1 ? sql.length : endOfLine;
      current += sql.slice(i, end);
      i = end;
      continue;
    }
    if (!inSingleQuote && next2 === '$$') {
      inDollarQuote = !inDollarQuote;
      current += next2;
      i += 2;
      continue;
    }
    if (!inDollarQuote && ch === "'") {
      // '' is an escaped quote inside a string.
      if (sql[i + 1] === "'") {
        current += "''";
        i += 2;
        continue;
      }
      inSingleQuote = !inSingleQuote;
      current += ch;
      i += 1;
      continue;
    }
    if (ch === ';' && !inSingleQuote && !inDollarQuote) {
      current += ch;
      statements.push(current);
      current = '';
      i += 1;
      continue;
    }
    current += ch;
    i += 1;
  }
  if (current.trim()) statements.push(current);
  return statements.map((s) => s.trim()).filter(Boolean);
}
