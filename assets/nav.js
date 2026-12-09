/* ==========================================================================
   Legal Practice Academy — Civil Practice: Navigation system (Tranche 1)
   --------------------------------------------------------------------------
   Loaded AFTER the study script at the end of <body>, so it chains onto the
   existing wrappers instead of replacing them:
     original showChapter() -> study-script wrapper -> THIS wrapper.
   It never renames showChapter/update/resume/grade/resetQuiz, never renames
   the three localStorage keys, and never changes lesson text.

   New localStorage key (documented):
     lpa-theme = "light" | "dark" — the reader's theme choice.
   Reused existing key:
     lpa-phase1-preview-v132.last — restore last visited chapter (no new key).

   All strings that come from the page (chapter titles, section headings)
   are inserted with textContent / createElement only — nothing is injected
   with innerHTML from page data. The only innerHTML uses are fixed SVG
   icon literals written in this file.

   Bookmarks hook: the Bookmarks button dispatches a cancelable
   "lpa:open-bookmarks" event. Worker B's bookmark code should listen for
   it and call preventDefault(). Until then the button shows an honest
   "coming soon" note instead of doing nothing.
   ========================================================================== */
(function () {
  'use strict';

  /* ---------- small helpers ---------- */
  function $(s, r) { return (r || document).querySelector(s); }
  function $all(s, r) { return Array.prototype.slice.call((r || document).querySelectorAll(s)); }
  function el(tag, cls, text) {
    var n = document.createElement(tag);
    if (cls) n.className = cls;
    if (text !== undefined && text !== null) n.textContent = text;
    return n;
  }
  function svgIcon(paths, label) {
    // paths: inner SVG markup (fixed literals from this file only).
    return '<svg viewBox="0 0 24 24" fill="none" stroke="currentColor" ' +
      'stroke-width="2" stroke-linecap="round" stroke-linejoin="round" ' +
      'aria-hidden="true" focusable="false">' + paths + '</svg>';
  }
  var ICONS = {
    home: '<path d="M3 10.5 12 3l9 7.5"/><path d="M5 9.5V21h14V9.5"/><path d="M9 21v-6h6v6"/>',
    back: '<path d="M19 12H5"/><path d="m12 19-7-7 7-7"/>',
    forward: '<path d="M5 12h14"/><path d="m12 5 7 7-7 7"/>',
    prev: '<path d="m15 18-6-6 6-6"/>',
    next: '<path d="m9 18 6-6-6-6"/>',
    directory: '<path d="M4 19.5A2.5 2.5 0 0 1 6.5 17H20"/><path d="M6.5 2H20v20H6.5A2.5 2.5 0 0 1 4 19.5v-15A2.5 2.5 0 0 1 6.5 2z"/>',
    syllabus: '<path d="M8 6h13"/><path d="M8 12h13"/><path d="M8 18h13"/><path d="M3 6h.01"/><path d="M3 12h.01"/><path d="M3 18h.01"/>',
    search: '<circle cx="11" cy="11" r="8"/><path d="m21 21-4.3-4.3"/>',
    play: '<polygon points="6 3 20 12 6 21 6 3"/>',
    bookmark: '<path d="M19 21l-7-5-7 5V5a2 2 0 0 1 2-2h10a2 2 0 0 1 2 2z"/>',
    chart: '<path d="M3 3v18h18"/><path d="M7 15v3"/><path d="M12 10v8"/><path d="M17 6v12"/>',
    dashboard: '<rect x="3" y="3" width="7" height="9" rx="1"/><rect x="14" y="3" width="7" height="5" rx="1"/><rect x="14" y="12" width="7" height="9" rx="1"/><rect x="3" y="16" width="7" height="5" rx="1"/>',
    sun: '<circle cx="12" cy="12" r="4"/><path d="M12 2v2"/><path d="M12 20v2"/><path d="m4.9 4.9 1.4 1.4"/><path d="m17.7 17.7 1.4 1.4"/><path d="M2 12h2"/><path d="M20 12h2"/><path d="m6.3 17.7-1.4 1.4"/><path d="m19.1 4.9-1.4 1.4"/>',
    moon: '<path d="M21 12.8A9 9 0 1 1 11.2 3 7 7 0 0 0 21 12.8z"/>',
    sections: '<path d="M4 6h16"/><path d="M4 12h16"/><path d="M4 18h10"/>',
    top: '<path d="M12 19V5"/><path d="m5 12 7-7 7 7"/>',
    close: '<path d="M18 6 6 18"/><path d="m6 6 12 12"/>'
  };

  /* ---------- current chapter ---------- */
  function currentChapter() {
    try { return typeof current === 'number' ? current : 0; } catch (e) { return 0; }
  }
  function chapterTitle(n) {
    var sel = $('#chapterSelect');
    if (!sel || !sel.options || !sel.options[n]) return n ? 'Chapter ' + n : 'Home';
    return sel.options[n].textContent.trim();
  }
  function phaseOf(n) { return n <= 0 ? 0 : (n <= 10 ? 1 : n <= 20 ? 2 : n <= 30 ? 3 : 4); }
  function phaseRange(p) { return [(p - 1) * 10 + 1, p * 10]; }

  /* ========================================================================
     THEME (new key: lpa-theme)
     First visit: follow the phone (prefers-color-scheme). After that the
     stored choice wins. The <head> inline script already set
     data-theme before first paint; this keeps the toggle in sync.
     ======================================================================== */
  var THEME_KEY = 'lpa-theme';
  var themeBtn = null;
  function readTheme() {
    try {
      var t = localStorage.getItem(THEME_KEY);
      if (t === 'light' || t === 'dark') return t;
    } catch (e) { /* storage unavailable: fall through */ }
    try {
      if (window.matchMedia && matchMedia('(prefers-color-scheme: dark)').matches) return 'dark';
    } catch (e) { /* ignore */ }
    return 'light';
  }
  function applyTheme(t) {
    document.documentElement.setAttribute('data-theme', t);
    try { localStorage.setItem(THEME_KEY, t); } catch (e) { /* ignore */ }
    var meta = document.querySelector('meta[name="theme-color"]');
    if (meta) meta.setAttribute('content', t === 'dark' ? '#1e2833' : '#0f3d4d');
    var dark = t === 'dark';
    if (themeBtn) {
      themeBtn.setAttribute('aria-pressed', String(dark));
      var label = themeBtn.querySelector('.lpa-btn-label');
      if (label) label.textContent = dark ? 'Dark' : 'Light';
      var icon = themeBtn.querySelector('.lpa-theme-icon');
      if (icon) icon.innerHTML = svgIcon(dark ? ICONS.sun : ICONS.moon);
      themeBtn.setAttribute('aria-label', dark ? 'Switch to light theme' : 'Switch to dark theme');
    }
    var wbBtn = document.getElementById('wb-theme');
    if (wbBtn) {
      wbBtn.textContent = dark ? 'Light mode' : 'Dark mode';
      wbBtn.setAttribute('aria-pressed', String(dark));
    }
  }
  window.LPA_applyTheme = applyTheme;
  function toggleTheme() { applyTheme(readTheme() === 'dark' ? 'light' : 'dark'); }

  window.addEventListener('storage', function (e) {
    if (e.key === THEME_KEY) applyTheme(readTheme());
  });

  /* ========================================================================
     HISTORY (Back / Forward with scroll restore)
     - pushState on showChapter (user navigation only — NOT for calls that
       come from the existing hash router, detected by the target's own hash
       being in location.hash at call time).
     - Scroll is saved into the entry being left ONLY in the push path of
       showChapterWrapped (replaceState before pushState), so Back restores
       it. popstate NEVER writes to history: at popstate time the browser
       has already moved to the new entry, so writing would corrupt the
       entry just entered. The study wrapper no longer strips the hash
       (it used to rewrite the destination entry's URL to '/' mid-popstate).
     - history.scrollRestoration is 'manual': with the default ('auto')
       the browser restores, AFTER the popstate handler runs, the scroll
       position it recorded when the entry was left — the position from
       before showChapter scrolled to the top — overwriting the handler's
       scrollTo. 'manual' makes the handler authoritative.
     - A hash navigation (section link, syllabus button, study-home link)
       creates an entry whose state is a stale clone of the entry left
       behind, or no state at all. The hashchange listener below stamps
       such an entry with the chapter actually displayed and the scroll
       position route() just set — but never re-stamps an entry whose
       state already agrees with what is displayed, because that is a
       real Back/Forward traversal and re-sequencing it would corrupt
       the Forward count.
     - popstate fires BEFORE hashchange, so a hash navigation's popstate
       reaches this handler first, with no (or stale) state. The fallback
       below therefore derives the chapter from the URL ('#chapterN' or
       a section '#cN-...') and leaves the scroll to route().
     - A sequence number in each entry tells Back from Forward, so the
       Forward button can be enabled/disabled honestly.
     ======================================================================== */
  var prevShow = window.showChapter;
  var seq = 0;              // sequence of the current history entry
  var forwardCount = 0;     // how many entries lie ahead (for the Forward button)
  var suppressPush = false; // true while handling popstate
  var navDepth = 0;         // pushState navigations this session (Back fallback)
  var lastSeq = 0;

  function urlFor(n) {
    if (!n) return location.pathname + location.search;
    return '#chapter' + n;
  }
  function isHashDriven(n) {
    var h = location.hash || '';
    return h === '#chapter' + n || h.indexOf('#c' + n + '-') === 0;
  }

  function showChapterWrapped(n, opts) {
    n = Number(n);
    if (!Number.isInteger(n) || n < 0 || n > 40) return;
    opts = opts || {};
    var from = currentChapter();
    var push = opts.push !== false && !suppressPush && !isHashDriven(n);
    if (n === from) { updateNavUI(); return; } // already there: no-op, no duplicate entry
    var fromY = window.scrollY || 0;
    prevShow(n); // study wrapper -> original (scrolls to top, saves last chapter)
    if (push) {
      // Re-stamp the entry being left with the scroll position we left
      // at. Keep its URL exactly as it is (a section hash such as
      // '#c5-3' stays, so Back returns to that section; a plain chapter
      // hash already equals urlFor(from); Home has no hash, so urlFor
      // supplies the bare path). Never clear the hash here: the entry's
      // URL is part of what Back restores.
      // Home is the exception: the bare Home entry always restores to
      // the top (the live check flags Home returning mid-page, at the
      // directory where the clicked card sits, as a defect — Home is a
      // landing page, not a reading position). A Home entry reached via
      // a home-section hash ('#study-phase-1', …) keeps its scroll, so
      // Back returns to that section.
      var leaveY = (from === 0 && !location.hash) ? 0 : fromY;
      try {
        history.replaceState({ chapter: from, scrollY: leaveY, seq: lastSeq }, '', location.hash || urlFor(from));
      } catch (e) { /* ignore */ }
      seq += 1; lastSeq = seq;
      try { history.pushState({ chapter: n, scrollY: 0, seq: seq }, '', urlFor(n)); } catch (e) { /* ignore */ }
      forwardCount = 0;
      navDepth += 1;
    }
    updateNavUI();
  }
  window.showChapter = showChapterWrapped;

  window.addEventListener('popstate', function (e) {
    var st = (e && e.state) || null;
    var target = 0, y = 0, hasY = true;
    if (st && Number.isInteger(st.chapter)) {
      target = st.chapter; y = st.scrollY || 0;
      if (typeof st.seq === 'number') {
        if (st.seq < lastSeq) forwardCount += 1;       // user went back
        else if (st.seq > lastSeq) forwardCount = Math.max(0, forwardCount - 1); // went forward
        lastSeq = st.seq; seq = st.seq;
      }
    } else {
      // Unstamped entry. A hash navigation's popstate fires BEFORE its
      // hashchange, so the new entry may carry no state yet (or, where
      // the browser clones state, the stale state of the entry left
      // behind). Derive the chapter from the URL: '#chapterN', or a
      // section hash '#cN-...' inside chapter N. A bare URL is Home,
      // as before. Any other hash: leave the display alone — route()
      // (hashchange, next) owns it. There is no saved scroll here, so
      // do not scrollTo: route() positions the scroll right after.
      var m = /^#(?:chapter(\d+)|c(\d+)-)/.exec(location.hash || '');
      if (!m) {
        if (location.hash) return;
        target = 0;
      } else {
        target = Number(m[1] || m[2]);
        hasY = false;
      }
    }
    suppressPush = true;
    try { showChapterWrapped(target, { push: false }); }
    finally { suppressPush = false; }
    if (hasY) window.scrollTo(0, y); // restore the saved position (showChapter scrolled to top)
    updateNavUI();
  });

  // Stamp entries created by hash navigations (section links, syllabus
  // buttons, study-home links, deep-link hash changes). Such an entry
  // starts life with no state, or with a stale clone of the entry left
  // behind, so Back/Forward from it would restore the wrong chapter or
  // scroll, and the Forward button would miscount (the clone reuses the
  // previous entry's seq). This listener runs after the study wrapper's
  // route() (registered first), so the chapter is already the one
  // displayed. Never re-stamp an entry whose state already agrees with
  // what is displayed: that is a real Back/Forward traversal, and giving
  // it a fresh seq would corrupt the Forward count.
  // The stamped scroll is the INTENDED destination, not the live
  // window.scrollY: scrolls here are smooth (html { scroll-behavior:
  // smooth } unless reduced motion), so at hashchange time the scroll is
  // still mid-flight from the departure point. The destination is the
  // hash target's document position, less its scroll-margin-top — the
  // position route()'s scrollIntoView lands on. A restoring scrollTo to
  // that value agrees with route(), which re-scrolls to the same target
  // on the way back anyway.
  window.addEventListener('hashchange', function () {
    var st = null;
    try { st = history.state; } catch (e) { /* ignore */ }
    var n = currentChapter();
    if (st && Number.isInteger(st.chapter) && st.chapter === n && st.seq === lastSeq) return;
    var y = window.scrollY || 0;
    try {
      var t = location.hash ? document.getElementById(location.hash.slice(1)) : null;
      if (t) {
        var mg = 0;
        try { mg = parseFloat(window.getComputedStyle(t).scrollMarginTop) || 0; } catch (e2) { /* ignore */ }
        y = Math.max(0, Math.round(t.getBoundingClientRect().top + (window.scrollY || 0) - mg));
      }
    } catch (e) { /* ignore */ }
    seq += 1; lastSeq = seq;
    try { history.replaceState({ chapter: n, scrollY: y, seq: seq }, '', location.href); } catch (e) { /* ignore */ }
    forwardCount = 0; // a new entry truncates anything ahead of it
    navDepth += 1;
    updateNavUI();
  });

  /* Scroll restoration is ours, not the browser's: with the default
     ('auto') the browser restores, AFTER the popstate handler runs, the
     scroll position it recorded when the entry was left — the position
     from before showChapter scrolled to the top — overwriting the
     handler's scrollTo. 'manual' makes the handler authoritative. */
  try { if ('scrollRestoration' in history) history.scrollRestoration = 'manual'; } catch (e) { /* ignore */ }

  /* Initial entry: tag it so Back/Forward can tell entries apart. */
  try {
    history.replaceState({ chapter: currentChapter(), scrollY: window.scrollY || 0, seq: 0 }, '', location.href);
  } catch (e) { /* ignore */ }

  function goBack() {
    // Only go back inside this site: if there is no previous internal
    // screen (fresh load / deep link), fall back to the parent (home).
    if (navDepth > 0) {
      history.back();
      return;
    }
    if (currentChapter() !== 0) showChapterWrapped(0);
    else window.scrollTo(0, 0);
  }
  function goForward() { try { history.forward(); } catch (e) { /* ignore */ } }

  // Reading-toolbar contract (wb-script): the chapter toolbars call
  // wbNavBack/wbNavPrev/wbNavNext, which delegate here when present.
  // back uses goBack() so a deep link falls back to Home instead of
  // leaving the site; prev/next route through showChapterWrapped so
  // history entries are pushed/stamped exactly like nav.js navigation.
  window.LPA_nav = {
    back: goBack,
    prev: n => showChapterWrapped(n <= 1 ? 0 : n - 1),
    next: n => showChapterWrapped(Math.min(40, n + 1))
  };

  /* ========================================================================
     NAV UI — breadcrumbs, prev/next, buttons
     ======================================================================== */
  var crumbs = $('#lpa-crumbs');
  function updateNavUI() {
    var n = currentChapter();
    // Breadcrumbs: only inside chapters.
    if (crumbs) {
      var show = n !== 0;
      crumbs.hidden = !show;
      if (show) {
        var ol = crumbs.querySelector('ol');
        while (ol.firstChild) ol.removeChild(ol.firstChild);
        var liHome = el('li');
        var aHome = el('a', null, 'Home');
        aHome.href = '#';
        aHome.addEventListener('click', function (ev) { ev.preventDefault(); showChapterWrapped(0); });
        liHome.appendChild(aHome); ol.appendChild(liHome);
        var p = phaseOf(n);
        var liPhase = el('li');
        var aPhase = el('a', null, 'Phase ' + p);
        aPhase.href = '#study-phase-' + p;
        aPhase.addEventListener('click', function (ev) {
          ev.preventDefault(); goToHomeSection('study-phase-' + p);
        });
        liPhase.appendChild(aPhase); ol.appendChild(liPhase);
        var liCh = el('li');
        var cur = el('span', null, chapterTitle(n));
        cur.setAttribute('aria-current', 'page');
        liCh.appendChild(cur); ol.appendChild(liCh);
      }
    }
    // Previous / Next chapter buttons.
    $all('[data-lpa-action="prev"]').forEach(function (b) {
      var t = n <= 1 ? 0 : n - 1;
      b.disabled = n <= 1;
      if (n <= 1) b.setAttribute('aria-label', 'Previous chapter (none — this is the first chapter)');
      else b.setAttribute('aria-label', 'Previous chapter: ' + chapterTitle(t));
      b.dataset.target = String(t);
    });
    $all('[data-lpa-action="next"]').forEach(function (b) {
      var t = n === 0 ? 1 : n + 1;
      b.disabled = n >= 40;
      if (n >= 40) b.setAttribute('aria-label', 'Next chapter (none — this is the last chapter)');
      else b.setAttribute('aria-label', 'Next chapter: ' + chapterTitle(t));
      b.dataset.target = String(t);
    });
    // Forward button: enabled only when entries lie ahead.
    $all('[data-lpa-action="forward"]').forEach(function (b) { b.disabled = forwardCount <= 0; });
    // Sidebar toggle label follows state.
    $all('[data-lpa-action="sidebar"]').forEach(function (b) {
      var hidden = document.body.classList.contains('lpa-sidebar-hidden');
      b.setAttribute('aria-pressed', String(hidden));
      b.setAttribute('aria-label', hidden ? 'Show section list' : 'Hide section list');
    });
  }

  function goToHomeSection(id) {
    if (currentChapter() !== 0) showChapterWrapped(0);
    var t = document.getElementById(id);
    if (t) t.scrollIntoView();
  }

  /* ========================================================================
     TOAST (status messages)
     ======================================================================== */
  var toastTimer = null;
  function toast(msg) {
    var t = $('#lpa-toast');
    if (!t) return;
    t.textContent = msg;
    t.hidden = false;
    if (toastTimer) clearTimeout(toastTimer);
    toastTimer = setTimeout(function () { t.hidden = true; }, 4000);
  }

  /* ========================================================================
     ACTIONS (one delegated handler for the top row + bottom bar)
     ======================================================================== */
  function doAction(action, btn) {
    switch (action) {
      case 'back': goBack(); break;
      case 'forward': goForward(); break;
      case 'prev': {
        var t = parseInt(btn.dataset.target || '0', 10);
        if (t > 0) showChapterWrapped(t);
        break;
      }
      case 'next': {
        var t2 = parseInt(btn.dataset.target || '1', 10);
        if (t2 >= 1 && t2 <= 40) showChapterWrapped(t2);
        break;
      }
      case 'home': showChapterWrapped(0); break;
      case 'directory': goToHomeSection('study-directories'); break;
      case 'syllabus': openSyllabus(); break;
      case 'search': {
        goToHomeSection('study-directories');
        var input = $('#study-phase-1 input[type="search"]') ||
          document.querySelector('#index input[type="search"]');
        if (input) input.focus({ preventScroll: true });
        break;
      }
      case 'continue':
        try { if (typeof resume === 'function') resume(); } catch (e) { showChapterWrapped(1); }
        break;
      case 'bookmarks': {
        var ev = null;
        try { ev = new CustomEvent('lpa:open-bookmarks', { cancelable: true }); } catch (e) { /* old browser */ }
        var handled = false;
        if (ev) handled = !document.dispatchEvent(ev);
        if (!handled) toast('Bookmarks arrive with the next update — Continue Learning keeps your place for now.');
        break;
      }
      case 'progress': goToHomeSection('study-directories'); break;
      case 'dashboard': goToHomeSection('study-home'); break;
      case 'sidebar':
        document.body.classList.toggle('lpa-sidebar-hidden');
        updateNavUI();
        break;
      case 'skip': {
        var art = document.querySelector('article.chapter:not([hidden])') ||
          document.querySelector('article#index:not([hidden])');
        if (art) {
          var h = art.querySelector('h1');
          if (h) {
            h.setAttribute('tabindex', '-1');
            h.focus({ preventScroll: true });
            h.scrollIntoView();
          }
        }
        break;
      }
      case 'theme': toggleTheme(); break;
      case 'top': window.scrollTo(0, 0); break;
      default: break;
    }
  }
  document.addEventListener('click', function (e) {
    var btn = e.target && e.target.closest ? e.target.closest('[data-lpa-action]') : null;
    if (!btn || btn.disabled) return;
    if (btn.getAttribute('data-lpa-action') === 'skip') e.preventDefault();
    doAction(btn.getAttribute('data-lpa-action'), btn);
  });

  /* ---------- theme button ---------- */
  themeBtn = $('#lpa-theme-btn');
  applyTheme(readTheme());

  /* ---------- Back-to-Top visibility ---------- */
  var topFab = $('#lpa-top-fab');
  function onScroll() {
    if (topFab) topFab.classList.toggle('lpa-visible', (window.scrollY || 0) > 600);
  }
  window.addEventListener('scroll', onScroll, { passive: true });
  onScroll();

  /* ========================================================================
     SUBJECT DIRECTORIES — expandable phase groups + real progress
     The four phase sections (#study-phase-1..4) already exist on the page
     (two in index.html, two injected by the phase scripts). Each chapter
     grid is wrapped in a <details> group with:
       - the phase's own illustration (assets/worker-a-phaseN.svg)
       - the chapter range, from the cards themselves
       - a progress bar from the REAL saved data (saved.done)
     No card text is changed; cards are only moved inside the <details>.
     ======================================================================== */
  var PHASE_ART = {
    1: { src: 'assets/worker-a-phase1.svg', alt: 'Illustration: the scales of justice above an open book (Phase 1, Foundations)' },
    2: { src: 'assets/worker-a-phase2.svg', alt: 'Illustration: a client file folder with papers and a magnifying glass (Phase 2, Client intake and investigation)' },
    3: { src: 'assets/worker-a-phase3.svg', alt: 'Illustration: a house and a field with a contract scroll (Phase 3, Substantive legal rights)' },
    4: { src: 'assets/worker-a-phase4.svg', alt: 'Illustration: courthouse columns, a decree document and coins (Phase 4, Remedies)' }
  };
  function doneChapters() {
    try {
      if (typeof saved !== 'undefined' && saved && Array.isArray(saved.done)) return saved.done;
    } catch (e) { /* ignore */ }
    try {
      var raw = localStorage.getItem('lpa-phase1-preview-v132');
      var parsed = raw ? JSON.parse(raw) : null;
      if (parsed && Array.isArray(parsed.done)) return parsed.done;
    } catch (e) { /* ignore */ }
    return [];
  }
  function renderPhaseProgress() {
    var done = doneChapters();
    $all('.lpa-phase-dir').forEach(function (d) {
      var p = parseInt(d.dataset.phase || '0', 10);
      if (!p) return;
      var range = phaseRange(p);
      var total = 0, finished = 0;
      $all('.chap-card', d).forEach(function (card) {
        var n = parseInt(card.dataset.chapter || card.querySelector('.num').textContent || '0', 10);
        if (n >= range[0] && n <= range[1]) { total += 1; if (done.indexOf(n) !== -1) finished += 1; }
      });
      var label = d.querySelector('.lpa-phase-progress-text');
      var bar = d.querySelector('.lpa-phase-bar > span');
      if (label) label.textContent = finished + ' / ' + (total || 10) + ' chapters complete';
      if (bar) bar.style.width = (total ? Math.round(finished * 100 / total) : 0) + '%';
    });
    $all('.lpa-syllabus-phase').forEach(function (d) {
      var p = parseInt(d.dataset.phase || '0', 10);
      if (!p) return;
      var range = phaseRange(p);
      var finished = done.filter(function (n) { return n >= range[0] && n <= range[1]; }).length;
      var label = d.querySelector('.lpa-phase-progress');
      if (label) label.textContent = finished + ' / 10 chapters complete';
    });
  }
  function buildDirectories() {
    for (var p = 1; p <= 4; p++) {
      var section = document.getElementById('study-phase-' + p);
      if (!section) continue;
      var grid = section.querySelector('.chap-grid');
      if (!grid || grid.closest('.lpa-phase-dir')) continue;
      var cards = $all('.chap-card', grid);
      if (!cards.length) continue;
      // Phase marker on each card (coloured edge; CSS only, no text change).
      cards.forEach(function (card) { card.classList.add('lpa-phase-' + p); });
      var nums = cards.map(function (c) {
        return parseInt(c.dataset.chapter || '0', 10);
      }).filter(function (n) { return n > 0; });
      var lo = Math.min.apply(null, nums), hi = Math.max.apply(null, nums);
      var details = el('details', 'lpa-phase-dir');
      details.dataset.phase = String(p);
      details.open = true;
      var summary = el('summary');
      var art = PHASE_ART[p];
      var img = el('img', 'lpa-phase-art');
      img.src = art.src; img.alt = art.alt; img.loading = 'lazy'; img.decoding = 'async';
      summary.appendChild(img);
      var head = section.querySelector('h2');
      summary.appendChild(el('span', null, (head ? head.textContent.trim() : 'Phase ' + p) +
        ' · Chapters ' + lo + '–' + hi));
      var prog = el('span', 'lpa-phase-progress');
      prog.appendChild(el('span', 'lpa-phase-progress-text', '0 / 10 chapters complete'));
      var bar = el('span', 'lpa-phase-bar');
      bar.appendChild(el('span'));
      prog.appendChild(bar);
      summary.appendChild(prog);
      details.appendChild(summary);
      grid.parentNode.insertBefore(details, grid);
      details.appendChild(grid);
    }
    renderPhaseProgress();
  }
  buildDirectories();

  // Keep the progress bars honest when a chapter is marked complete:
  // chain onto update() (the study script already wrapped it once).
  if (typeof window.update === 'function') {
    var prevUpdate = window.update;
    window.update = function () { prevUpdate(); renderPhaseProgress(); };
  }

  /* ========================================================================
     SYLLABUS — dialog built from the site's own data at open time
     Chapters from #chapterSelect, sections from each chapter article's own
     headings, counts counted live from the DOM. Nothing invented.
     The learning-path diagram is drawn from the four phase names + ranges.
     ======================================================================== */
  var syllabusBuilt = false;
  var lastFocus = null;
  // Looked up fresh on every open/close (not captured at init), so the
  // dialog still works even if this script ever runs before the markup.
  function getBackdrop() { return document.getElementById('lpa-syllabus-backdrop'); }
  function getSyllabusBody() { return document.getElementById('lpa-syllabus-body'); }

  function countSections(n) {
    var art = document.getElementById('chapter' + n);
    return art ? art.querySelectorAll('.section').length : 0;
  }
  function buildPathMap() {
    var NS = 'http://www.w3.org/2000/svg';
    var svg = document.createElementNS(NS, 'svg');
    svg.setAttribute('viewBox', '0 0 800 150');
    svg.setAttribute('class', 'lpa-pathmap');
    svg.setAttribute('role', 'img');
    var title = document.createElementNS(NS, 'title');
    title.textContent = 'Learning path: Phase 1 Foundations, then Phase 2 Client intake, then Phase 3 Substantive rights, then Phase 4 Remedies';
    svg.appendChild(title);
    function text(x, y, str, attrs) {
      var t = document.createElementNS(NS, 'text');
      t.setAttribute('x', x); t.setAttribute('y', y);
      t.textContent = str;
      for (var k in attrs) t.setAttribute(k, attrs[k]);
      svg.appendChild(t);
      return t;
    }
    function rect(x, y, w, h, fill, stroke) {
      var r = document.createElementNS(NS, 'rect');
      r.setAttribute('x', x); r.setAttribute('y', y);
      r.setAttribute('width', w); r.setAttribute('height', h);
      r.setAttribute('rx', 10); r.setAttribute('fill', fill);
      r.setAttribute('stroke', stroke); r.setAttribute('stroke-width', '2');
      svg.appendChild(r);
      return r;
    }
    var fills = ['#dbeafe', '#dcfce7', '#ffedd5', '#fee2e2'];
    var strokes = ['#142740', '#0f766e', '#b69a59', '#7b2d26'];
    var labels = ['Phase 1', 'Phase 2', 'Phase 3', 'Phase 4'];
    var subs = ['Foundations', 'Client intake', 'Substantive rights', 'Remedies'];
    for (var i = 0; i < 4; i++) {
      var x = 10 + i * 200;
      rect(x, 30, 180, 84, fills[i], strokes[i]);
      text(x + 90, 62, labels[i], { 'text-anchor': 'middle', 'font-weight': '700', 'font-size': '17', fill: '#17233a' });
      text(x + 90, 86, subs[i], { 'text-anchor': 'middle', 'font-size': '14', fill: '#475569' });
      text(x + 90, 106, 'Chapters ' + (i * 10 + 1) + '–' + (i * 10 + 10), { 'text-anchor': 'middle', 'font-size': '13', fill: '#475569' });
      if (i < 3) {
        var arrow = document.createElementNS(NS, 'path');
        arrow.setAttribute('d', 'M' + (x + 184) + ' 72 h12 m-6 -6 l6 6 -6 6');
        arrow.setAttribute('stroke', '#b69a59'); arrow.setAttribute('stroke-width', '3');
        arrow.setAttribute('fill', 'none'); arrow.setAttribute('stroke-linecap', 'round');
        svg.appendChild(arrow);
      }
    }
    text(400, 140, 'Start at Chapter 1 and work through in order — each phase builds on the last.',
      { 'text-anchor': 'middle', 'font-size': '13', fill: '#475569' });
    return svg;
  }

  function buildSyllabus() {
    var syllabusBody = getSyllabusBody();
    if (syllabusBuilt || !syllabusBody) return;
    syllabusBuilt = true;
    while (syllabusBody.firstChild) syllabusBody.removeChild(syllabusBody.firstChild);
    syllabusBody.appendChild(buildPathMap());
    var totalSections = 0, totalMCQs = 0;
    $all('article.chapter').forEach(function (a) { totalSections += a.querySelectorAll('.section').length; });
    totalMCQs = document.querySelectorAll('fieldset[data-answer]').length;
    var note = el('p', 'lpa-syllabus-note',
      '40 chapters · ' + totalSections + ' numbered sections · ' + totalMCQs +
      ' quiz questions with answers counted on this page. Counts are measured from the page itself.');
    syllabusBody.appendChild(note);
    for (var p = 1; p <= 4; p++) {
      var section = document.getElementById('study-phase-' + p);
      var head = section ? section.querySelector('h2') : null;
      var details = el('details', 'lpa-syllabus-phase');
      details.dataset.phase = String(p);
      if (p === 1) details.open = true;
      var summary = el('summary');
      summary.appendChild(el('span', null, head ? head.textContent.trim() : 'Phase ' + p));
      summary.appendChild(el('span', 'lpa-phase-progress', '0 / 10 chapters complete'));
      details.appendChild(summary);
      var range = phaseRange(p);
      for (var n = range[0]; n <= range[1]; n++) {
        var ch = el('details', 'lpa-syllabus-chapter');
        ch.dataset.chapter = String(n);
        var chSummary = el('summary');
        chSummary.appendChild(el('span', null, chapterTitle(n) + ' · ' + countSections(n) + ' sections'));
        ch.appendChild(chSummary);
        ch.addEventListener('toggle', function () {
          if (!this.open || this.dataset.built) return;
          this.dataset.built = '1';
          var num = parseInt(this.dataset.chapter, 10);
          var art = document.getElementById('chapter' + num);
          var ul = el('ul');
          if (art) {
            $all('.section h2', art).forEach(function (h) {
              var li = el('li');
              var b = el('button', null, h.textContent.trim());
              var sec = h.closest('.section');
              var secId = sec ? sec.id : '';
              b.addEventListener('click', function () {
                closeSyllabus();
                showChapterWrapped(num);
                if (secId) {
                  setTimeout(function () { location.hash = secId; }, 0);
                }
              });
              li.appendChild(b);
              ul.appendChild(li);
            });
          }
          this.appendChild(ul);
        });
        details.appendChild(ch);
      }
      syllabusBody.appendChild(details);
    }
    renderPhaseProgress();
  }

  function openSyllabus() {
    var backdrop = getBackdrop();
    if (!backdrop) return;
    buildSyllabus();
    lastFocus = document.activeElement;
    backdrop.hidden = false;
    var close = $('#lpa-syllabus-close');
    if (close) close.focus();
    document.body.style.overflow = 'hidden';
  }
  function closeSyllabus() {
    var backdrop = getBackdrop();
    if (!backdrop) return;
    backdrop.hidden = true;
    document.body.style.overflow = '';
    if (lastFocus && lastFocus.focus) lastFocus.focus();
  }
  var syllabusBackdrop = getBackdrop();
  if (syllabusBackdrop) {
    syllabusBackdrop.addEventListener('click', function (e) { if (e.target === syllabusBackdrop) closeSyllabus(); });
    var closeBtn = $('#lpa-syllabus-close');
    if (closeBtn) closeBtn.addEventListener('click', closeSyllabus);
  }
  document.addEventListener('keydown', function (e) {
    var backdrop = getBackdrop();
    if (e.key === 'Escape' && backdrop && !backdrop.hidden) closeSyllabus();
  });

  /* ---------- first paint of nav state ---------- */
  updateNavUI();
})();
