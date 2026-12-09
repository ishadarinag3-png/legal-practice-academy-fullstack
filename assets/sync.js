/* Legal Practice Academy — progress sync (Phase 3, Worker B).
 *
 * Wires the browser's local progress/bookmarks/notes to the Phase 1
 * server API (/api/me/progress, /api/me/bookmarks, /api/me/notes) when
 * the learner is SIGNED IN. Signed-out learners keep exactly the old
 * local-only behaviour: no network calls, no prompts, no forced sign-in.
 *
 * Rules this file lives by (ARCHITECTURE.md §7.4, API.md "Progress sync"):
 *  - The 8 localStorage keys are NEVER renamed (see KEYS below). Local
 *    storage stays the offline cache; the server is the durable store
 *    after a merge.
 *  - Merge rule: completed chapters = union (a PUT only ever ADDS);
 *    study seconds = per-day totals, the client sends SECONDS STUDIED
 *    SINCE ITS LAST SYNC (a delta) and the server adds them to today's
 *    total; bookmarks = union by (chapter, section); notes = the copy
 *    with the later updated_at wins per chapter.
 *  - Migration is the first sign-in sync: the union merge makes it
 *    lossless by construction — local chapters/bookmarks/notes survive
 *    even when the server list is empty (proven by
 *    test/sync-merge.test.mjs "migration no-wipe" and
 *    test/sync-engine.test.mjs "migration no-wipe end-to-end").
 *  - A failed sync never loses local data: the local copy is untouched
 *    and the already-sent study seconds are recorded the moment the
 *    progress PUT lands, so a retry never sends the same delta twice.
 *    Retries are bounded (5 attempts, exponential backoff, capped at
 *    30 s); after that the engine waits for the next trigger (a local
 *    change, coming back online, or the next sign-in).
 *  - The learner is told in plain language what is saved where
 *    (element #lpa-sync-status in the footer): "Saved on this device",
 *    "Saving to your account…", "Saved to your account",
 *    "Sync failed — will retry, nothing lost".
 *  - The browser NEVER sends a price, a role, or an unlock flag; the
 *    server decides all of those. No secrets in this file.
 *
 * Known limits (see API.md "Progress sync" — stated, not hidden):
 *  - Study seconds for PAST days can never upload: PUT /api/me/progress
 *    credits only today. Past-day totals merge into the local display
 *    only.
 *  - Un-marking a chapter complete, or deleting a bookmark/note locally,
 *    does not propagate to the server (union merge); the next sync
 *    re-adds the server copy locally. That is the §7.4 rule, not a bug.
 *  - If a progress PUT is applied by the server but its response is
 *    lost on the network, the retry sends the same delta once more.
 *    The Phase 1 API has no idempotency key for study seconds.
 *
 * Pure helpers and createSyncEngine are exported through a module.exports
 * guard so Node tests can load this file directly; the guard is inert in
 * the browser. The engine takes its API, storage, timers and clock as
 * dependencies so tests can drive it with fakes (no DOM, no network).
 */
(function () {
  'use strict';

  /* ------------------------------------------------------------------ */
  /* Constants and pure helpers (no DOM, no network — unit-tested).      */
  /* ------------------------------------------------------------------ */

  // The 8 Phase 0 keys (BASELINE-AUDIT.md §2) — NEVER renamed — plus the
  // one new key this file adds for its own bookkeeping (lpa-sync-state-v1).
  var KEYS = {
    progress: 'lpa-phase1-preview-v132',
    study: 'lpa-civil-study-v1',
    checks: 'lpa-phase03-checks',
    theme: 'lpa-theme',
    fontSize: 'lpa-font-size',
    bookmarks: 'lpa-bookmarks',
    notes: 'lpa-notes',
    recent: 'lpa-recent-visits',
    syncState: 'lpa-sync-state-v1',
  };

  var MAX_ATTEMPTS = 5;
  var SYNC_DEBOUNCE_MS = 2000; // wait after a local change before syncing
  var SYNC_INTERVAL_MS = 60000; // periodic check while signed in
  var STALE_SYNC_MS = 10 * 60 * 1000; // re-sync if the last sync is older

  function isValidChapter(n) {
    return typeof n === 'number' && Number.isInteger(n) && n >= 1 && n <= 200;
  }

  function isDayKey(k) {
    return typeof k === 'string' && /^\d{4}-\d{2}-\d{2}$/.test(k);
  }

  // Local-date day key, the same rule the study script uses.
  function dayKeyOf(date) {
    var d = date instanceof Date ? date : new Date(date);
    return [
      d.getFullYear(),
      String(d.getMonth() + 1).padStart(2, '0'),
      String(d.getDate()).padStart(2, '0'),
    ].join('-');
  }

  function toSeconds(v) {
    var n = Math.floor(Number(v) || 0);
    return n > 0 ? n : 0;
  }

  function parseTime(v) {
    var t = Date.parse(v);
    return Number.isFinite(t) ? t : -1;
  }

  // Completed chapters = union, sorted, valid chapter numbers only.
  // Strict: only values that already ARE integers count. A string '3'
  // or a float in a stored list is corrupt data — drop it, never guess.
  function mergeCompletedChapters(localDone, serverCompleted) {
    var seen = {};
    var out = [];
    var all = (Array.isArray(localDone) ? localDone : [])
      .concat(Array.isArray(serverCompleted) ? serverCompleted : []);
    for (var i = 0; i < all.length; i++) {
      var n = all[i];
      if (!isValidChapter(n) || seen[n]) continue;
      seen[n] = true;
      out.push(n);
    }
    out.sort(function (a, b) { return a - b; });
    return out;
  }

  // Study seconds = per-day max of the two totals. Days are never summed
  // here: each device sends its own delta, and the server holds the sum.
  function mergeDays(localDays, serverDays) {
    var out = {};
    var keys = {};
    var i, k;
    localDays = localDays || {};
    serverDays = serverDays || {};
    for (k in localDays) keys[k] = true;
    for (k in serverDays) keys[k] = true;
    for (k in keys) {
      if (!isDayKey(k)) continue;
      var v = Math.max(toSeconds(localDays[k]), toSeconds(serverDays[k]));
      if (v > 0) out[k] = v;
    }
    return out;
  }

  // Seconds studied today that the server has not seen yet: local today
  // minus what this device already sent for today (0 when the sync state
  // belongs to another day, or there is no sync state yet).
  function studyDeltaSeconds(localDays, syncState, today) {
    var localToday = toSeconds((localDays || {})[today]);
    var sent = 0;
    if (syncState && syncState.sent && syncState.sent.day === today) {
      sent = toSeconds(syncState.sent.seconds);
    }
    return Math.max(0, localToday - sent);
  }

  function bookmarkKey(b) {
    return b.chapter + ':' + (b.section == null ? '' : b.section);
  }

  function normLocalBookmark(b) {
    if (!b || !isValidChapter(Number(b.chapter))) return null;
    return {
      chapter: Number(b.chapter),
      section: b.section == null ? null : String(b.section),
      title: b.title ? String(b.title) : 'Chapter ' + Number(b.chapter),
      savedAt: b.savedAt ? String(b.savedAt) : new Date().toISOString(),
    };
  }

  function normServerBookmark(b) {
    if (!b || !isValidChapter(Number(b.chapterNo))) return null;
    return {
      chapter: Number(b.chapterNo),
      section: b.sectionId == null ? null : String(b.sectionId),
      title: 'Chapter ' + Number(b.chapterNo),
      savedAt: b.createdAt ? String(b.createdAt) : new Date().toISOString(),
    };
  }

  // Bookmarks = union by (chapter, section). The local copy wins for a
  // shared bookmark (it carries the title the learner saw); a server-only
  // bookmark gets the plain "Chapter N" title, never "undefined".
  function mergeBookmarks(local, server) {
    var seen = {};
    var out = [];
    var i, b;
    local = Array.isArray(local) ? local : [];
    server = Array.isArray(server) ? server : [];
    for (i = 0; i < local.length; i++) {
      b = normLocalBookmark(local[i]);
      if (!b || seen[bookmarkKey(b)]) continue;
      seen[bookmarkKey(b)] = true;
      out.push(b);
    }
    for (i = 0; i < server.length; i++) {
      b = normServerBookmark(server[i]);
      if (!b || seen[bookmarkKey(b)]) continue;
      seen[bookmarkKey(b)] = true;
      out.push(b);
    }
    out.sort(function (a, b) {
      if (a.chapter !== b.chapter) return a.chapter - b.chapter;
      if (a.section === b.section) return 0;
      if (a.section == null) return -1;
      if (b.section == null) return 1;
      return a.section < b.section ? -1 : 1;
    });
    return out;
  }

  function normLocalNote(n) {
    if (!n || !isValidChapter(Number(n.chapter))) return null;
    var text = n.text == null ? '' : String(n.text);
    if (text.trim() === '') return null; // blank local text never wins
    return {
      chapter: Number(n.chapter),
      section: null,
      text: text,
      updatedAt: n.updatedAt ? String(n.updatedAt) : new Date(0).toISOString(),
    };
  }

  function normServerNote(n) {
    if (!n || !isValidChapter(Number(n.chapterNo))) return null;
    var body = n.body == null ? '' : String(n.body);
    if (body.trim() === '') return null;
    return {
      chapter: Number(n.chapterNo),
      section: null,
      text: body,
      updatedAt: n.updatedAt ? String(n.updatedAt) : new Date(0).toISOString(),
    };
  }

  // Notes = later updatedAt wins per chapter; an exact tie goes to the
  // server (deterministic — the server is the source of truth after merge).
  function mergeNotes(local, server) {
    var byChapter = {};
    var i, n;
    local = Array.isArray(local) ? local : [];
    server = Array.isArray(server) ? server : [];
    for (i = 0; i < local.length; i++) {
      n = normLocalNote(local[i]);
      if (n) byChapter[n.chapter] = n;
    }
    for (i = 0; i < server.length; i++) {
      n = normServerNote(server[i]);
      if (!n) continue;
      var cur = byChapter[n.chapter];
      if (!cur || parseTime(n.updatedAt) >= parseTime(cur.updatedAt)) byChapter[n.chapter] = n;
    }
    var out = Object.keys(byChapter).map(function (k) { return byChapter[k]; });
    out.sort(function (a, b) { return a.chapter - b.chapter; });
    return out;
  }

  // What this sync must upload: local chapters the server lacks, today's
  // unsynced study delta, local bookmarks the server lacks, local notes
  // that are newer than the server's (or that the server lacks).
  function planUpload(local, server, syncState, today) {
    local = local || {};
    server = server || {};
    var serverChapters = {};
    (Array.isArray(server.completedChapters) ? server.completedChapters : []).forEach(function (n) { serverChapters[Number(n)] = true; });
    var completedChapters = mergeCompletedChapters(local.done, []).filter(function (n) { return !serverChapters[n]; });
    var studySeconds = studyDeltaSeconds(local.days, syncState, today);
    var serverBm = {};
    (Array.isArray(server.bookmarks) ? server.bookmarks : []).forEach(function (b) {
      var nb = normServerBookmark(b);
      if (nb) serverBm[bookmarkKey(nb)] = true;
    });
    var bookmarksToAdd = mergeBookmarks(local.bookmarks, []).filter(function (b) { return !serverBm[bookmarkKey(b)]; });
    var serverNotes = {};
    (Array.isArray(server.notes) ? server.notes : []).forEach(function (n) {
      var nn = normServerNote(n);
      if (nn) serverNotes[nn.chapter] = nn;
    });
    var notesToPut = [];
    (Array.isArray(local.notes) ? local.notes : []).forEach(function (n) {
      var ln = normLocalNote(n);
      if (!ln) return;
      var sn = serverNotes[ln.chapter];
      if (!sn || parseTime(ln.updatedAt) > parseTime(sn.updatedAt)) {
        notesToPut.push({ chapterNo: ln.chapter, body: ln.text });
      }
    });
    return { completedChapters: completedChapters, studySeconds: studySeconds, bookmarksToAdd: bookmarksToAdd, notesToPut: notesToPut };
  }

  function nextRetryDelayMs(attempt) {
    if (!(attempt >= 0)) attempt = 0;
    return Math.min(1000 * Math.pow(2, attempt), 30000);
  }

  function syncStatusText(state) {
    switch (state) {
      case 'syncing': return 'Saving to your account…';
      case 'saved-to-account': return 'Saved to your account';
      case 'sync-failed':
      case 'failed': return 'Sync failed — will retry, nothing lost';
      case 'signed-out': return 'Saved on this device — sign in to save to your account';
      case 'saved-on-device':
      default: return 'Saved on this device';
    }
  }

  /* ------------------------------------------------------------------ */
  /* Sync engine (state machine — dependency-injected for tests).        */
  /* ------------------------------------------------------------------ */

  function createSyncEngine(deps) {
    deps = deps || {};
    var api = deps.api || {};
    var store = deps.store || {};
    var timers = deps.timers || null;
    if (!timers) {
      timers = {
        setTimeout: (typeof setTimeout === 'function') ? setTimeout : function () { return 0; },
        clearTimeout: (typeof clearTimeout === 'function') ? clearTimeout : function () {},
        setInterval: (typeof setInterval === 'function') ? setInterval : function () { return 0; },
        clearInterval: (typeof clearInterval === 'function') ? clearInterval : function () {},
      };
    }
    var nowFn = deps.now || function () { return new Date(); };
    var onStatus = deps.onStatus || function () {};

    var signedIn = false;
    var state = 'signed-out';
    var attempts = 0;
    var dirty = false;
    var syncPromise = null;
    var debounceTimer = null;
    var retryTimer = null;
    var intervalTimer = null;
    var lastSyncedAt = 0;

    function setState(next) {
      state = next;
      var text = next === 'retry-wait' ? syncStatusText('sync-failed') : syncStatusText(next);
      try { onStatus(next, text); } catch (e) { /* status display never breaks sync */ }
    }

    function clearRetry() {
      if (retryTimer != null) { try { timers.clearTimeout(retryTimer); } catch (e) {} retryTimer = null; }
    }

    function clearDebounce() {
      if (debounceTimer != null) { try { timers.clearTimeout(debounceTimer); } catch (e) {} debounceTimer = null; }
    }

    function clearAllTimers() {
      clearRetry();
      clearDebounce();
      if (intervalTimer != null) { try { timers.clearInterval(intervalTimer); } catch (e) {} intervalTimer = null; }
    }

    function fail(err) {
      attempts += 1;
      if (attempts < MAX_ATTEMPTS) {
        setState('retry-wait');
        retryTimer = timers.setTimeout(function () {
          retryTimer = null;
          syncNow();
        }, nextRetryDelayMs(attempts - 1));
      } else {
        setState('failed');
      }
      return { ok: false, error: err };
    }

    async function runSync() {
      var today = dayKeyOf(nowFn());
      var fetched, serverProgress, serverBookmarks, serverNotes;
      try {
        fetched = await Promise.all([api.getProgress(), api.getBookmarks(), api.getNotes()]);
        serverProgress = fetched[0];
        serverBookmarks = fetched[1];
        serverNotes = fetched[2];
        // The LPA client answers null when the API is unreachable; a null
        // here is a failed sync, not an empty server.
        if (!serverProgress || !serverBookmarks || !serverNotes) throw new Error('Server state unavailable.');
      } catch (err) {
        return fail(err);
      }
      var local = store.readLocal();
      var syncState = store.readSyncState() || null;
      var server = {
        completedChapters: Array.isArray(serverProgress.completedChapters) ? serverProgress.completedChapters : [],
        studySecondsByDay: serverProgress.studySecondsByDay || {},
        bookmarks: Array.isArray(serverBookmarks.bookmarks) ? serverBookmarks.bookmarks : [],
        notes: Array.isArray(serverNotes.notes) ? serverNotes.notes : [],
      };
      var plan = planUpload(local, server, syncState, today);
      var serverToday = toSeconds(server.studySecondsByDay[today]);
      try {
        if (plan.completedChapters.length > 0 || plan.studySeconds > 0) {
          await api.putProgress(plan.completedChapters, plan.studySeconds);
          // The progress PUT is the only non-idempotent upload (the
          // server ADDS the delta), so its bookkeeping is written the
          // moment it lands — before the bookmark/note uploads. A later
          // failure must not send the same delta twice.
          store.writeSyncState({
            migrated: true,
            lastSyncedAt: nowFn().toISOString(),
            sent: { day: today, seconds: serverToday + plan.studySeconds },
          });
          store.writeLocal({
            done: mergeCompletedChapters(local.done, server.completedChapters),
            days: mergeDays(local.days, server.studySecondsByDay),
            bookmarks: local.bookmarks,
            notes: local.notes,
          });
          local = store.readLocal();
        }
        for (var i = 0; i < plan.bookmarksToAdd.length; i++) {
          await api.postBookmark(plan.bookmarksToAdd[i].chapter, plan.bookmarksToAdd[i].section);
        }
        if (plan.bookmarksToAdd.length > 0) {
          store.writeLocal({
            done: local.done,
            days: local.days,
            bookmarks: mergeBookmarks(local.bookmarks, server.bookmarks),
            notes: local.notes,
          });
          local = store.readLocal();
        }
        for (var j = 0; j < plan.notesToPut.length; j++) {
          await api.putNote(plan.notesToPut[j].chapterNo, plan.notesToPut[j].body);
        }
        // Final merged write: pulls in anything the server had that the
        // local copy lacked (another device's chapters, notes, bookmarks).
        store.writeLocal({
          done: mergeCompletedChapters(local.done, server.completedChapters),
          days: mergeDays(local.days, server.studySecondsByDay),
          bookmarks: mergeBookmarks(local.bookmarks, server.bookmarks),
          notes: mergeNotes(local.notes, server.notes),
        });
        if (plan.completedChapters.length === 0 && plan.studySeconds === 0) {
          // Nothing uploaded: `sent` still advances to the server's today
          // total, so a later local delta is measured from the right base.
          store.writeSyncState({
            migrated: true,
            lastSyncedAt: nowFn().toISOString(),
            sent: { day: today, seconds: serverToday },
          });
        }
      } catch (err) {
        return fail(err);
      }
      attempts = 0;
      dirty = false;
      lastSyncedAt = nowFn().getTime();
      setState('saved-to-account');
      return { ok: true };
    }

    function syncNow() {
      if (!signedIn) {
        if (state !== 'signed-out') setState('signed-out');
        return Promise.resolve({ ok: false, reason: 'signed-out' });
      }
      if (state === 'syncing' && syncPromise) return syncPromise;
      clearRetry();
      clearDebounce();
      setState('syncing');
      syncPromise = runSync().then(function (result) {
        syncPromise = null;
        return result;
      });
      return syncPromise;
    }

    function scheduleSync() {
      clearDebounce();
      debounceTimer = timers.setTimeout(function () {
        debounceTimer = null;
        syncNow();
      }, SYNC_DEBOUNCE_MS);
    }

    function onLocalChange() {
      dirty = true;
      if (signedIn) scheduleSync();
    }

    function onAuthChange(value) {
      signedIn = !!value;
      if (!signedIn) {
        clearAllTimers();
        attempts = 0;
        dirty = false;
        setState('signed-out');
        return Promise.resolve({ ok: false, reason: 'signed-out' });
      }
      attempts = 0;
      // Signing in IS the migration trigger: the first sync uploads the
      // learner's existing browser-saved progress (union merge — nothing
      // is wiped, even against an empty server).
      return syncNow();
    }

    function periodicCheck() {
      if (!signedIn) return Promise.resolve({ ok: false, reason: 'signed-out' });
      var stale = nowFn().getTime() - lastSyncedAt > STALE_SYNC_MS;
      if (!dirty && !stale) return Promise.resolve({ ok: false, reason: 'up-to-date' });
      return syncNow();
    }

    function start() {
      stop();
      intervalTimer = timers.setInterval(function () { periodicCheck(); }, SYNC_INTERVAL_MS);
    }

    function stop() {
      clearAllTimers();
    }

    function getState() {
      return { state: state, signedIn: signedIn, attempts: attempts, dirty: dirty };
    }

    return {
      syncNow: syncNow,
      scheduleSync: scheduleSync,
      onLocalChange: onLocalChange,
      onAuthChange: onAuthChange,
      periodicCheck: periodicCheck,
      start: start,
      stop: stop,
      getState: getState,
    };
  }

  /* ------------------------------------------------------------------ */
  /* Browser wiring (localStorage store, status line, local-change hooks).*/
  /* ------------------------------------------------------------------ */

  function readJSON(key, fallback) {
    try {
      var v = JSON.parse(localStorage.getItem(key) || 'null');
      return v == null ? fallback : v;
    } catch (e) {
      return fallback;
    }
  }

  function writeJSON(key, val) {
    try {
      localStorage.setItem(key, JSON.stringify(val));
    } catch (e) {
      /* storage full/blocked: the local copy is lost, the server copy (if
         synced) still stands; the study script shows its storage warning */
    }
  }

  function readSaved() {
    var s = readJSON(KEYS.progress, { done: [], last: 0 });
    if (!Array.isArray(s.done)) s.done = [];
    return s;
  }

  function readStats() {
    var s = readJSON(KEYS.study, { goal: 30, days: {} });
    if (!s.days || typeof s.days !== 'object' || Array.isArray(s.days)) s.days = {};
    return s;
  }

  function readLocalStore() {
    var bm = readJSON(KEYS.bookmarks, []);
    var notes = readJSON(KEYS.notes, []);
    return {
      done: readSaved().done,
      days: readStats().days,
      bookmarks: Array.isArray(bm) ? bm : [],
      notes: Array.isArray(notes) ? notes : [],
    };
  }

  function writeLocalStore(merged) {
    var saved = readSaved();
    saved.done = merged.done;
    writeJSON(KEYS.progress, saved);
    var stats = readStats();
    stats.days = merged.days;
    writeJSON(KEYS.study, stats);
    writeJSON(KEYS.bookmarks, merged.bookmarks);
    writeJSON(KEYS.notes, merged.notes);
    refreshInMemoryCopies(merged);
  }

  // The other inline scripts keep their own in-memory copies. After a
  // merge, bring them in step so their next write does not clobber the
  // merged state with a stale one:
  //  - the first script's global `saved` binding (assets/nav.js reads
  //    the same binding) gets the merged chapter list;
  //  - the study timer re-reads its key on `storage` events when it is
  //    not running (its write() also max-merges stored days — see the
  //    note on write() in index.html), so dispatch synthetic events;
  //  - the dashboard re-renders from localStorage on update().
  function refreshInMemoryCopies(merged) {
    try {
      if (typeof saved !== 'undefined' && saved) saved.done = merged.done.slice();
    } catch (e) { /* the first script has not run: nothing to refresh */ }
    try {
      if (typeof window !== 'undefined' && typeof window.StorageEvent === 'function') {
        window.dispatchEvent(new window.StorageEvent('storage', { key: KEYS.progress }));
        window.dispatchEvent(new window.StorageEvent('storage', { key: KEYS.study }));
      }
    } catch (e) { /* synthetic events are best-effort */ }
    try {
      if (typeof window !== 'undefined' && typeof window.update === 'function') window.update();
    } catch (e) { /* re-render is best-effort */ }
  }

  function readSyncStateStore() {
    var s = readJSON(KEYS.syncState, null);
    if (!s || typeof s !== 'object') return null;
    return s;
  }

  function writeSyncStateStore(state) {
    writeJSON(KEYS.syncState, state);
  }

  function renderStatus(state) {
    var el = null;
    try {
      if (typeof document !== 'undefined') el = document.getElementById('lpa-sync-status');
    } catch (e) { /* no DOM: nothing to show */ }
    if (el) el.textContent = syncStatusText(state === 'retry-wait' ? 'sync-failed' : state);
  }

  var browserEngine = null;
  var authNotified = false;

  function wrapLocalWriter(name) {
    try {
      if (typeof window === 'undefined') return;
      if (typeof window[name] !== 'function' || window[name]._lpaSyncWrapped) return;
      var prev = window[name];
      var wrapped = function () {
        var r = prev.apply(this, arguments);
        if (browserEngine) browserEngine.onLocalChange();
        return r;
      };
      wrapped._lpaSyncWrapped = true;
      window[name] = wrapped;
    } catch (e) { /* a hook that cannot attach must not break studying */ }
  }

  function initBrowser() {
    if (typeof window === 'undefined' || !window.LPA || !window.document) return;
    var LPA = window.LPA;
    browserEngine = createSyncEngine({
      api: {
        getProgress: LPA.getProgress,
        putProgress: LPA.putProgress,
        getBookmarks: LPA.getBookmarks,
        postBookmark: LPA.postBookmark,
        getNotes: LPA.getNotes,
        putNote: LPA.putNote,
      },
      store: {
        readLocal: readLocalStore,
        writeLocal: writeLocalStore,
        readSyncState: readSyncStateStore,
        writeSyncState: writeSyncStateStore,
      },
      now: function () { return new Date(); },
      onStatus: renderStatus,
    });
    // Local writes schedule a debounced sync; the local behaviour itself
    // is unchanged (the originals run first, exactly as before).
    wrapLocalWriter('toggleComplete');
    wrapLocalWriter('wbToggleBookmark');
    wrapLocalWriter('wbSaveNote');
    if (typeof window.addEventListener === 'function') {
      window.addEventListener('online', function () { if (browserEngine) browserEngine.syncNow(); });
    }
    if (typeof document !== 'undefined' && typeof document.addEventListener === 'function') {
      document.addEventListener('visibilitychange', function () {
        if (!document.hidden && browserEngine) browserEngine.syncNow();
      });
    }
    var started = false;
    var startEngine = function () {
      if (started) return;
      started = true;
      SYNC_EXPORTS.engine = browserEngine; // live engine (tests + debugging)
      browserEngine.start();
      // api.js already called onAuthChange from its init when it knew the
      // sign-in state; only ask again if it never did.
      if (!authNotified && typeof LPA.isSignedIn === 'function') browserEngine.onAuthChange(LPA.isSignedIn());
    };
    if (typeof LPA._init === 'function') {
      try {
        var p = LPA._init();
        if (p && typeof p.then === 'function') p.then(startEngine, startEngine);
        else startEngine();
      } catch (e) {
        startEngine();
      }
    } else {
      startEngine();
    }
  }

  var SYNC_EXPORTS = {
    KEYS: KEYS,
    MAX_ATTEMPTS: MAX_ATTEMPTS,
    SYNC_DEBOUNCE_MS: SYNC_DEBOUNCE_MS,
    SYNC_INTERVAL_MS: SYNC_INTERVAL_MS,
    mergeCompletedChapters: mergeCompletedChapters,
    mergeDays: mergeDays,
    studyDeltaSeconds: studyDeltaSeconds,
    mergeBookmarks: mergeBookmarks,
    mergeNotes: mergeNotes,
    planUpload: planUpload,
    nextRetryDelayMs: nextRetryDelayMs,
    syncStatusText: syncStatusText,
    createSyncEngine: createSyncEngine,
    // Called by assets/api.js when the sign-in state changes (sign-in,
    // init, and any future sign-out path that refreshes auth state).
    onAuthChange: function (signedIn) {
      authNotified = true;
      if (browserEngine) return browserEngine.onAuthChange(signedIn);
      return Promise.resolve({ ok: false, reason: 'not-started' });
    },
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = SYNC_EXPORTS;
  }
  if (typeof window !== 'undefined' && window.document) {
    window.LPA_sync = SYNC_EXPORTS;
    initBrowser();
  }
})();
