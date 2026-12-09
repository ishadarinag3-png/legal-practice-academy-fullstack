/* Legal Practice Academy — client API + paywall (merged tree, Phases 0–2).
 *
 * Loaded LAST, after assets/phase-meta.js, the study script, nav.js and
 * the wb-script, as a classic script. It wraps window.showChapter and
 * window.update OUTERMOST, so every navigation path (chapter buttons,
 * the selector, deep links, nav.js's prev/next) goes through it.
 *
 * Rules this file lives by (see ARCHITECTURE.md §6.3 and docs/PAYWALL.md):
 *  - Chapters 1–20 are static and free: they never touch the content API.
 *  - Chapters 21–40 live in the database. The browser fetches one ONLY
 *    after the server says this user is unlocked; the fetch is
 *    GET /api/content/chapter/:n and the server answers 403 with no
 *    content bytes when the chapter is locked. A locked chapter is
 *    NEVER fetched, and its text is never in the page.
 *  - Unlock state is NEVER stored in localStorage. It is fetched fresh
 *    from GET /api/me/entitlements (and GET /api/auth/me) on every load.
 *    Progress, bookmarks and notes keep using the eight existing
 *    localStorage keys, unchanged (see BASELINE-AUDIT.md §2).
 *  - The browser NEVER sends a price or amount: POST /api/payments/
 *    create-order carries an empty body and the server reads ₹999
 *    (99,900 paise) from the products table. Payment verification is
 *    server-side HMAC; the browser only forwards Razorpay's response.
 *  - Chapters 41–200 are not written yet: they stay "not available".
 *  - Phase 3 sync (assets/sync.js) uses the /api/me/* client functions
 *    below (getProgress/putProgress, getBookmarks/postBookmark/
 *    deleteBookmark, getNotes/putNote). This file tells sync.js when the
 *    sign-in state changes (notifyAuthChange, called from
 *    refreshAuthState and at the end of init); sync.js never calls into
 *    the paywall or checkout code, and a missing sync script changes
 *    nothing here.
 *
 * Pure helpers (needsUnlock, isNotAvailable, lockPanelHtml,
 * parseDeepLink, buildCreateOrderRequest) are exported through a
 * module.exports guard so Node tests can require this file directly;
 * the guard is inert in the browser.
 */
(function () {
  'use strict';

  /* ------------------------------------------------------------------ */
  /* Constants and pure helpers (no DOM, no network — unit-tested).      */
  /* ------------------------------------------------------------------ */

  var PRICE_PAISE = 99900; // ₹999 — shown to the buyer; the server, not
  var PRICE_TEXT = '₹999'; // the browser, decides what is charged.
  var PRODUCT_SLUG = 'all-phases-2-20';

  var API = {
    me: '/api/auth/me',
    entitlements: '/api/me/entitlements',
    index: '/api/content/index',
    chapter: function (n) { return '/api/content/chapter/' + n; },
    createOrder: '/api/payments/create-order',
    verify: '/api/payments/verify',
    signin: '/api/auth/signin',
    signup: '/api/auth/signup',
  };

  function needsUnlock(n) {
    n = Number(n);
    return n >= 21 && n <= 40;
  }

  function isNotAvailable(n) {
    n = Number(n);
    return n >= 41 && n <= 200;
  }

  function escapeHtml(s) {
    return String(s == null ? '' : s)
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;')
      .replace(/'/g, '&#39;');
  }

  // The lock panel: built ONLY from public metadata (chapter title and
  // section/MCQ counts, which the directory already shows) plus fixed
  // copy. It contains no section ids, no MCQ markup, no answers and no
  // lesson text — a locked chapter leaks nothing.
  function lockPanelHtml(meta, state) {
    var n = Number(meta.chapter_no);
    var title = escapeHtml(meta.title || ('Chapter ' + n));
    var counts = (meta.section_count != null && meta.mcq_count != null)
      ? '<p>' + meta.section_count + ' sections · ' + meta.mcq_count + ' MCQs</p>'
      : '';
    var action = state === 'signed-out'
      ? '<p>This chapter is locked. Sign in to unlock it.</p>'
        + '<div class="lpa-lock-actions"><button type="button" class="lpa-btn-primary" data-lpa-action="sign-in">Sign in</button></div>'
      : '<p>This chapter is locked.</p>'
        + '<div class="lpa-lock-actions"><button type="button" class="lpa-btn-primary" data-lpa-action="unlock">Unlock all phases 2–20 — ₹999</button></div>';
    return '<div class="lpa-lock-panel" data-lpa-chapter="' + n + '">'
      + '<h2>Locked — ' + title + '</h2>'
      + counts
      + '<p class="lpa-lock-price">₹999</p>'
      + '<p class="lpa-lock-note">One-time payment · unlocks all phases 2–20</p>'
      + action
      + '<p class="lpa-lock-status" data-lpa-status></p>'
      + '</div>';
  }

  // Maps a location hash to the chapter it opens, or null when the hash
  // is not a chapter link. Chapters 41–200 have no content, so their
  // hashes map to nothing.
  function parseDeepLink(hash) {
    if (!hash || hash.charAt(0) !== '#') return null;
    var m = hash.match(/^#c(\d+)-\d+$/);
    if (m) {
      var n = Number(m[1]);
      return (n >= 1 && n <= 40) ? { chapter: n } : null;
    }
    m = hash.match(/^#chapter(\d+)$/);
    if (m) {
      var c = Number(m[1]);
      return (c >= 1 && c <= 40) ? { chapter: c } : null;
    }
    if (hash === '#phase04-assessment') return { chapter: 40 };
    return null;
  }

  // The section id a deep link wants to scroll to (after the chapter is
  // open), or null. Kept separate from parseDeepLink so that helper
  // returns exactly { chapter: n }.
  function parseDeepLinkSection(hash) {
    if (!hash || hash.charAt(0) !== '#') return null;
    if (hash === '#phase04-assessment') return 'phase04-assessment';
    var m = hash.match(/^#(c\d+-\d+)$/);
    return m ? m[1] : null;
  }

  // The create-order request. Deliberately empty: the price lives in the
  // database and the server reads it there. The browser sends no amount.
  function buildCreateOrderRequest() {
    return { url: API.createOrder, method: 'POST', body: {} };
  }

  /* ------------------------------------------------------------------ */
  /* State.                                                              */
  /* ------------------------------------------------------------------ */

  var initialized = false;
  var initPromise = null;
  var signedIn = false;
  var unlocked = false;
  var userEmail = null;
  var loaded = {};    // chapter number -> true once its HTML is injected
  var fetching = {};   // chapter number -> true while a fetch is in flight
  var indexByChapter = {}; // chapter number -> {title, section_count, mcq_count}
  var originalTexts = [];  // [element, original textContent] — restore on unlock
  var pendingScroll = null;

  // The content index may answer in snake_case (this phase's endpoint)
  // or camelCase (Worker C's Phase 1 endpoint); normalise so the client
  // works against either while the reviewer picks one shape.
  function normChapterRow(c) {
    if (!c) return null;
    return {
      chapter_no: Number(c.chapter_no != null ? c.chapter_no : c.chapterNo),
      title: c.title != null ? c.title : null,
      section_count: c.section_count != null ? c.section_count : c.sectionCount,
      mcq_count: c.mcq_count != null ? c.mcq_count : c.mcqCount,
    };
  }

  function metaFor(n) {
    if (indexByChapter[n]) return indexByChapter[n];
    // Fall back to the chapter selector's option text (phase-meta.js put
    // the public titles there), then to a bare "Chapter N".
    var sel = document.getElementById('chapterSelect');
    if (sel && sel.options) {
      for (var i = 0; i < sel.options.length; i++) {
        if (Number(sel.options[i].value) === n) {
          return { chapter_no: n, title: sel.options[i].textContent, section_count: null, mcq_count: null };
        }
      }
    }
    return { chapter_no: n, title: 'Chapter ' + n, section_count: null, mcq_count: null };
  }

  function panelState() {
    return signedIn ? 'locked' : 'signed-out';
  }

  function fetchJson(url, opts) {
    return fetch(url, opts).then(function (r) {
      if (!r.ok) return null;
      return r.json();
    }).catch(function () { return null; });
  }

  /* ------------------------------------------------------------------ */
  /* Phase 1 /api/me/* client functions, restored in the merge (review */
  /* §2 C-5f). Phase 2's client dropped them entirely; Phase 3's       */
  /* progress sync depends on them. Same endpoints and shapes as       */
  /* Phase 1's assets/api.js; the global stays window.LPA.              */
  /* ------------------------------------------------------------------ */

  function request(path, options) {
    options = options || {};
    return fetch(path, {
      method: options.method || 'GET',
      headers: { 'content-type': 'application/json' },
      credentials: 'same-origin',
      body: options.body ? JSON.stringify(options.body) : undefined,
    }).then(function (res) {
      return res.json().catch(function () { return null; }).then(function (data) {
        if (!res.ok) {
          var err = new Error((data && data.message) || ('Request failed: ' + res.status));
          err.status = res.status;
          err.code = data && data.error;
          throw err;
        }
        return data;
      });
    });
  }

  // Returns { user, unlocked } or null when not signed in / API down.
  function getMe() {
    return request(API.me).catch(function (err) {
      if (err.status === 401) return null;
      return null;
    });
  }

  function getEntitlements() {
    return request(API.entitlements).catch(function () {
      return { unlocked: [], apiUnavailable: true };
    });
  }

  function getProgress() {
    return request('/api/me/progress').catch(function () { return null; });
  }

  // completedChapters: array of chapter numbers to add (union merge).
  // studySeconds: seconds studied since the last sync (a delta, not a total).
  function putProgress(completedChapters, studySeconds) {
    return request('/api/me/progress', {
      method: 'PUT',
      body: { completedChapters: completedChapters || [], studySeconds: studySeconds || 0 },
    });
  }

  function getBookmarks() {
    return request('/api/me/bookmarks').catch(function () { return null; });
  }

  function getNotes() {
    return request('/api/me/notes').catch(function () { return null; });
  }

  // Phase 3 sync: upload one bookmark. sectionId is null for a
  // chapter-level bookmark ("Bookmark chapter") — migration 004 made
  // the server column nullable, so null round-trips.
  function postBookmark(chapterNo, sectionId) {
    return request('/api/me/bookmarks', {
      method: 'POST',
      body: { chapterNo: chapterNo, sectionId: sectionId == null ? null : sectionId },
    });
  }

  function deleteBookmark(chapterNo, sectionId) {
    return request('/api/me/bookmarks', {
      method: 'DELETE',
      body: { chapterNo: chapterNo, sectionId: sectionId == null ? null : sectionId },
    });
  }

  // Phase 3 sync: upload one note (one per chapter). An empty body
  // deletes the note on the server.
  function putNote(chapterNo, body) {
    return request('/api/me/notes', {
      method: 'PUT',
      body: { chapterNo: chapterNo, body: body },
    });
  }

  function isSignedIn() {
    return signedIn;
  }

  // Fetch one chapter through the entitlement-checked API.
  // Chapters 1-20 work for everyone; 21+ need sign-in + unlock.
  function getChapter(n) {
    return request(API.chapter(n));
  }

  function getContentIndex() {
    return request(API.index).catch(function () { return null; });
  }

  function hasUnlock(entitlements, slug) {
    slug = slug || PRODUCT_SLUG;
    return !!entitlements && Array.isArray(entitlements.unlocked) && entitlements.unlocked.indexOf(slug) !== -1;
  }

  /* ------------------------------------------------------------------ */
  /* Chapter loading.                                                    */
  /* ------------------------------------------------------------------ */

  function loadChapter(n) {
    if (loaded[n] || fetching[n]) return Promise.resolve();
    fetching[n] = true;
    var art = document.getElementById('chapter' + n);
    return fetch(API.chapter(n)).then(function (res) {
      if (!res.ok) {
        // 401/403 here means the session or unlock went away mid-visit.
        if (res.status === 401 || res.status === 403) {
          unlocked = false;
          signedIn = res.status !== 401 ? signedIn : false;
          if (art) art.innerHTML = lockPanelHtml(metaFor(n), panelState());
          applyLockLabels();
        } else if (art) {
          setLockStatus(art, 'Could not load this chapter. Please try again.');
        }
        return;
      }
      return res.json().then(function (data) {
        // Accept either response shape (content_html / contentHtml).
        var html = data && (data.content_html != null ? data.content_html : data.contentHtml);
        if (!data || typeof html !== 'string') return;
        if (art) {
          art.innerHTML = html;
          loaded[n] = true;
          wireInjectedChapter(art, n);
        }
      });
    }).catch(function () {
      if (art) setLockStatus(art, 'Could not load this chapter (network error). Please try again.');
    }).then(function () { delete fetching[n]; });
  }

  function setLockStatus(art, msg) {
    var el = art ? art.querySelector('[data-lpa-status]') : null;
    if (el) el.textContent = msg;
  }

  // After a chapter's HTML is injected, restore the behaviours the old
  // static scripts gave it at page load (they cannot see injected HTML):
  //  - chapters 30 and 35 end on "Return to index"; the old phase-04
  //    script turned those into "Next chapter →" buttons;
  //  - Phase 3 completion checklists persist in 'lpa-phase03-checks'
  //    (same key and shape as the old phase-03 script);
  //  - the personal-notes box loads its stored text when opened (the
  //    wb-script's toggle listener was attached at load, before this
  //    chapter existed; the save path already works — it is delegated).
  function wireInjectedChapter(art, n) {
    var i, el, btns, last;
    if (n === 30 || n === 35) {
      btns = art.querySelectorAll('.article-controls button');
      last = btns.length ? btns[btns.length - 1] : null;
      if (last && /Return to index/.test(last.textContent || '')) {
        last.setAttribute('onclick', 'showChapter(' + (n + 1) + ')');
        last.textContent = 'Next chapter →';
      }
    }
    if (n >= 21 && n <= 30) {
      var checks = {};
      try { checks = JSON.parse(localStorage.getItem('lpa-phase03-checks') || '{}') || {}; } catch (e) { checks = {}; }
      var boxes = art.querySelectorAll('[data-p3check]');
      for (i = 0; i < boxes.length; i++) {
        (function (box) {
          box.checked = !!checks[box.getAttribute('data-p3check')];
          box.addEventListener('change', function () {
            checks[box.getAttribute('data-p3check')] = box.checked;
            try { localStorage.setItem('lpa-phase03-checks', JSON.stringify(checks)); } catch (e) { /* storage full/blocked: checks just don't persist */ }
          });
        })(boxes[i]);
      }
    }
    var notes = art.querySelectorAll('details.wb-notes');
    for (i = 0; i < notes.length; i++) {
      (function (d) {
        d.addEventListener('toggle', function () {
          if (!d.open) return;
          var cn = Number(d.getAttribute('data-wb-notes'));
          var box = document.getElementById('wb-note-text-' + cn);
          if (!box) return;
          try {
            var list = JSON.parse(localStorage.getItem('lpa-notes') || '[]');
            var hit = null;
            if (Array.isArray(list)) {
              for (var k = 0; k < list.length; k++) {
                if (Number(list[k].chapter) === cn) { hit = list[k]; break; }
              }
            }
            box.value = hit ? (hit.text || '') : '';
          } catch (e) { /* ignore: the box just stays empty */ }
        });
      })(notes[i]);
    }
  }

  /* ------------------------------------------------------------------ */
  /* Lock labels (directory cards, roadmap, selector) and the visible-  */
  /* chapter hook that covers nav.js's prev/next path, which calls the  */
  /* original showChapter directly and so bypasses the wrapper below.   */
  /* Every navigation runs the study script's showChapter, which ends   */
  /* by calling the global update() — this wrapper runs after it.       */
  /* ------------------------------------------------------------------ */

  function rememberOriginal(el) {
    for (var i = 0; i < originalTexts.length; i++) {
      if (originalTexts[i][0] === el) return;
    }
    originalTexts.push([el, el.textContent]);
  }

  function applyLockLabels() {
    var i, el;
    if (unlocked) { clearLockLabels(); return; }
    // Chapter cards (phase 3 + 4): true counts from the content index
    // when we have them, plus the lock note. The study script rewrites
    // these spans on every update(), so this re-applies each time.
    var statuses = document.querySelectorAll('[data-status]');
    for (i = 0; i < statuses.length; i++) {
      el = statuses[i];
      var n = Number(el.getAttribute('data-status'));
      if (n < 21 || n > 40) continue;
      rememberOriginal(el);
      var meta = indexByChapter[n];
      var base = meta
        ? (meta.section_count + ' sections · ' + meta.mcq_count + ' MCQs')
        : el.textContent.replace(/ · Locked$/, '');
      el.textContent = base + ' · Locked — ₹999 unlocks all';
    }
    // Roadmap summaries for phases 3 and 4.
    var summaries = document.querySelectorAll('#study-roadmap summary, #index summary');
    for (i = 0; i < summaries.length; i++) {
      el = summaries[i];
      var t = el.textContent || '';
      if ((t.indexOf('Phase 03 —') === 0 || t.indexOf('Phase 04 —') === 0) && t.indexOf('Locked') < 0) {
        rememberOriginal(el);
        el.textContent = t + ' · Locked';
      }
    }
    // Roadmap roaditems: "✓ Content added" / "Available" → "Locked".
    var states = document.querySelectorAll('.roaditems .roadstate');
    for (i = 0; i < states.length; i++) {
      el = states[i];
      var li = el.parentNode;
      var btn = li ? li.querySelector('.roadlink') : null;
      var onclick = btn ? (btn.getAttribute('onclick') || '') : '';
      var m = onclick.match(/showChapter\((\d+)\)/);
      if (m && Number(m[1]) >= 21 && Number(m[1]) <= 40) {
        rememberOriginal(el);
        el.textContent = 'Locked — ₹999 unlocks all';
      }
    }
    // Chapter selector options 21–40.
    var sel = document.getElementById('chapterSelect');
    if (sel && sel.options) {
      for (i = 0; i < sel.options.length; i++) {
        var opt = sel.options[i];
        if (Number(opt.value) >= 21 && Number(opt.value) <= 40 && opt.textContent.indexOf('Locked') < 0) {
          rememberOriginal(opt);
          opt.textContent = opt.textContent + ' — Locked';
        }
      }
    }
    // Phase 3/4 home-section availability lines.
    var avail = document.querySelectorAll('[data-lpa-phase-availability]');
    for (i = 0; i < avail.length; i++) {
      el = avail[i];
      rememberOriginal(el);
      el.textContent = 'Chapters are locked — ₹999 unlocks all phases 2–20.';
    }
  }

  function clearLockLabels() {
    for (var i = 0; i < originalTexts.length; i++) {
      originalTexts[i][0].textContent = originalTexts[i][1];
    }
    originalTexts = [];
  }

  function maybeLoadVisibleChapter() {
    if (!unlocked) return;
    var arts = document.querySelectorAll('.chapter');
    for (var i = 0; i < arts.length; i++) {
      if (!arts[i].hidden) {
        var id = arts[i].id || '';
        var m = id.match(/^chapter(\d+)$/);
        if (m) {
          var n = Number(m[1]);
          if (needsUnlock(n) && !loaded[n]) loadChapter(n);
        }
      }
    }
  }

  /* ------------------------------------------------------------------ */
  /* Navigation wrappers.                                                */
  /* ------------------------------------------------------------------ */

  function scrollToPending() {
    if (!pendingScroll) return;
    var el = document.getElementById(pendingScroll);
    pendingScroll = null;
    if (el && typeof el.scrollIntoView === 'function') el.scrollIntoView();
  }

  function openChapter(n, scrollToId) {
    n = Number(n);
    pendingScroll = scrollToId || null;
    if (typeof window.showChapter !== 'function') return;
    if (needsUnlock(n) && unlocked && !loaded[n]) {
      loadChapter(n).then(function () {
        window.showChapter(n);
        scrollToPending();
      });
      window.showChapter(n); // show the placeholder at once
      return;
    }
    window.showChapter(n);
    scrollToPending();
  }

  function wrapShowChapter() {
    if (typeof window.showChapter !== 'function' || window.showChapter._lpaWrapped) return;
    var prev = window.showChapter;
    var wrapped = function (n) {
      n = Number(n);
      if (needsUnlock(n) && unlocked && !loaded[n]) {
        loadChapter(n).then(function () { prev(n); scrollToPending(); });
        prev(n); // show the placeholder (loading note) immediately
        return;
      }
      prev(n);
    };
    wrapped._lpaWrapped = true;
    window.showChapter = wrapped;
  }

  function wrapUpdate() {
    if (typeof window.update !== 'function' || window.update._lpaWrapped) return;
    var prev = window.update;
    var wrapped = function () {
      var r = prev();
      applyLockLabels();
      maybeLoadVisibleChapter();
      return r;
    };
    wrapped._lpaWrapped = true;
    window.update = wrapped;
  }

  /* ------------------------------------------------------------------ */
  /* Placeholders, auth dialog, checkout.                                */
  /* ------------------------------------------------------------------ */

  function createPlaceholders() {
    var chapter20 = document.getElementById('chapter20');
    if (!chapter20 || document.getElementById('chapter21')) return;
    for (var n = 21; n <= 40; n++) {
      var art = document.createElement('article');
      art.className = 'chapter';
      art.id = 'chapter' + n;
      art.hidden = true;
      art.innerHTML = unlocked
        ? '<div class="lpa-lock-panel"><h2>' + escapeHtml(metaFor(n).title) + '</h2><p class="lpa-lock-status">Loading chapter…</p></div>'
        : lockPanelHtml(metaFor(n), panelState());
      var prev = document.getElementById('chapter' + (n - 1));
      var parent = prev && prev.parentNode;
      if (parent && typeof parent.insertBefore === 'function') {
        parent.insertBefore(art, prev.nextSibling || null);
      } else if (document.body && typeof document.body.appendChild === 'function') {
        document.body.appendChild(art);
      }
    }
  }

  function refreshPlaceholders() {
    for (var n = 21; n <= 40; n++) {
      if (loaded[n]) continue;
      var art = document.getElementById('chapter' + n);
      if (!art) continue;
      art.innerHTML = unlocked
        ? '<div class="lpa-lock-panel"><h2>' + escapeHtml(metaFor(n).title) + '</h2><p class="lpa-lock-status">Loading chapter…</p></div>'
        : lockPanelHtml(metaFor(n), panelState());
    }
  }

  var authDialog = null;
  function showAuthDialog(mode) {
    if (!authDialog) {
      authDialog = document.createElement('dialog');
      authDialog.className = 'lpa-auth-dialog';
      authDialog.innerHTML = '<form method="dialog"><h2>Sign in to Legal Practice Academy</h2>'
        + '<p class="lpa-auth-hint">Your progress and unlock live in your account, so they follow you across devices. Phase 1 is free without signing in.</p>'
        + '<label for="lpa-auth-email">Email</label><input id="lpa-auth-email" type="email" required autocomplete="email">'
        + '<label for="lpa-auth-password">Password</label><input id="lpa-auth-password" type="password" required minlength="8" autocomplete="current-password">'
        + '<label for="lpa-auth-name" data-lpa-name-row hidden>Display name</label><input id="lpa-auth-name" data-lpa-name-row type="text" hidden autocomplete="name">'
        + '<p class="lpa-auth-error" data-lpa-auth-error hidden></p>'
        + '<div class="lpa-auth-actions"><button type="submit" class="lpa-btn-primary" data-lpa-auth-submit>Sign in</button>'
        + '<button type="button" class="lpa-btn-secondary" data-lpa-auth-mode>Need an account? Create one</button>'
        + '<button type="button" class="lpa-btn-secondary" data-lpa-auth-close>Cancel</button></div></form>';
      document.body.appendChild(authDialog);
      var form = authDialog.querySelector('form');
      form.addEventListener('submit', function (ev) {
        ev.preventDefault();
        submitAuth();
      });
      authDialog.querySelector('[data-lpa-auth-mode]').addEventListener('click', function () {
        var creating = authDialog.getAttribute('data-lpa-mode') !== 'signup';
        authDialog.setAttribute('data-lpa-mode', creating ? 'signup' : 'signin');
        authDialog.querySelector('[data-lpa-auth-submit]').textContent = creating ? 'Create account' : 'Sign in';
        authDialog.querySelector('[data-lpa-auth-mode]').textContent = creating ? 'Already have an account? Sign in' : 'Need an account? Create one';
        var rows = authDialog.querySelectorAll('[data-lpa-name-row]');
        for (var i = 0; i < rows.length; i++) rows[i].hidden = !creating;
      });
      authDialog.querySelector('[data-lpa-auth-close]').addEventListener('click', function () {
        if (typeof authDialog.close === 'function') authDialog.close();
      });
    }
    authDialog.setAttribute('data-lpa-mode', mode === 'signup' ? 'signup' : 'signin');
    var err = authDialog.querySelector('[data-lpa-auth-error]');
    if (err) { err.hidden = true; err.textContent = ''; }
    if (typeof authDialog.showModal === 'function') authDialog.showModal();
    else authDialog.setAttribute('open', '');
  }

  function authError(msg) {
    if (!authDialog) return;
    var err = authDialog.querySelector('[data-lpa-auth-error]');
    if (err) { err.hidden = false; err.textContent = msg; }
  }

  function submitAuth() {
    var email = authDialog.querySelector('#lpa-auth-email').value.trim();
    var password = authDialog.querySelector('#lpa-auth-password').value;
    var mode = authDialog.getAttribute('data-lpa-mode') === 'signup' ? 'signup' : 'signin';
    var body = { email: email, password: password };
    if (mode === 'signup') {
      body.display_name = authDialog.querySelector('#lpa-auth-name').value.trim() || email;
    }
    fetch(mode === 'signup' ? API.signup : API.signin, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(body),
      credentials: 'same-origin',
    }).then(function (res) {
      return res.json().catch(function () { return null; }).then(function (data) {
        if (!res.ok) {
          authError((data && data.error) || (res.status === 423 ? 'Too many failed sign-ins. Please wait 15 minutes and try again.' : 'Sign-in failed. Please check your email and password.'));
          return;
        }
        if (typeof authDialog.close === 'function') authDialog.close();
        else authDialog.removeAttribute('open');
        refreshAuthState().then(function () {
          // After signing in, a locked chapter on screen stays locked
          // until paid for — but the panel now offers the unlock button.
          refreshPlaceholders();
          applyLockLabels();
        });
      });
    }).catch(function () { authError('Network error. Please check your connection and try again.'); });
  }

  function refreshAuthState() {
    return Promise.all([fetchJson(API.me), fetchJson(API.entitlements)]).then(function (pair) {
      var me = pair[0];
      var ent = pair[1];
      signedIn = !!(me && me.user);
      userEmail = signedIn ? me.user.email : null;
      var list = (ent && ent.unlocked) || (me && me.entitlements) || [];
      unlocked = list.indexOf(PRODUCT_SLUG) >= 0;
      notifyAuthChange();
    });
  }

  // Phase 3 sync hook: tell assets/sync.js that the sign-in state may
  // have changed (sign-in, init, and any future sign-out path that
  // refreshes auth state). Best-effort and guarded — sync must never
  // break auth, and api.js must work with no sync script loaded.
  function notifyAuthChange() {
    try {
      if (typeof window !== 'undefined' && window.LPA_sync && typeof window.LPA_sync.onAuthChange === 'function') {
        window.LPA_sync.onAuthChange(signedIn);
      }
    } catch (e) { /* sync is best-effort */ }
  }

  var razorpayLoading = null;
  function loadRazorpayCheckout() {
    if (typeof window.Razorpay === 'function') return Promise.resolve();
    if (razorpayLoading) return razorpayLoading;
    razorpayLoading = new Promise(function (resolve, reject) {
      var s = document.createElement('script');
      s.src = 'https://checkout.razorpay.com/v1/checkout.js';
      s.onload = resolve;
      s.onerror = function () { reject(new Error('Could not load the payment form. Please check your connection.')); };
      document.head.appendChild(s);
    });
    return razorpayLoading;
  }

  function startCheckout() {
    if (!signedIn) { showAuthDialog('signin'); return; }
    if (unlocked) return;
    setLockStatus(document.querySelector('.chapter:not([hidden])'), 'Creating your order…');
    var req = buildCreateOrderRequest();
    fetch(req.url, {
      method: req.method,
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify(req.body),
      credentials: 'same-origin',
    }).then(function (res) {
      if (!res.ok) throw new Error(res.status === 409 ? 'already-unlocked' : 'order-failed');
      return res.json();
    }).then(function (order) {
      return loadRazorpayCheckout().then(function () {
        var rzp = new window.Razorpay({
          key: order.key_id,
          amount: order.amount,
          currency: order.currency || 'INR',
          name: 'Legal Practice Academy',
          description: 'Unlock all phases 2–20 (one-time payment)',
          order_id: order.order_id,
          prefill: userEmail ? { email: userEmail } : {},
          theme: { color: '#1f3864' },
          handler: function (resp) { verifyPayment(resp); },
          modal: { ondismiss: function () { /* the buyer closed the form; nothing was charged */ } },
        });
        rzp.open();
      });
    }).catch(function (err) {
      var msg = err && err.message === 'already-unlocked'
        ? 'This account already has the unlock. Signing you in again…'
        : 'Could not start the payment. Please try again.';
      var art = document.querySelector('.chapter:not([hidden])');
      if (art) setLockStatus(art, msg);
      if (err && err.message === 'already-unlocked') refreshAuthState();
    });
  }

  // The checkout form hands the browser Razorpay's response; the browser
  // forwards it and the SERVER verifies the signature. A forged response
  // fails there and unlocks nothing.
  function verifyPayment(resp) {
    fetch(API.verify, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json' },
      body: JSON.stringify({
        razorpay_order_id: resp.razorpay_order_id,
        razorpay_payment_id: resp.razorpay_payment_id,
        razorpay_signature: resp.razorpay_signature,
      }),
      credentials: 'same-origin',
    }).then(function (res) {
      return res.json().catch(function () { return null; }).then(function (data) {
        if (!res.ok) {
          var art = document.querySelector('.chapter:not([hidden])');
          if (art) setLockStatus(art, 'Payment could not be verified. If money left your account, it will be refunded automatically — please contact us with the payment id.');
          return;
        }
        return refreshAuthState().then(function () {
          clearLockLabels();
          applyLockLabels();
          refreshPlaceholders();
          // If a locked chapter is on screen, load it now.
          maybeLoadVisibleChapter();
          var cur = document.querySelector('.chapter:not([hidden])');
          if (cur) {
            var m = (cur.id || '').match(/^chapter(\d+)$/);
            if (m && needsUnlock(Number(m[1]))) openChapter(Number(m[1]));
          }
        });
      });
    }).catch(function () {
      var art = document.querySelector('.chapter:not([hidden])');
      if (art) setLockStatus(art, 'Network error while verifying the payment. Please refresh the page — if the payment went through, your unlock will be there.');
    });
  }

  /* ------------------------------------------------------------------ */
  /* Init.                                                               */
  /* ------------------------------------------------------------------ */

  function onHashChange() {
    var link = parseDeepLink(window.location.hash || '');
    if (!link) return;
    if (needsUnlock(link.chapter)) {
      openChapter(link.chapter, parseDeepLinkSection(window.location.hash));
    }
    // Free chapters are already handled by the study/wb scripts.
  }

  // Phase 3 Admin GUI: the Admin page is reachable from the site
  // navigation ONLY for signed-in admins/owners. Ordinary users never see
  // the link. This is cosmetic only — every /api/admin/* endpoint enforces
  // the role on the server, so hiding or showing the link changes nothing
  // about access.
  function addAdminNavLink() {
    if (typeof document === 'undefined') return;
    var nav = document.querySelector('nav');
    if (!nav || nav.querySelector('[data-lpa-admin-link]')) return;
    var a = document.createElement('a');
    a.href = '/admin.html';
    a.textContent = 'Admin';
    a.setAttribute('data-lpa-admin-link', 'true');
    nav.appendChild(a);
  }

  function initInner() {
    return Promise.all([
      fetchJson(API.me),
      fetchJson(API.entitlements),
      fetchJson(API.index),
    ]).then(function (results) {
      var me = results[0];
      var ent = results[1];
      var idx = results[2];
      signedIn = !!(me && me.user);
      userEmail = signedIn ? me.user.email : null;
      if (signedIn && (me.user.role === 'admin' || me.user.role === 'owner')) {
        addAdminNavLink();
      }
      var list = (ent && ent.unlocked) || (me && me.entitlements) || [];
      unlocked = list.indexOf(PRODUCT_SLUG) >= 0;
      if (idx && Array.isArray(idx.chapters)) {
        for (var i = 0; i < idx.chapters.length; i++) {
          var c = normChapterRow(idx.chapters[i]);
          if (c && c.chapter_no != null) indexByChapter[c.chapter_no] = c;
        }
      }
      createPlaceholders();
      wrapShowChapter();
      wrapUpdate();
      applyLockLabels();
      // The Phase 3 "final integrated assessment" button has an inline
      // onclick that calls showChapter(30) and scrolls to #c30-26 in one
      // breath — which throws once chapters load asynchronously. Replace
      // it with a handler that opens the chapter first, then scrolls.
      var assess = document.querySelector('button[onclick*="c30-26"]');
      if (assess) {
        assess.onclick = function (ev) {
          if (ev && typeof ev.preventDefault === 'function') ev.preventDefault();
          openChapter(30, 'c30-26');
        };
      }
      // Lock-panel buttons (sign in / unlock) are delegated: the panels
      // are re-rendered, so no per-button listeners.
      document.addEventListener('click', function (ev) {
        var t = ev.target && typeof ev.target.closest === 'function'
          ? ev.target.closest('[data-lpa-action]') : null;
        if (!t) return;
        var action = t.getAttribute('data-lpa-action');
        if (action === 'sign-in') showAuthDialog('signin');
        else if (action === 'unlock') startCheckout();
      });
      if (typeof window.addEventListener === 'function') {
        window.addEventListener('hashchange', onHashChange);
      }
      onHashChange(); // a locked-chapter deep link present at load time
      notifyAuthChange(); // Phase 3 sync: first sign-in state is known now
      initialized = true;
    });
  }

  function init() {
    if (initialized) return Promise.resolve();
    if (initPromise) return initPromise;
    initPromise = initInner().catch(function () {
      // Never break the free site: if the APIs are unreachable, the
      // placeholders still show the lock panels (signed-out state) and
      // chapters 1–20 work exactly as before.
      initialized = true;
    });
    return initPromise;
  }

  var LPA = {
    PRICE_PAISE: PRICE_PAISE,
    PRICE_TEXT: PRICE_TEXT,
    PRODUCT_SLUG: PRODUCT_SLUG,
    needsUnlock: needsUnlock,
    isNotAvailable: isNotAvailable,
    lockPanelHtml: lockPanelHtml,
    parseDeepLink: parseDeepLink,
    buildCreateOrderRequest: buildCreateOrderRequest,
    openChapter: openChapter,
    startCheckout: startCheckout,
    showAuthDialog: showAuthDialog,
    // Restored Phase 1 client functions (review §2 C-5f).
    getMe: getMe,
    getEntitlements: getEntitlements,
    getProgress: getProgress,
    putProgress: putProgress,
    getBookmarks: getBookmarks,
    getNotes: getNotes,
    // Phase 3 sync client functions.
    postBookmark: postBookmark,
    deleteBookmark: deleteBookmark,
    putNote: putNote,
    isSignedIn: isSignedIn,
    refreshAuthState: refreshAuthState,
    getChapter: getChapter,
    getContentIndex: getContentIndex,
    hasUnlock: hasUnlock,
    _init: init,
  };

  if (typeof module !== 'undefined' && module.exports) {
    module.exports = LPA;
  }
  if (typeof window !== 'undefined' && window.document) {
    window.LPA = LPA;
    if (document.readyState === 'loading') {
      document.addEventListener('DOMContentLoaded', init);
    } else {
      init();
    }
  }
})();
