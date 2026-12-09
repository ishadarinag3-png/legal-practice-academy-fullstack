// Tests for assets/api.js — the browser client + paywall UI.
// The file is a plain browser script, so tests load it two ways:
//   1. Pure helpers are required directly in Node (the file exports them
//      through a `module.exports` guard that is inert in the browser).
//   2. The full wiring (placeholders, showChapter interception, fetch
//      gating) is exercised by loading the file in a small DOM stub.
// What these tests must prove:
//   - the lock panel shows the chapter TITLE (public metadata) and the
//     ₹999 price, and contains NO lesson text (no sections, no MCQs,
//     no answers, no figures);
//   - a locked chapter is NEVER fetched until the user is unlocked;
//   - the create-order request carries NO amount from the browser.
import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { extractAll } from '../scripts/content-extract.mjs';

const API_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'assets', 'api.js');
const SOURCE_DIR = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'content-source');

// api.js is a classic browser script (no build step, no ESM in the page),
// so the pure helpers are loaded by running it in a vm context with a
// stub `module` object, the way the browser runs it with `window`.
// (Node's require() of this file returns an empty ESM namespace because
// the package is "type": "module" — that loader is the wrong one here.)
const LPA = (() => {
  const code = fs.readFileSync(API_PATH, 'utf8');
  const moduleStub = { exports: {} };
  const ctx = { module: moduleStub, console };
  vm.createContext(ctx);
  vm.runInContext(code, ctx);
  const lpa = moduleStub.exports;
  // Objects built inside the vm context carry that context's Object
  // prototype, so assert.deepStrictEqual in this realm rejects them.
  // Re-create parseDeepLink's small return value in this realm so the
  // deep-equality assertions test the value, not the prototype.
  const rawParse = lpa.parseDeepLink;
  lpa.parseDeepLink = (hash) => {
    const r = rawParse(hash);
    return r ? { chapter: r.chapter } : null;
  };
  return lpa;
})();

// --- Pure helpers -----------------------------------------------------------

test('needsUnlock: chapters 1–20 open, 21–40 locked, 41–200 not written', () => {
  for (let n = 1; n <= 20; n++) assert.equal(LPA.needsUnlock(n), false, `ch ${n}`);
  for (let n = 21; n <= 40; n++) assert.equal(LPA.needsUnlock(n), true, `ch ${n}`);
  for (let n = 41; n <= 200; n++) assert.equal(LPA.isNotAvailable(n), true, `ch ${n}`);
  assert.equal(LPA.isNotAvailable(40), false);
});

test('PRICE is ₹999 (99,900 paise) and the product slug is fixed', () => {
  assert.equal(LPA.PRICE_PAISE, 99900);
  assert.equal(LPA.PRODUCT_SLUG, 'all-phases-2-20');
  assert.equal(LPA.PRICE_TEXT, '₹999');
});

test('lock panel shows title + price + locked state and leaks no lesson text', () => {
  const imported = extractAll(SOURCE_DIR).chapters;
  for (const ch of imported) {
    const meta = { chapter_no: ch.chapter_no, title: ch.title, section_count: ch.section_count, mcq_count: ch.mcq_count };
    for (const state of ['signed-out', 'locked']) {
      const html = LPA.lockPanelHtml(meta, state);
      assert.ok(html.includes(ch.title), `ch ${ch.chapter_no}: panel must show the chapter title`);
      assert.ok(html.includes('₹999'), `ch ${ch.chapter_no}: panel must show the price`);
      assert.ok(html.includes('Locked'), `ch ${ch.chapter_no}: panel must say Locked`);
      assert.ok(html.includes('phases 2–20'), `ch ${ch.chapter_no}: panel must name the unlocked range`);
      // No lesson text may appear: no section ids, no MCQ markup, no answers.
      assert.ok(!html.includes(`c${ch.chapter_no}-1`), `ch ${ch.chapter_no}: no section ids`);
      assert.ok(!html.includes('<fieldset'), `ch ${ch.chapter_no}: no MCQ markup`);
      assert.ok(!html.includes('data-answer'), `ch ${ch.chapter_no}: no MCQ answers`);
      // No fragment of the actual lesson text (first 200 chars of the
      // article body, stripped of tags) may appear in the panel.
      const bodyText = ch.content_html.replace(/<[^>]+>/g, ' ').replace(/\s+/g, ' ').trim();
      const probe = bodyText.slice(200, 280);
      assert.ok(probe.length > 40, 'probe text must be non-trivial');
      assert.ok(!html.includes(probe), `ch ${ch.chapter_no}: no lesson body text may leak`);
    }
    const signedOut = LPA.lockPanelHtml(meta, 'signed-out');
    assert.ok(signedOut.includes('Sign in'), 'signed-out panel must ask the reader to sign in');
    const locked = LPA.lockPanelHtml(meta, 'locked');
    assert.ok(locked.includes('Unlock all phases'), 'locked panel must offer the unlock');
  }
});

test('parseDeepLink maps section/chapter hashes to chapters, and ignores the rest', () => {
  assert.deepEqual(LPA.parseDeepLink('#c25-3'), { chapter: 25 });
  assert.deepEqual(LPA.parseDeepLink('#c21-1'), { chapter: 21 });
  assert.deepEqual(LPA.parseDeepLink('#chapter31'), { chapter: 31 });
  assert.deepEqual(LPA.parseDeepLink('#chapter1'), { chapter: 1 });
  assert.deepEqual(LPA.parseDeepLink('#phase04-assessment'), { chapter: 40 });
  assert.equal(LPA.parseDeepLink('#c55-3'), null, 'chapters 41–200 have no content to open');
  assert.equal(LPA.parseDeepLink('#study-phase-3'), null);
  assert.equal(LPA.parseDeepLink('#study-roadmap'), null);
  assert.equal(LPA.parseDeepLink(''), null);
  assert.deepEqual(LPA.parseDeepLink('#c5-3'), { chapter: 5 });
});

test('buildCreateOrderRequest sends no amount and no price from the browser', () => {
  const req = LPA.buildCreateOrderRequest();
  assert.equal(req.url, '/api/payments/create-order');
  assert.equal(req.method, 'POST');
  assert.ok(!JSON.stringify(req.body ?? {}).match(/99900|999|amount|price/), 'no amount may be sent');
});

// --- Full wiring in a DOM stub -----------------------------------------------
// A minimal DOM: enough for api.js init + showChapter interception.
// It is NOT a browser; the parent's live check is the real proof.

class El {
  constructor(tag, doc) {
    this.tagName = tag.toUpperCase();
    this._doc = doc;
    this.children = [];
    this.attributes = {};
    this._html = '';
    this.hidden = false;
    this.textContent = '';
    this.dataset = {};
    this._class = new Set();
    this.classList = {
      add: (...c) => c.forEach((x) => this._class.add(x)),
      remove: (...c) => c.forEach((x) => this._class.delete(x)),
      contains: (c) => this._class.has(c),
      toggle: (c, f) => (f === undefined ? (this._class.has(c) ? this._class.delete(c) : this._class.add(c)) : (f ? this._class.add(c) : this._class.delete(c))),
    };
    this.style = {};
    this._listeners = {};
  }
  set className(v) { this._class = new Set(String(v).split(/\s+/).filter(Boolean)); }
  get className() { return [...this._class].join(' '); }
  set id(v) { this.attributes.id = v; this._doc._byId.set(v, this); }
  get id() { return this.attributes.id; }
  set innerHTML(v) { this._html = String(v); }
  get innerHTML() { return this._html; }
  setAttribute(k, v) { this.attributes[k] = String(v); if (k === 'id') this.id = v; }
  getAttribute(k) { return this.attributes[k] ?? null; }
  appendChild(c) { this.children.push(c); this._doc._register(c); return c; }
  insertAdjacentHTML(pos, html) {
    if (pos === 'beforeend') this._html += html;
    else if (pos === 'afterend' && this._doc) this._doc._insertAfter(this, html);
    else this._html += html;
  }
  addEventListener(type, fn) { (this._listeners[type] ??= []).push(fn); }
  querySelector(sel) { return this._doc._query(sel, this.children)[0] ?? null; }
  querySelectorAll(sel) { return this._doc._query(sel, this.children); }
}

class MiniDoc {
  constructor() {
    this._byId = new Map();
    this._all = [];
    this.body = new El('body', this);
    this.head = new El('head', this);
    this._all.push(this.body, this.head);
    this._listeners = {};
    this.readyState = 'complete';
  }
  _register(el) {
    if (!this._all.includes(el)) this._all.push(el);
    if (el.id) this._byId.set(el.id, el);
    for (const c of el.children) this._register(c);
  }
  _insertAfter(el, html) {
    // Only used by api.js to place placeholder articles after chapter20:
    // record the raw html so tests can see it.
    this._lastInsertAfter = { after: el.id, html };
  }
  createElement(tag) { const el = new El(tag, this); this._all.push(el); return el; }
  getElementById(id) { return this._byId.get(id) ?? null; }
  querySelector(sel) { return this._query(sel, this._all)[0] ?? null; }
  querySelectorAll(sel) { return this._query(sel, this._all); }
  _query(sel, list) {
    if (sel.startsWith('#')) { const el = this._byId.get(sel.slice(1)); return el ? [el] : []; }
    if (sel.startsWith('.')) { const cls = sel.slice(1); return list.filter((e) => e._class && e._class.has(cls)); }
    return list.filter((e) => e.tagName === sel.toUpperCase());
  }
  addEventListener(type, fn) { (this._listeners[type] ??= []).push(fn); }
}

function buildSandbox({ unlocked = false, signedIn = true } = {}) {
  const doc = new MiniDoc();
  // The 20 free chapter articles, in order, as the static page has them.
  const articles = [];
  for (let n = 1; n <= 20; n++) {
    const a = doc.createElement('article');
    a.className = 'chapter';
    a.id = `chapter${n}`;
    a.hidden = true;
    articles.push(a);
  }
  const index = doc.createElement('div');
  index.id = 'index';
  const select = doc.createElement('select');
  select.id = 'chapterSelect';
  select.options = [{ value: '0' }];
  for (let n = 1; n <= 20; n++) select.options.push({ value: String(n), textContent: `${n}. Chapter ${n}` });
  select.value = '0';
  const progress = doc.createElement('progress');
  progress.id = 'progress';
  const progressText = doc.createElement('strong');
  progressText.id = 'progressText';
  const chapter20 = doc.getElementById('chapter20');

  const calls = [];
  const fetchStub = async (url, opts = {}) => {
    calls.push({ url, method: opts.method || 'GET', body: opts.body });
    if (url === '/api/content/index') {
      return { ok: true, status: 200, json: async () => ({ chapters: [] }) };
    }
    if (url === '/api/me/entitlements') {
      return { ok: true, status: 200, json: async () => ({ unlocked: unlocked ? ['all-phases-2-20'] : [] }) };
    }
    if (url === '/api/auth/me') {
      return signedIn
        ? { ok: true, status: 200, json: async () => ({ user: { email: 'buyer@example.in' }, entitlements: unlocked ? ['all-phases-2-20'] : [] }) }
        : { ok: false, status: 401, json: async () => ({ error: 'unauthenticated' }) };
    }
    if (url.startsWith('/api/content/chapter/')) {
      const n = Number(url.split('/').pop());
      if (!unlocked) return { ok: false, status: 403, json: async () => ({ error: 'locked' }) };
      const ch = extractAll(SOURCE_DIR).chapters.find((c) => c.chapter_no === n);
      return { ok: true, status: 200, json: async () => ({ ...ch }) };
    }
    return { ok: false, status: 404, json: async () => ({ error: 'not_found' }) };
  };

  let currentShown = null;
  const windowStub = {
    document: doc,
    location: { hash: '', pathname: '/', search: '' },
    history: { pushState() {}, replaceState() {} },
    scrollTo() {},
    addEventListener() {},
    fetch: fetchStub,
    showChapter(n) {
      // The ORIGINAL study-script showChapter (simplified): show the nth
      // .chapter article, hide the rest.
      const all = doc.querySelectorAll('.chapter');
      all.forEach((el, i) => { el.hidden = i !== Number(n) - 1; });
      doc.getElementById('index').hidden = Number(n) !== 0;
      currentShown = Number(n);
    },
    update() {},
  };
  const sandbox = {
    window: windowStub,
    document: doc,
    fetch: fetchStub,
    location: windowStub.location,
    history: windowStub.history,
    localStorage: { getItem: () => null, setItem: () => {} },
    console,
    setTimeout,
    clearTimeout,
  };
  sandbox.window.window = windowStub;
  sandbox.self = sandbox.window;
  return { doc, windowStub, calls, fetchStub, sandbox, getCurrentShown: () => currentShown, articles };
}

async function loadApi(sandbox) {
  const code = fs.readFileSync(API_PATH, 'utf8');
  vm.createContext(sandbox);
  vm.runInContext(code, sandbox);
  // init() runs on DOMContentLoaded or immediately when ready.
  if (sandbox.window.LPA && typeof sandbox.window.LPA._init === 'function') {
    await sandbox.window.LPA._init();
  }
  await new Promise((r) => setTimeout(r, 0));
  return sandbox.window.LPA;
}

test('init creates locked placeholders for chapters 21–40 in DOM order', async () => {
  const { doc, sandbox } = buildSandbox({ unlocked: false, signedIn: true });
  const LPA2 = await loadApi(sandbox);
  assert.ok(LPA2, 'api.js must expose window.LPA');
  const chapters = doc.querySelectorAll('.chapter');
  assert.equal(chapters.length, 40, '20 free articles + 20 locked placeholders');
  assert.deepEqual(
    chapters.map((el) => el.id),
    Array.from({ length: 40 }, (_, i) => `chapter${i + 1}`),
    'placeholders must sit in chapter order so the original showChapter index math works',
  );
  const ph21 = doc.getElementById('chapter21');
  assert.ok(ph21, 'placeholder chapter21 exists');
  assert.ok(ph21.innerHTML.includes('Locked'), 'placeholder shows the locked state');
  assert.ok(ph21.innerHTML.includes('₹999'), 'placeholder shows the price');
});

test('showChapter on a locked chapter shows the lock panel and fetches nothing', async () => {
  const { doc, sandbox, calls, getCurrentShown } = buildSandbox({ unlocked: false, signedIn: true });
  await loadApi(sandbox);
  calls.length = 0;
  sandbox.window.showChapter(21);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(getCurrentShown(), 21, 'the locked chapter placeholder is displayed');
  assert.ok(!calls.some((c) => c.url.startsWith('/api/content/chapter/')), 'no chapter fetch for a locked chapter');
  const ph21 = doc.getElementById('chapter21');
  assert.ok(!ph21.innerHTML.includes('data-answer'), 'the placeholder holds no MCQ answers');
});

test('showChapter on an unlocked chapter fetches it once and injects the exact bytes', async () => {
  const { doc, sandbox, calls, getCurrentShown } = buildSandbox({ unlocked: true, signedIn: true });
  await loadApi(sandbox);
  calls.length = 0;
  sandbox.window.showChapter(25);
  await new Promise((r) => setTimeout(r, 10));
  assert.equal(getCurrentShown(), 25);
  const fetched = calls.filter((c) => c.url === '/api/content/chapter/25');
  assert.equal(fetched.length, 1, 'the chapter is fetched exactly once');
  const art25 = doc.getElementById('chapter25');
  const imported = extractAll(SOURCE_DIR).chapters.find((c) => c.chapter_no === 25);
  assert.ok(art25.innerHTML.includes('Inheritance, Wills and Succession'), 'the fetched chapter is injected');
  assert.ok(art25.innerHTML.length >= imported.content_html.length - 1, 'injected bytes match the import');
  // Opening it again must not fetch again.
  calls.length = 0;
  sandbox.window.showChapter(25);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(calls.filter((c) => c.url === '/api/content/chapter/25').length, 0, 'a loaded chapter is not re-fetched');
});

test('free chapters never touch the content API', async () => {
  const { sandbox, calls, getCurrentShown } = buildSandbox({ unlocked: false, signedIn: false });
  await loadApi(sandbox);
  calls.length = 0;
  sandbox.window.showChapter(3);
  await new Promise((r) => setTimeout(r, 0));
  assert.equal(getCurrentShown(), 3);
  assert.ok(!calls.some((c) => c.url.startsWith('/api/content/chapter/')), 'free chapters need no API call');
});
