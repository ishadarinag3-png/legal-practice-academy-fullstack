// sync-browser.test.mjs — the browser bootstrap of assets/sync.js
// (Phase 3, Worker B): window.LPA_sync wiring, local-writer hooks, and
// the footer status line, driven in a vm context with a stub window /
// document / localStorage and a stub LPA client. No real browser, no
// network, no database. The merge engine itself is covered in
// test/sync-engine.test.mjs; this file proves the browser glue around
// it — including the no-wipe property through the REAL localStorage
// store code (readLocalStore/writeLocalStore).

import test from 'node:test';
import assert from 'node:assert/strict';
import vm from 'node:vm';
import fs from 'node:fs';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const SYNC_PATH = path.join(path.dirname(fileURLToPath(import.meta.url)), '..', 'assets', 'sync.js');
const SYNC_CODE = fs.readFileSync(SYNC_PATH, 'utf8');

const flush = async () => { await new Promise((r) => setTimeout(r, 0)); await new Promise((r) => setTimeout(r, 0)); };

function createLocalStorage(seed = {}) {
  const store = { ...seed };
  return {
    store,
    getItem(k) { return k in store ? store[k] : null; },
    setItem(k, v) { store[k] = String(v); },
    removeItem(k) { delete store[k]; },
  };
}

function loadSync({ signedIn = false, api = {}, seed = {} } = {}) {
  const localStorage = createLocalStorage(seed);
  const statusEl = { textContent: '' };
  const documentStub = {
    hidden: false,
    getElementById: (id) => (id === 'lpa-sync-status' ? statusEl : null),
    addEventListener: () => {},
  };
  const calls = [];
  const callsLog = { toggleComplete: 0, wbToggleBookmark: 0, wbSaveNote: 0 };
  const windowStub = {
    document: documentStub,
    addEventListener: () => {},
    toggleComplete: (n) => { callsLog.toggleComplete += 1; calls.push(['toggleComplete', n]); },
    wbToggleBookmark: (c, s, t) => { callsLog.wbToggleBookmark += 1; calls.push(['wbToggleBookmark', c, s]); },
    wbSaveNote: (n) => { callsLog.wbSaveNote += 1; calls.push(['wbSaveNote', n]); },
    LPA: {
      _init: async () => {},
      isSignedIn: () => signedIn,
      getProgress: api.getProgress || (async () => ({ completedChapters: [], studySecondsByDay: {} })),
      putProgress: api.putProgress || (async () => ({ completedChapters: [] })),
      getBookmarks: api.getBookmarks || (async () => ({ bookmarks: [] })),
      postBookmark: api.postBookmark || (async () => ({ bookmarked: true })),
      getNotes: api.getNotes || (async () => ({ notes: [] })),
      putNote: api.putNote || (async () => ({})),
    },
  };
  const moduleStub = { exports: {} };
  const ctx = {
    module: moduleStub,
    console,
    localStorage,
    window: windowStub,
    // In a real browser `document` is a top-level global, not only
    // window.document — sync.js reads the bare global in renderStatus.
    document: documentStub,
    setTimeout, clearTimeout, setInterval, clearInterval,
  };
  vm.createContext(ctx);
  vm.runInContext(SYNC_CODE, ctx);
  return {
    LPA_sync: windowStub.LPA_sync,
    windowStub,
    statusEl,
    localStorage,
    calls,
    callsLog,
    stop: () => { try { windowStub.LPA_sync.engine.stop(); } catch { /* already stopped */ } },
  };
}

const todayKey = () => {
  const d = new Date();
  return [d.getFullYear(), String(d.getMonth() + 1).padStart(2, '0'), String(d.getDate()).padStart(2, '0')].join('-');
};

test('browser bootstrap: LPA_sync exists, local writers are wrapped, signed-out status shown', async () => {
  const t = loadSync({ signedIn: false });
  try {
    assert.ok(t.LPA_sync, 'window.LPA_sync must be defined');
    for (const fn of ['mergeCompletedChapters', 'mergeBookmarks', 'mergeNotes', 'planUpload', 'createSyncEngine', 'onAuthChange']) {
      assert.equal(typeof t.LPA_sync[fn], 'function', `LPA_sync.${fn} missing`);
    }
    // The originals still run, wrapped with the sync hook.
    assert.equal(t.windowStub.toggleComplete._lpaSyncWrapped, true);
    t.windowStub.toggleComplete(3);
    assert.equal(t.callsLog.toggleComplete, 1);
    await flush();
    // Signed out: the footer says so, and no sync ran.
    assert.equal(t.statusEl.textContent, 'Saved on this device — sign in to save to your account');
    assert.equal(t.localStorage.store['lpa-sync-state-v1'], undefined);
  } finally {
    t.stop();
  }
});

test('browser bootstrap: sign-in sync through the real store keeps local progress (no-wipe)', async () => {
  const putCalls = [];
  const today = todayKey();
  const t = loadSync({
    signedIn: true,
    seed: {
      'lpa-phase1-preview-v132': JSON.stringify({ done: [1, 2], last: 2 }),
      'lpa-civil-study-v1': JSON.stringify({ goal: 30, days: { [today]: 120 } }),
      'lpa-bookmarks': JSON.stringify([{ chapter: 5, section: null, title: 'Chapter 5', savedAt: '2026-12-09T09:00:00.000Z' }]),
      'lpa-notes': JSON.stringify([]),
    },
    api: {
      putProgress: async (chapters, seconds) => {
        putCalls.push([chapters, seconds]);
        return { completedChapters: chapters };
      },
    },
  });
  try {
    await flush();
    await flush();
    assert.equal(t.statusEl.textContent, 'Saved to your account');
    assert.deepEqual(JSON.parse(JSON.stringify(putCalls)), [[[1, 2], 120]]);
    // Local progress survived the migration untouched…
    assert.deepEqual(JSON.parse(t.localStorage.store['lpa-phase1-preview-v132']).done, [1, 2]);
    assert.equal(JSON.parse(t.localStorage.store['lpa-civil-study-v1']).days[today], 120);
    assert.equal(JSON.parse(t.localStorage.store['lpa-bookmarks']).length, 1);
    // …and the sync state records the migration.
    const syncState = JSON.parse(t.localStorage.store['lpa-sync-state-v1']);
    assert.equal(syncState.migrated, true);
    assert.deepEqual(syncState.sent, { day: today, seconds: 120 });
  } finally {
    t.stop();
  }
});

test('browser bootstrap: toggling a chapter while signed in schedules a sync (debounced)', async () => {
  const putCalls = [];
  const t = loadSync({
    signedIn: true,
    seed: { 'lpa-phase1-preview-v132': JSON.stringify({ done: [], last: 0 }) },
    api: {
      getProgress: async () => ({ completedChapters: [], studySecondsByDay: {} }),
      putProgress: async (chapters, seconds) => { putCalls.push([chapters, seconds]); return { completedChapters: chapters }; },
    },
  });
  try {
    await flush();
    await flush();
    const before = putCalls.length;
    // Simulate the learner marking chapter 4 complete: the real
    // toggleComplete writes localStorage; the wrapped hook then syncs.
    const saved = JSON.parse(t.localStorage.store['lpa-phase1-preview-v132']);
    saved.done = [4];
    t.localStorage.setItem('lpa-phase1-preview-v132', JSON.stringify(saved));
    t.windowStub.toggleComplete(4);
    await new Promise((r) => setTimeout(r, 2500)); // past the 2 s debounce
    await flush();
    assert.equal(putCalls.length, before + 1);
    assert.deepEqual(JSON.parse(JSON.stringify(putCalls[putCalls.length - 1])), [[4], 0]);
  } finally {
    t.stop();
  }
});
