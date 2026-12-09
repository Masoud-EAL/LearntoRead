/* path.js: My path, a guided route through the games.

   A learner who cannot read the menu cannot choose what to do next, so the
   path chooses for them: one unit at a time, each made of a short Learn step,
   one or two games to practise, and a Check. The Check decides whether the
   unit is done. The level check can set where the path starts.

   Everything is kept on this phone (no login). Three keys:
     wl_path        the learner's progress, in localStorage
     wl_path_step   the step the learner has just opened, in sessionStorage,
                    so the game knows its result belongs to the path
     wl_path_last   a finished game's result, written by game.html and read
                    here the next time a path page loads
     wl_path_place  what a level check showed, written by game.html when the
                    learner taps "Start my path"

   Used by path.html (the path itself), index.html (the Start here / Continue
   card) and the learning pages (the "My path" chip that leads back). */
(function () {
  var KEY = 'wl_path', STEP_KEY = 'wl_path_step', LAST_KEY = 'wl_path_last', PLACE_KEY = 'wl_path_place';
  var PASS = 0.8;                 // a Check passes at 8 out of 10
  var DAY = 864e5;
  var REVIEW_DAYS = { done: 7, strong: 21 };

  /* The units, in order. Start small: letters and sounds only.
     A step's `game` is the game.html type it opens, so a result coming back
     can be matched to it. `types` are the level check question types that
     show the same skill, for placement. */
  var UNITS = [
    { id: 'names', icon: '🔤', title: 'Letter names',
      can: 'You know the names of the letters.',
      types: ['letter'],
      steps: [
        { id: 'learn', kind: 'learn', icon: '👂', label: 'Hear the letter names', href: 'index.html?section=alphabet' },
        { id: 'play', kind: 'play', icon: '🎮', label: 'Letter names game', href: 'letter-names.html?q=8', game: 'letter' }
      ],
      check: { href: 'letter-names.html?q=10', game: 'letter' } },
    { id: 'case', icon: '🔠', title: 'Big and small letters',
      can: 'You know big and small letters.',
      types: ['casematch'],
      steps: [
        { id: 'learn', kind: 'learn', icon: '✏️', label: 'Trace the letters', href: 'trace-letters.html' },
        { id: 'play', kind: 'play', icon: '🎮', label: 'Big and small letters game', href: 'big-and-small-letters.html?q=8', game: 'casematch' }
      ],
      check: { href: 'big-and-small-letters.html?q=10', game: 'casematch' } },
    { id: 'sounds', icon: '🔊', title: 'Letter sounds',
      can: 'You know the sounds the letters make.',
      types: ['wp1:gap'],
      steps: [
        { id: 'learn', kind: 'learn', icon: '👂', label: 'Hear the letter sounds', href: 'index.html?section=sounds' },
        { id: 'play', kind: 'play', icon: '🎮', label: 'Missing sound game', href: 'beginner-sound-gap.html?q=8', game: 'wp1:gap' }
      ],
      check: { href: 'beginner-sound-gap.html?q=10', game: 'wp1:gap' } },
    { id: 'words', icon: '📖', title: 'Read short words',
      can: 'You can read short words like cat, sun and ship.',
      types: ['wp1:word'],
      steps: [
        { id: 'learn', kind: 'learn', icon: '👂', label: 'Hear short words', href: 'index.html?section=wp1' },
        { id: 'play', kind: 'play', icon: '🎮', label: 'Tap the word game', href: 'beginner-tap-word.html?q=8', game: 'wp1:word' }
      ],
      check: { href: 'beginner-tap-word.html?q=10', game: 'wp1:word' } },
    { id: 'build', icon: '🧱', title: 'Build short words',
      can: 'You can build short words from their sounds.',
      types: ['wp1:build'],
      steps: [
        { id: 'play', kind: 'play', icon: '🎮', label: 'Build the word game', href: 'beginner-build-word.html?q=6', game: 'wp1:build' }
      ],
      check: { href: 'beginner-build-word.html?q=8', game: 'wp1:build' } }
  ];
  var STRAND = 'Letters and sounds';

  /* ── Storage ── */
  function readJSON(store, k) {
    try { return JSON.parse(store.getItem(k) || 'null'); } catch (e) { return null; }
  }
  function writeJSON(store, k, v) {
    try { store.setItem(k, JSON.stringify(v)); return true; } catch (e) { return false; }
  }
  function ls() { try { return window.localStorage; } catch (e) { return null; } }
  function ss() { try { return window.sessionStorage; } catch (e) { return null; } }

  function load() {
    var d = ls() && readJSON(ls(), KEY);
    if (!d || d.v !== 1) d = null;
    return d;
  }
  function save(d) { if (ls()) writeJSON(ls(), KEY, d); }
  function fresh() { return { v: 1, started: Date.now(), units: {} }; }
  function unitData(d, id) {
    if (!d.units[id]) d.units[id] = { steps: {}, check: { passes: 0, best: 0, at: 0 } };
    return d.units[id];
  }
  function unitById(id) {
    for (var i = 0; i < UNITS.length; i++) if (UNITS[i].id === id) return UNITS[i];
    return null;
  }

  /* ── What a unit's state is ──
     Not yet: nothing tried.  Learning: something tried.
     Done: the Check passed.  Strong: the Check passed twice (once more on review). */
  function stateOf(d, u) {
    var ud = d && d.units[u.id];
    if (!ud) return 'notyet';
    if (ud.check.passes >= 2) return 'strong';
    if (ud.check.passes >= 1) return 'done';
    for (var k in ud.steps) if (ud.steps[k] && ud.steps[k].done) return 'learning';
    if (ud.check.at) return 'learning';
    return 'notyet';
  }
  var STATE_LABEL = { notyet: 'Not yet', learning: 'Learning', done: 'Done', strong: 'Strong' };

  function reviewDue(d, u) {
    var st = stateOf(d, u), ud = d && d.units[u.id];
    if ((st !== 'done' && st !== 'strong') || !ud.check.at) return false;
    return Date.now() - ud.check.at >= REVIEW_DAYS[st] * DAY;
  }

  /* The one next thing to do. Returns {unit, step} where step is a step
     object or the string 'check'; review is true for "Practise again". */
  function nextStep(d) {
    d = d || fresh();
    for (var i = 0; i < UNITS.length; i++) {
      var u = UNITS[i], st = stateOf(d, u);
      if (st === 'done' || st === 'strong') continue;
      var ud = d.units[u.id];
      for (var j = 0; j < u.steps.length; j++) {
        var s = u.steps[j];
        if (!(ud && ud.steps[s.id] && ud.steps[s.id].done)) return { unit: u, step: s };
      }
      return { unit: u, step: 'check' };
    }
    // Everything is done: the unit waiting longest for review, if any.
    var due = null;
    UNITS.forEach(function (u) {
      if (reviewDue(d, u) && (!due || d.units[u.id].check.at < d.units[due.id].check.at)) due = u;
    });
    return due ? { unit: due, step: 'check', review: true } : null;
  }

  /* ── Opening a step ──
     The step is remembered for this tab, so a game finished in it can be
     credited to the path. A Learn step has nothing to score, so it counts as
     done when it is opened. */
  function open(unitId, stepId) {
    var u = unitById(unitId);
    if (!u) return;
    var d = load() || fresh();
    var href, game = null;
    if (stepId === 'check') { href = u.check.href; game = u.check.game; }
    else {
      var s = null;
      u.steps.forEach(function (x) { if (x.id === stepId) s = x; });
      if (!s) return;
      href = s.href; game = s.game || null;
      if (s.kind === 'learn') {
        unitData(d, u.id).steps[s.id] = { done: true, at: Date.now() };
      }
    }
    save(d);
    if (ss()) writeJSON(ss(), STEP_KEY, { unit: u.id, step: stepId, game: game, at: Date.now() });
    location.href = href;
  }

  /* ── Results coming back ──
     game.html writes wl_path_last when a path game ends. It is applied here,
     once, the next time any page with this script loads. Returns what
     happened, for the message on the path page. */
  function applyLast() {
    var r = ls() && readJSON(ls(), LAST_KEY);
    if (!r) return null;
    try { ls().removeItem(LAST_KEY); } catch (e) {}
    var u = unitById(r.unit);
    if (!u || !(r.total > 0)) return null;
    var d = load() || fresh();
    var ud = unitData(d, u.id);
    var out = { unit: u, step: r.step, right: r.right, total: r.total };
    if (r.step === 'check') {
      var before = stateOf(d, u);
      var score = r.right / r.total;
      ud.check.at = Date.now();
      ud.check.best = Math.max(ud.check.best || 0, score);
      if (score >= PASS) {
        ud.check.passes = (ud.check.passes || 0) + 1;
        out.passed = true;
        out.newlyDone = before !== 'done' && before !== 'strong';
      } else {
        // Not yet: back to the games before the next Check. Learn stays done.
        out.passed = false;
        u.steps.forEach(function (s) { if (s.kind === 'play' && ud.steps[s.id]) ud.steps[s.id].done = false; });
      }
    } else {
      ud.steps[r.step] = { done: true, at: Date.now(), right: r.right, total: r.total };
    }
    save(d);
    return out;
  }

  /* ── Placement from the level check ──
     game.html writes what the level check asked, per question type. The
     level check moves on as soon as a skill is shown, so a skill is often
     asked only once: one right answer (and 8 in 10 overall) counts. A skill
     the check never asked about counts as known when a harder unit after it
     was shown, since the check only climbs past what the learner can do.
     A skill that was asked and missed is never assumed. The path begins at
     the first unit that is not known, and every unit can still be opened. */
  function applyPlacement() {
    var p = ls() && readJSON(ls(), PLACE_KEY);
    if (!p) return null;
    try { ls().removeItem(PLACE_KEY); } catch (e) {}
    var d = load() || fresh();
    var seen = UNITS.map(function (u) {
      var right = 0, total = 0;
      u.types.forEach(function (t) {
        var x = p.types && p.types[t];
        if (x) { right += x.right || 0; total += x.total || 0; }
      });
      return { right: right, total: total, shown: total >= 1 && right / total >= PASS };
    });
    var placed = [], above = false;
    for (var i = UNITS.length - 1; i >= 0; i--) {
      var s = seen[i];
      var known = s.shown || (above && s.total === 0);
      if (s.shown) above = true;
      if (s.total && !s.shown) above = false;
      if (!known) continue;
      var ud = unitData(d, UNITS[i].id);
      if (!ud.check.passes) {
        ud.check.passes = 1; ud.check.at = Date.now();
        ud.check.best = s.total ? s.right / s.total : 0; ud.placed = true;
      }
      placed.unshift(UNITS[i]);
    }
    d.placed = { at: Date.now(), from: 'levelcheck' };
    save(d);
    return { placed: placed };
  }

  function reset() {
    try { ls().removeItem(KEY); ls().removeItem(LAST_KEY); ls().removeItem(PLACE_KEY); } catch (e) {}
    try { ss().removeItem(STEP_KEY); } catch (e) {}
  }

  /* ── Reading aloud ──
     Every label on the path can be heard. Same voice settings as the
     read-aloud buttons on the game pages. */
  function say(text) {
    try {
      speechSynthesis.cancel();
      var u = new SpeechSynthesisUtterance(text);
      u.lang = 'en-AU'; u.rate = 0.9;
      speechSynthesis.speak(u);
      if (window.wlSilentTip) window.wlSilentTip(text);
    } catch (e) {}
  }

  /* ── The card on the home page ── */
  function mountHome(el) {
    if (!el) return;
    applyLast();
    var d = load();
    var n = d && nextStep(d);
    var title = el.querySelector('.path-home-title'), sub = el.querySelector('.path-home-sub');
    if (!d) { title.textContent = 'Start here'; sub.textContent = 'Your next step'; }
    else if (n) {
      title.textContent = 'Continue';
      sub.textContent = 'Your next step: ' + n.unit.title;
    } else {
      title.textContent = 'My path';
      sub.textContent = STRAND + ': Done';
    }
    var hear = el.querySelector('.path-home-say');
    if (hear) hear.addEventListener('click', function (e) {
      e.preventDefault(); e.stopPropagation();
      say(title.textContent + '. ' + sub.textContent);
    });
  }

  /* ── The chip back to the path ──
     On a Learn page opened from the path, a chip at the bottom leads back,
     so a learner who cannot read the menu is not stranded. */
  function mountChip() {
    var s = ss() && readJSON(ss(), STEP_KEY);
    if (!s || s.game || Date.now() - s.at > 3 * 3600e3) return;
    var a = document.createElement('a');
    a.href = 'path.html';
    a.className = 'path-chip';
    a.innerHTML = '<span aria-hidden="true">🧭</span> My path';
    var st = document.createElement('style');
    st.textContent = '.path-chip{position:fixed;left:14px;bottom:calc(14px + env(safe-area-inset-bottom,0px));' +
      'z-index:250;display:inline-flex;align-items:center;gap:8px;padding:12px 26px;border-radius:50px;' +
      'background:#2baa8a;color:#fff;text-decoration:none;font-family:"Fredoka One",cursive;font-size:1.15rem;' +
      'box-shadow:0 6px 20px rgba(43,170,138,.45);}';
    document.head.appendChild(st);
    document.body.appendChild(a);
  }

  window.WLPath = {
    UNITS: UNITS, STRAND: STRAND, PASS: PASS, STATE_LABEL: STATE_LABEL,
    load: load, stateOf: stateOf, reviewDue: reviewDue, nextStep: nextStep,
    open: open, applyLast: applyLast, applyPlacement: applyPlacement, reset: reset,
    say: say, mountHome: mountHome, mountChip: mountChip, fresh: fresh
  };

  function auto() {
    mountHome(document.getElementById('path-home'));
    if (document.documentElement.hasAttribute('data-path-chip')) mountChip();
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', auto);
  else auto();
})();
