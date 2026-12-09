// sync-merge.test.mjs — pure merge/plan/retry/status functions from
// assets/sync.js (Phase 3, Worker B). No DOM, no network, no database.
// sync.js is a classic browser script, so it is loaded in a vm context
// with a stub `module` object, the same way test/frontend.test.mjs loads
// assets/api.js. Values returned from the vm realm are JSON round-tripped
// into this realm before deepStrictEqual (the two realms have different
// Object/Array prototypes).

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

// Re-create a vm-realm value as a plain value in this realm.
const plain = (v) => JSON.parse(JSON.stringify(v));

const TODAY = '2026-12-09';

// --- Key inventory: the 8 Phase 0 keys are never renamed -------------------

test('sync keys: all 8 Phase 0 localStorage keys exist unchanged, plus the new sync-state key', () => {
  assert.deepEqual(plain(SYNC.KEYS), {
    progress: 'lpa-phase1-preview-v132',
    study: 'lpa-civil-study-v1',
    checks: 'lpa-phase03-checks',
    theme: 'lpa-theme',
    fontSize: 'lpa-font-size',
    bookmarks: 'lpa-bookmarks',
    notes: 'lpa-notes',
    recent: 'lpa-recent-visits',
    syncState: 'lpa-sync-state-v1',
  });
});

// --- Completed chapters: union ---------------------------------------------

test('mergeCompletedChapters: union, sorted, de-duplicated', () => {
  assert.deepEqual(plain(SYNC.mergeCompletedChapters([1, 3], [2, 3, 4])), [1, 2, 3, 4]);
  assert.deepEqual(plain(SYNC.mergeCompletedChapters([], [])), []);
  assert.deepEqual(plain(SYNC.mergeCompletedChapters([5, 5, 5], [])), [5]);
});

test('mergeCompletedChapters: invalid entries are dropped, never stored', () => {
  assert.deepEqual(plain(SYNC.mergeCompletedChapters([0, 1, 201, 2.5, '3', null], [40])), [1, 40]);
});

// --- Study seconds: per-day max merge + delta -------------------------------

test('mergeDays: per-day max of local and server totals', () => {
  assert.deepEqual(
    plain(SYNC.mergeDays({ '2026-12-08': 300, '2026-12-09': 100 }, { '2026-12-09': 900, '2026-12-07': 60 })),
    { '2026-12-07': 60, '2026-12-08': 300, '2026-12-09': 900 },
  );
  assert.deepEqual(plain(SYNC.mergeDays({}, {})), {});
});

test('mergeDays: bad day keys and negative values are dropped', () => {
  assert.deepEqual(
    plain(SYNC.mergeDays({ 'not-a-day': 100, '2026-12-09': -5 }, { '2026-12-09': 120 })),
    { '2026-12-09': 120 },
  );
});

test('studyDeltaSeconds: local today minus already-sent, floored at 0', () => {
  const state = { sent: { day: TODAY, seconds: 600 } };
  assert.equal(SYNC.studyDeltaSeconds({ [TODAY]: 900 }, state, TODAY), 300);
  assert.equal(SYNC.studyDeltaSeconds({ [TODAY]: 600 }, state, TODAY), 0);
  // Local behind what was sent (another tab wrote a smaller value): no negative delta.
  assert.equal(SYNC.studyDeltaSeconds({ [TODAY]: 100 }, state, TODAY), 0);
});

test('studyDeltaSeconds: sync state for another day means nothing sent today', () => {
  const state = { sent: { day: '2026-12-08', seconds: 9999 } };
  assert.equal(SYNC.studyDeltaSeconds({ [TODAY]: 120 }, state, TODAY), 120);
  assert.equal(SYNC.studyDeltaSeconds({ [TODAY]: 120 }, null, TODAY), 120);
  assert.equal(SYNC.studyDeltaSeconds({}, null, TODAY), 0);
  // No study today at all: nothing to send, even with an old state.
  assert.equal(SYNC.studyDeltaSeconds({ '2026-12-08': 500 }, { sent: { day: '2026-12-08', seconds: 500 } }, TODAY), 0);
});

// --- Bookmarks: union by (chapter, section) ---------------------------------

test('mergeBookmarks: union by chapter+section; local keeps its title', () => {
  const local = [
    { chapter: 5, section: 'c5-3', title: 'My title', savedAt: '2026-12-09T10:00:00.000Z' },
    { chapter: 5, section: null, title: 'Chapter 5', savedAt: '2026-12-09T09:00:00.000Z' },
  ];
  const server = [
    { chapterNo: 5, sectionId: 'c5-3', createdAt: '2026-12-09T08:00:00.000Z' },
    { chapterNo: 7, sectionId: 'c7-1', createdAt: '2026-12-09T08:00:00.000Z' },
  ];
  const merged = plain(SYNC.mergeBookmarks(local, server));
  assert.equal(merged.length, 3);
  // The local copy wins for the shared bookmark (it carries the title).
  assert.equal(merged.find((b) => b.chapter === 5 && b.section === 'c5-3').title, 'My title');
  // A server-only bookmark gets a plain title, never "undefined".
  const fromServer = merged.find((b) => b.chapter === 7);
  assert.equal(fromServer.section, 'c7-1');
  assert.equal(fromServer.title, 'Chapter 7');
  assert.equal(fromServer.savedAt, '2026-12-09T08:00:00.000Z');
  // A chapter-level bookmark (section null) is a different id from a
  // section bookmark on the same chapter — both survive.
  assert.ok(merged.some((b) => b.chapter === 5 && b.section === null));
});

test('mergeBookmarks: server chapter-level bookmark (sectionId null) round-trips', () => {
  const merged = plain(SYNC.mergeBookmarks([], [
    { chapterNo: 9, sectionId: null, createdAt: '2026-12-09T08:00:00.000Z' },
  ]));
  assert.deepEqual(merged, [{ chapter: 9, section: null, title: 'Chapter 9', savedAt: '2026-12-09T08:00:00.000Z' }]);
});

test('mergeBookmarks: invalid chapters are dropped', () => {
  const merged = plain(SYNC.mergeBookmarks(
    [{ chapter: 201, section: null, title: 'x', savedAt: '2026-12-09T00:00:00.000Z' }],
    [{ chapterNo: 0, sectionId: 'c0-1', createdAt: '2026-12-09T00:00:00.000Z' }],
  ));
  assert.deepEqual(merged, []);
});

// --- Notes: later updatedAt wins per chapter ---------------------------------

test('mergeNotes: later updatedAt wins per chapter; both sides kept otherwise', () => {
  const local = [
    { chapter: 7, section: null, text: 'Local newer', updatedAt: '2026-12-09T12:00:00.000Z' },
    { chapter: 8, section: null, text: 'Local older', updatedAt: '2026-12-09T08:00:00.000Z' },
    { chapter: 9, section: null, text: 'Local only', updatedAt: '2026-12-09T08:00:00.000Z' },
  ];
  const server = [
    { chapterNo: 7, body: 'Server older', updatedAt: '2026-12-09T10:00:00.000Z' },
    { chapterNo: 8, body: 'Server newer', updatedAt: '2026-12-09T11:00:00.000Z' },
    { chapterNo: 10, body: 'Server only', updatedAt: '2026-12-09T08:00:00.000Z' },
  ];
  const merged = plain(SYNC.mergeNotes(local, server));
  assert.equal(merged.length, 4);
  assert.equal(merged.find((n) => n.chapter === 7).text, 'Local newer');
  assert.equal(merged.find((n) => n.chapter === 8).text, 'Server newer');
  assert.equal(merged.find((n) => n.chapter === 9).text, 'Local only');
  assert.equal(merged.find((n) => n.chapter === 10).text, 'Server only');
});

test('mergeNotes: equal timestamps break toward the server (deterministic)', () => {
  const merged = plain(SYNC.mergeNotes(
    [{ chapter: 7, section: null, text: 'Local', updatedAt: '2026-12-09T10:00:00.000Z' }],
    [{ chapterNo: 7, body: 'Server', updatedAt: '2026-12-09T10:00:00.000Z' }],
  ));
  assert.equal(merged[0].text, 'Server');
});

test('mergeNotes: blank local text never beats a server note', () => {
  const merged = plain(SYNC.mergeNotes(
    [{ chapter: 7, section: null, text: '   ', updatedAt: '2026-12-09T12:00:00.000Z' }],
    [{ chapterNo: 7, body: 'Server note', updatedAt: '2026-12-09T10:00:00.000Z' }],
  ));
  assert.equal(merged[0].text, 'Server note');
});

// --- Upload plan --------------------------------------------------------------

test('planUpload: only what the server lacks (or is older than local) is sent', () => {
  const local = {
    done: [1, 2, 3],
    days: { [TODAY]: 900 },
    bookmarks: [{ chapter: 5, section: null, title: 'Chapter 5', savedAt: '2026-12-09T09:00:00.000Z' }],
    notes: [{ chapter: 7, section: null, text: 'Local newer', updatedAt: '2026-12-09T12:00:00.000Z' }],
  };
  const server = {
    completedChapters: [2, 3, 4],
    studySecondsByDay: { [TODAY]: 400 },
    bookmarks: [],
    notes: [{ chapterNo: 7, body: 'Server older', updatedAt: '2026-12-09T10:00:00.000Z' }],
  };
  const plan = plain(SYNC.planUpload(local, server, { sent: { day: TODAY, seconds: 600 } }, TODAY));
  assert.deepEqual(plan.completedChapters, [1]);
  assert.equal(plan.studySeconds, 300);
  assert.equal(plan.bookmarksToAdd.length, 1);
  assert.equal(plan.bookmarksToAdd[0].chapter, 5);
  assert.deepEqual(plan.notesToPut, [{ chapterNo: 7, body: 'Local newer' }]);
});

test('planUpload: nothing new locally means nothing is sent', () => {
  const plan = plain(SYNC.planUpload(
    { done: [1], days: { [TODAY]: 100 }, bookmarks: [], notes: [] },
    {
      completedChapters: [1], studySecondsByDay: { [TODAY]: 100 },
      bookmarks: [], notes: [],
    },
    { sent: { day: TODAY, seconds: 100 } },
    TODAY,
  ));
  assert.deepEqual(plan, { completedChapters: [], studySeconds: 0, bookmarksToAdd: [], notesToPut: [] });
});

// --- Migration no-wipe property -------------------------------------------------

test('migration no-wipe: local chapters/bookmarks/notes survive when the server is empty', () => {
  const local = {
    done: [1, 2, 3],
    days: { [TODAY]: 450 },
    bookmarks: [
      { chapter: 5, section: null, title: 'Chapter 5', savedAt: '2026-12-09T09:00:00.000Z' },
      { chapter: 6, section: 'c6-2', title: 'A section', savedAt: '2026-12-09T09:00:00.000Z' },
    ],
    notes: [{ chapter: 7, section: null, text: 'My note', updatedAt: '2026-12-09T09:00:00.000Z' }],
  };
  const emptyServer = { completedChapters: [], studySecondsByDay: {}, bookmarks: [], notes: [] };
  // The merge keeps everything local…
  assert.deepEqual(plain(SYNC.mergeCompletedChapters(local.done, emptyServer.completedChapters)), [1, 2, 3]);
  assert.equal(plain(SYNC.mergeBookmarks(local.bookmarks, emptyServer.bookmarks)).length, 2);
  assert.equal(plain(SYNC.mergeNotes(local.notes, emptyServer.notes)).length, 1);
  // …and the upload plan carries all of it to the server.
  const plan = plain(SYNC.planUpload(local, emptyServer, null, TODAY));
  assert.deepEqual(plan.completedChapters, [1, 2, 3]);
  assert.equal(plan.studySeconds, 450);
  assert.equal(plan.bookmarksToAdd.length, 2);
  assert.deepEqual(plan.notesToPut, [{ chapterNo: 7, body: 'My note' }]);
});

// --- Retries -------------------------------------------------------------------

test('nextRetryDelayMs: exponential backoff, capped at 30 seconds', () => {
  assert.equal(SYNC.nextRetryDelayMs(0), 1000);
  assert.equal(SYNC.nextRetryDelayMs(1), 2000);
  assert.equal(SYNC.nextRetryDelayMs(2), 4000);
  assert.equal(SYNC.nextRetryDelayMs(3), 8000);
  assert.equal(SYNC.nextRetryDelayMs(4), 16000);
  assert.equal(SYNC.nextRetryDelayMs(5), 30000);
  assert.equal(SYNC.nextRetryDelayMs(10), 30000);
  assert.equal(SYNC.MAX_ATTEMPTS, 5);
});

// --- Status strings --------------------------------------------------------------

test('syncStatusText: plain language for every state', () => {
  assert.equal(SYNC.syncStatusText('saved-on-device'), 'Saved on this device');
  assert.equal(SYNC.syncStatusText('syncing'), 'Saving to your account…');
  assert.equal(SYNC.syncStatusText('saved-to-account'), 'Saved to your account');
  assert.equal(SYNC.syncStatusText('sync-failed'), 'Sync failed — will retry, nothing lost');
  assert.equal(SYNC.syncStatusText('signed-out'), 'Saved on this device — sign in to save to your account');
  // Unknown state degrades to the local-only wording, never a blank.
  assert.equal(SYNC.syncStatusText('whatever'), 'Saved on this device');
});
