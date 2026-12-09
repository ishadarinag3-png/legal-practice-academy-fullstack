// sync-engine.test.mjs — the progress-sync state machine from
// assets/sync.js (Phase 3, Worker B). The engine is driven with a fake
// API (in-memory "server"), a fake localStorage store, fake timers and a
// fixed clock, so every path — including offline and failed sync — is
// exercised without a network, a DOM or a database.

import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SYNC_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'assets', 'sync.js');

const SYNC = (() => {
  const code = fs.readFileSync(SYNC_PATH, 'utf8');
  const moduleStub = { exports: {} };
  const ctx = { module: moduleStub, console };
  vm.createContext(ctx);
  vm.runInContext(code, ctx);
  return moduleStub.exports;
})();

const plain = (v) => JSON.parse(JSON.stringify(v));
const TODAY = '2026-12-09';
const NOW = () => new Date('2026-12-09T10:00:00');
const flush = async () => { await new Promise((r) => setTimeout(r, 0)); await new Promise((r) => setTimeout(r, 0)); };

function createFakeTimers() {
  let now = 0;
  let nextId = 0;
  const timers = new Map(); // id -> { fn, at, ms|null }
  return {
    setTimeout(fn, ms) { const id = ++nextId; timers.set(id, { fn, at: now + ms, ms: null }); return id; },
    clearTimeout(id) { timers.delete(id); },
    setInterval(fn, ms) { const id = ++nextId; timers.set(id, { fn, at: now + ms, ms }); return id; },
    clearInterval(id) { timers.delete(id); },
    pending() { return timers.size; },
    advance(ms) {
      now += ms;
      let fired = true;
      while (fired) {
        fired = false;
        for (const [id, t] of [...timers.entries()]) {
          if (t.at <= now) {
            timers.delete(id);
            if (t.ms != null) timers.set(id, { fn: t.fn, at: now + t.ms, ms: t.ms });
            t.fn();
            fired = true;
          }
        }
      }
    },
  };
}

// In-memory "server" + call log. Failure counters make the next N calls
// of a kind throw, so tests can script offline-then-online sequences.
function createFakeApi({ failGets = 0, failPuts = 0, failBookmarks = 0, failNotes = 0 } = {}) {
  const calls = [];
  const server = { completedChapters: [], studySecondsByDay: {}, bookmarks: [], notes: [] };
  let getsLeft = failGets, putsLeft = failPuts, bmLeft = failBookmarks, noteLeft = failNotes;
  const fail = (counter) => counter > 0;
  return {
    calls,
    server,
    setFailures({ gets = 0, puts = 0, bookmarks = 0, notes = 0 } = {}) {
      getsLeft = gets; putsLeft = puts; bmLeft = bookmarks; noteLeft = notes;
    },
    async getProgress() {
      calls.push(['getProgress']);
      if (fail(getsLeft)) { getsLeft -= 1; throw new Error('network down'); }
      return { completedChapters: [...server.completedChapters], studySecondsByDay: { ...server.studySecondsByDay } };
    },
    async putProgress(chapters, seconds) {
      calls.push(['putProgress', [...chapters], seconds]);
      if (fail(putsLeft)) { putsLeft -= 1; throw new Error('network down'); }
      for (const c of chapters) if (!server.completedChapters.includes(c)) server.completedChapters.push(c);
      server.completedChapters.sort((a, b) => a - b);
      if (seconds) server.studySecondsByDay[TODAY] = (server.studySecondsByDay[TODAY] || 0) + seconds;
      return { completedChapters: [...server.completedChapters] };
    },
    async getBookmarks() {
      calls.push(['getBookmarks']);
      if (fail(getsLeft)) { getsLeft -= 1; throw new Error('network down'); }
      return { bookmarks: server.bookmarks.map((b) => ({ ...b })) };
    },
    async postBookmark(chapterNo, sectionId) {
      calls.push(['postBookmark', chapterNo, sectionId]);
      if (fail(bmLeft)) { bmLeft -= 1; throw new Error('network down'); }
      const exists = server.bookmarks.some((b) => b.chapterNo === chapterNo && b.sectionId === sectionId);
      if (!exists) server.bookmarks.push({ chapterNo, sectionId, createdAt: '2026-12-09T10:00:00.000Z' });
      return { bookmarked: true, chapterNo, sectionId };
    },
    async getNotes() {
      calls.push(['getNotes']);
      if (fail(getsLeft)) { getsLeft -= 1; throw new Error('network down'); }
      return { notes: server.notes.map((n) => ({ ...n })) };
    },
    async putNote(chapterNo, body) {
      calls.push(['putNote', chapterNo, body]);
      if (fail(noteLeft)) { noteLeft -= 1; throw new Error('network down'); }
      const hit = server.notes.find((n) => n.chapterNo === chapterNo);
      if (hit) { hit.body = body; hit.updatedAt = '2026-12-09T10:00:00.000Z'; }
      else server.notes.push({ chapterNo, body, updatedAt: '2026-12-09T10:00:00.000Z' });
      return { chapterNo, body };
    },
  };
}

function createFakeStore(local, syncState = null) {
  let data = JSON.parse(JSON.stringify(local));
  let state = syncState ? JSON.parse(JSON.stringify(syncState)) : null;
  return {
    readLocal: () => JSON.parse(JSON.stringify(data)),
    writeLocal: (merged) => { data = JSON.parse(JSON.stringify(merged)); },
    readSyncState: () => (state ? JSON.parse(JSON.stringify(state)) : null),
    writeSyncState: (s) => { state = JSON.parse(JSON.stringify(s)); },
    data: () => JSON.parse(JSON.stringify(data)),
    state: () => (state ? JSON.parse(JSON.stringify(state)) : null),
  };
}

function buildEngine({ api, store, timers = createFakeTimers(), statuses = [] } = {}) {
  const engine = SYNC.createSyncEngine({
    api,
    store,
    timers,
    now: NOW,
    onStatus: (state, text) => { statuses.push([state, text]); },
  });
  return { engine, timers, statuses };
}

const EMPTY_LOCAL = { done: [], days: {}, bookmarks: [], notes: [] };

// --- Signed-out behaviour ---------------------------------------------------

test('engine: signed-out syncNow is a no-op — no network, local untouched', async () => {
  const api = createFakeApi();
  const store = createFakeStore({ done: [1], days: {}, bookmarks: [], notes: [] });
  const { engine } = buildEngine({ api, store });
  const res = await engine.syncNow();
  assert.equal(res.ok, false);
  assert.equal(res.reason, 'signed-out');
  assert.deepEqual(api.calls, []);
  assert.deepEqual(store.data().done, [1]);
  assert.equal(engine.getState().state, 'signed-out');
});

// --- Sign-in sync / migration ------------------------------------------------

test('engine: sign-in sync merges server state, uploads local-only items, records migration', async () => {
  const api = createFakeApi();
  api.server.completedChapters = [3, 4];
  api.server.studySecondsByDay = { [TODAY]: 400 };
  const store = createFakeStore({
    done: [1, 2, 3],
    days: { [TODAY]: 900 },
    bookmarks: [{ chapter: 5, section: null, title: 'Chapter 5', savedAt: '2026-12-09T09:00:00.000Z' }],
    notes: [{ chapter: 7, section: null, text: 'My note', updatedAt: '2026-12-09T09:00:00.000Z' }],
  });
  const { engine, statuses } = buildEngine({ api, store });
  await engine.onAuthChange(true);
  await flush();
  // Merged local state: union of chapters, max of study days.
  assert.deepEqual(store.data().done, [1, 2, 3, 4]);
  assert.equal(store.data().days[TODAY], 900);
  assert.equal(store.data().bookmarks.length, 1);
  assert.equal(store.data().notes.length, 1);
  // Server received exactly the local-only chapters and the study delta.
  const put = api.calls.find((c) => c[0] === 'putProgress');
  assert.deepEqual(plain(put[1]), [1, 2]);
  assert.equal(put[2], 900);
  assert.deepEqual(plain(api.server.completedChapters), [1, 2, 3, 4]);
  assert.equal(api.server.studySecondsByDay[TODAY], 1300);
  // Sync state: migrated, and `sent` covers everything sent for today.
  assert.equal(store.state().migrated, true);
  assert.deepEqual(plain(store.state().sent), { day: TODAY, seconds: 1300 });
  assert.equal(engine.getState().state, 'saved-to-account');
  assert.ok(statuses.some(([s]) => s === 'saved-to-account'));
});

test('engine: migration no-wipe end-to-end — empty server, local survives and uploads', async () => {
  const api = createFakeApi();
  const store = createFakeStore({
    done: [1, 2, 3],
    days: { [TODAY]: 450 },
    bookmarks: [
      { chapter: 5, section: null, title: 'Chapter 5', savedAt: '2026-12-09T09:00:00.000Z' },
      { chapter: 6, section: 'c6-2', title: 'A section', savedAt: '2026-12-09T09:00:00.000Z' },
    ],
    notes: [{ chapter: 7, section: null, text: 'My note', updatedAt: '2026-12-09T09:00:00.000Z' }],
  });
  const { engine } = buildEngine({ api, store });
  await engine.onAuthChange(true);
  await flush();
  // Nothing local was wiped…
  assert.deepEqual(store.data().done, [1, 2, 3]);
  assert.equal(store.data().bookmarks.length, 2);
  assert.equal(store.data().notes.length, 1);
  // …and the server now holds all of it.
  assert.deepEqual(plain(api.server.completedChapters), [1, 2, 3]);
  assert.equal(api.server.studySecondsByDay[TODAY], 450);
  assert.equal(api.server.bookmarks.length, 2);
  assert.equal(api.server.notes.length, 1);
});

test('engine: concurrent syncNow calls share one sync (no duplicate uploads)', async () => {
  const api = createFakeApi();
  const store = createFakeStore({ done: [1], days: { [TODAY]: 60 }, bookmarks: [], notes: [] });
  const { engine } = buildEngine({ api, store });
  // Start the sign-in sync and two more syncs before any of them can finish.
  const p0 = engine.onAuthChange(true);
  const p1 = engine.syncNow();
  const p2 = engine.syncNow();
  const [a, b, c] = await Promise.all([p0, p1, p2]);
  assert.equal(a.ok, true);
  assert.equal(b.ok, true);
  assert.equal(c.ok, true);
  assert.equal(api.calls.filter((c) => c[0] === 'putProgress').length, 1);
  assert.equal(api.calls.filter((c) => c[0] === 'getProgress').length, 1);
});

// --- Failed sync / retries ----------------------------------------------------

test('engine: a failed GET leaves local state and `sent` untouched, then retries', async () => {
  const api = createFakeApi({ failGets: 1 });
  const store = createFakeStore({ done: [1, 2], days: { [TODAY]: 300 }, bookmarks: [], notes: [] });
  const { engine, timers, statuses } = buildEngine({ api, store });
  await engine.onAuthChange(true);
  await flush();
  // First attempt failed: nothing was written anywhere.
  assert.deepEqual(store.data().done, [1, 2]);
  assert.equal(store.state(), null);
  assert.equal(engine.getState().state, 'retry-wait');
  assert.ok(statuses.some(([s, t]) => s === 'retry-wait' && t === 'Sync failed — will retry, nothing lost'));
  assert.equal(timers.pending(), 1);
  // The retry (1 s later) succeeds: the same delta goes up exactly once.
  timers.advance(1000);
  await flush();
  assert.equal(engine.getState().state, 'saved-to-account');
  assert.equal(api.server.studySecondsByDay[TODAY], 300);
  assert.equal(api.calls.filter((c) => c[0] === 'putProgress').length, 1);
});

test('syncStatusText: the exhausted-retries state says the sync failed (N-P3-3)', () => {
  // After 5 exhausted retries the engine sets state 'failed'; the footer
  // must say so instead of falling through to 'Saved on this device'.
  assert.equal(SYNC.syncStatusText('failed'), 'Sync failed — will retry, nothing lost');
  assert.equal(SYNC.syncStatusText('sync-failed'), 'Sync failed — will retry, nothing lost');
  assert.equal(SYNC.syncStatusText('saved-on-device'), 'Saved on this device');
});

test('engine: after MAX_ATTEMPTS failures it stops retrying until the next trigger', async () => {
  const api = createFakeApi({ failGets: 100 });
  const store = createFakeStore({ done: [1], days: {}, bookmarks: [], notes: [] });
  const { engine, timers, statuses } = buildEngine({ api, store });
  await engine.onAuthChange(true);
  await flush();
  // Attempts: initial + retries at 1s, 2s, 4s, 8s = 5 total.
  for (const wait of [1000, 2000, 4000, 8000]) { timers.advance(wait); await flush(); }
  assert.equal(api.calls.filter((c) => c[0] === 'getProgress').length, 5);
  assert.equal(engine.getState().state, 'failed');
  assert.equal(timers.pending(), 0);
  // The footer text for the exhausted state names the failure (N-P3-3).
  assert.ok(statuses.some(([s, t]) => s === 'failed' && t === 'Sync failed — will retry, nothing lost'));
  // A new trigger (local change) restarts the cycle.
  api.setFailures({ gets: 0 });
  engine.onLocalChange();
  timers.advance(2000);
  await flush();
  assert.equal(engine.getState().state, 'saved-to-account');
});

test('engine: partial failure does not double-send study seconds', async () => {
  const api = createFakeApi({ failBookmarks: 1 });
  const store = createFakeStore({
    done: [1],
    days: { [TODAY]: 900 },
    bookmarks: [{ chapter: 5, section: null, title: 'Chapter 5', savedAt: '2026-12-09T09:00:00.000Z' }],
    notes: [],
  });
  const { engine, timers } = buildEngine({ api, store });
  await engine.onAuthChange(true);
  await flush();
  // PUT landed, bookmark POST failed: `sent` was already persisted, so
  // the retry must not send the study delta again.
  assert.equal(store.state().sent.seconds, 900);
  assert.equal(engine.getState().state, 'retry-wait');
  timers.advance(1000);
  await flush();
  assert.equal(engine.getState().state, 'saved-to-account');
  const puts = api.calls.filter((c) => c[0] === 'putProgress');
  // The retry sends nothing new: `sent` was persisted when the first
  // PUT landed, so the second attempt's plan has no study delta and no
  // new chapters — the PUT is skipped entirely.
  assert.equal(puts.length, 1, 'one PUT total, not one per attempt');
  assert.equal(puts.reduce((sum, c) => sum + c[2], 0), 900, '900 seconds sent in total, not 1800');
  assert.equal(api.server.studySecondsByDay[TODAY], 900);
  assert.equal(api.server.bookmarks.length, 1);
});

test('engine: signing out cancels a pending retry', async () => {
  const api = createFakeApi({ failGets: 100 });
  const store = createFakeStore({ done: [1], days: {}, bookmarks: [], notes: [] });
  const { engine, timers } = buildEngine({ api, store });
  await engine.onAuthChange(true);
  await flush();
  assert.equal(engine.getState().state, 'retry-wait');
  assert.equal(timers.pending(), 1);
  await engine.onAuthChange(false);
  assert.equal(timers.pending(), 0);
  assert.equal(engine.getState().state, 'signed-out');
  timers.advance(60000);
  await flush();
  assert.equal(api.calls.filter((c) => c[0] === 'getProgress').length, 1, 'no retry after sign-out');
});

// --- Debounce / periodic -------------------------------------------------------

test('engine: rapid local changes debounce to one sync', async () => {
  const api = createFakeApi();
  const store = createFakeStore({ done: [1], days: {}, bookmarks: [], notes: [] });
  const { engine, timers } = buildEngine({ api, store });
  await engine.onAuthChange(true);
  await flush();
  const getsBefore = api.calls.filter((c) => c[0] === 'getProgress').length;
  engine.onLocalChange();
  engine.onLocalChange();
  engine.onLocalChange();
  timers.advance(2000);
  await flush();
  assert.equal(api.calls.filter((c) => c[0] === 'getProgress').length, getsBefore + 1);
});

test('engine: periodic check syncs only when dirty or stale', async () => {
  const api = createFakeApi();
  const store = createFakeStore({ done: [1], days: {}, bookmarks: [], notes: [] });
  const { engine } = buildEngine({ api, store });
  await engine.onAuthChange(true);
  await flush();
  const getsBefore = api.calls.filter((c) => c[0] === 'getProgress').length;
  await engine.periodicCheck();
  assert.equal(api.calls.filter((c) => c[0] === 'getProgress').length, getsBefore, 'clean + fresh: no sync');
  engine.onLocalChange();
  await engine.periodicCheck();
  assert.equal(api.calls.filter((c) => c[0] === 'getProgress').length, getsBefore + 1, 'dirty: syncs');
});

// --- Merge outcomes through the engine ------------------------------------------

test('engine: server-newer note wins locally and is not re-uploaded', async () => {
  const api = createFakeApi();
  api.server.notes = [{ chapterNo: 8, body: 'Server newer', updatedAt: '2026-12-09T11:00:00.000Z' }];
  const store = createFakeStore({
    done: [],
    days: {},
    bookmarks: [],
    notes: [{ chapter: 8, section: null, text: 'Local older', updatedAt: '2026-12-09T08:00:00.000Z' }],
  });
  const { engine } = buildEngine({ api, store });
  await engine.onAuthChange(true);
  await flush();
  assert.equal(store.data().notes[0].text, 'Server newer');
  assert.equal(api.calls.filter((c) => c[0] === 'putNote').length, 0);
});

test('engine: chapter-level bookmark uploads with sectionId null and merges back', async () => {
  const api = createFakeApi();
  const store = createFakeStore({
    done: [],
    days: {},
    bookmarks: [{ chapter: 5, section: null, title: 'Chapter 5', savedAt: '2026-12-09T09:00:00.000Z' }],
    notes: [],
  });
  const { engine } = buildEngine({ api, store });
  await engine.onAuthChange(true);
  await flush();
  const post = api.calls.find((c) => c[0] === 'postBookmark');
  assert.deepEqual(plain(post), ['postBookmark', 5, null]);
  assert.equal(api.server.bookmarks.length, 1);
  assert.equal(api.server.bookmarks[0].sectionId, null);
  assert.equal(store.data().bookmarks[0].section, null);
});

test('engine: yesterday’s sync state means today starts with a fresh delta', async () => {
  const api = createFakeApi();
  api.server.studySecondsByDay = { '2026-12-08': 500, [TODAY]: 0 };
  const store = createFakeStore(
    { done: [], days: { '2026-12-08': 500, [TODAY]: 120 }, bookmarks: [], notes: [] },
    { migrated: true, lastSyncedAt: '2026-12-08T20:00:00.000Z', sent: { day: '2026-12-08', seconds: 500 } },
  );
  const { engine } = buildEngine({ api, store });
  await engine.onAuthChange(true);
  await flush();
  const put = api.calls.find((c) => c[0] === 'putProgress');
  assert.equal(put[2], 120, 'only today’s 120 seconds go up, not yesterday’s 500');
  assert.equal(api.server.studySecondsByDay[TODAY], 120);
});
