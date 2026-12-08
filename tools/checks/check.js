#!/usr/bin/env node
/* WordLink checks: one file, one entry point, several subcommands.

   These grew out of bug reports. Almost every report turned out to be one
   visible case of a rule that was wrong in more places than the reporter
   happened to hit: the charger icon was wrong in two banks, the "hear it
   again" button was missing from twelve, "why did I get five Copy It
   questions" was the question picker's model of a step disagreeing with what
   the round actually credits. Fixing only the reported instance would have
   left every sibling live. So each check below is the sweep for one class of
   fault, and the table in README.md names the report that earned it.

       node tools/checks/check.js                  everything
       node tools/checks/check.js audio repeats    just those
       node tools/checks/check.js probe oddone 20  print real questions

   Exit code 0 means every check passed.

   No npm install: the app has no package.json and Pages publishes the repo as
   it stands, so adding a dependency here would be the first one. Playwright is
   resolved from wherever it already lives, the repo is served by Node's own
   http module, and the browser is launched with plain chromium.launch() so a
   Playwright upgrade that moves the browser directory does not break us. */

const http = require('http');
const fs = require('fs');
const path = require('path');
const { execFileSync } = require('child_process');

const ROOT = path.resolve(__dirname, '..', '..');

/* ---------------------------------------------------------------- plumbing */

function loadPlaywright() {
  const tries = ['playwright'];
  // Where a global npm install puts it. Not hardcoded as the only answer:
  // require('playwright') wins whenever the repo has its own copy.
  for (const dir of ['/opt/node22/lib/node_modules', '/usr/local/lib/node_modules',
                     '/usr/lib/node_modules']) {
    tries.push(path.join(dir, 'playwright'));
  }
  if (process.env.NODE_PATH) {
    process.env.NODE_PATH.split(path.delimiter).filter(Boolean)
      .forEach(d => tries.push(path.join(d, 'playwright')));
  }
  for (const t of tries) {
    try { return require(t); } catch (e) { /* keep looking */ }
  }
  console.error('Cannot find Playwright. Install it where node can see it:\n' +
                '    npm install -g playwright\n' +
                'or point NODE_PATH at an existing install:\n' +
                '    NODE_PATH=/opt/node22/lib/node_modules node tools/checks/check.js');
  process.exit(2);
}

const TYPES = {
  '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8', '.json': 'application/json; charset=utf-8',
  '.png': 'image/png', '.jpg': 'image/jpeg', '.jpeg': 'image/jpeg',
  '.svg': 'image/svg+xml', '.ico': 'image/x-icon', '.webmanifest': 'application/manifest+json',
  '.mp3': 'audio/mpeg', '.woff2': 'font/woff2', '.woff': 'font/woff', '.ttf': 'font/ttf'
};

/* Serve the repo as Pages would. Port 0 so several runs can overlap. */
function serve() {
  const server = http.createServer((req, res) => {
    const rel = decodeURIComponent(req.url.split('?')[0]).replace(/^\/+/, '') || 'index.html';
    let file = path.resolve(ROOT, rel);
    // Pages serves clock.html at /clock, and the app links to the short form.
    if (!fs.existsSync(file) && fs.existsSync(file + '.html')) file += '.html';
    if (!file.startsWith(ROOT) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
      res.writeHead(404); res.end('not found'); return;
    }
    res.writeHead(200, { 'content-type': TYPES[path.extname(file).toLowerCase()] || 'application/octet-stream' });
    fs.createReadStream(file).pipe(res);
  });
  return new Promise(resolve => {
    server.listen(0, '127.0.0.1', () => resolve({
      base: 'http://127.0.0.1:' + server.address().port,
      close: () => new Promise(r => server.close(r))
    }));
  });
}

/* One loaded copy of the app, with its console and page errors collected.
   `game` only decides which launch screen we land on; every check below works
   through the app's own functions, so any game will do. */
async function openApp(browser, base, game) {
  const page = await browser.newPage({ viewport: { width: 420, height: 860 } });
  const errs = [];
  page.on('pageerror', e => errs.push('page error: ' + e.message));
  page.on('console', m => {
    const t = m.text();
    if (m.type() === 'error' && !/ERR_TUNNEL|Failed to load resource|net::/.test(t)) {
      errs.push('console error: ' + t);
    }
  });
  await page.goto(base + '/game.html?mode=solo&game=' + (game || 'signs'),
                  { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => typeof ACSF_POOL !== 'undefined', null, { timeout: 15000 });
  await page.waitForTimeout(300);
  page.errs = errs;
  return page;
}

/* Output. Checks call say() to narrate and bad() to fail. */
let PROBLEMS = [];
const say = (...a) => console.log(...a);
const bad = m => PROBLEMS.push(m);

/* ------------------------------------------------------------- the drivers */

/* Play a whole level check inside the page, answering every question a chosen
   way, and hand back whatever the caller's `report` function pulls out of the
   finished evidence. The app is driven through its own round functions rather
   than through clicks: a robot dragging a clock hand tests the robot, not the
   assessment. `boot` and `run` do use the real UI. */
const PLAY = function (how, reportSrc, mode) {
  soloMode = (mode || 'solo') === 'solo'; myScore = 0;
  TEST = newTestGame(mode || 'solo', 'test:level');
  const seen = [], perStep = {};
  let guard = 0;
  while (!testFinished() && guard++ < 90) {
    testStartRound();
    const qs = (soloQuestions || []).slice();
    if (!qs.length) break;
    TEST.tally = []; TEST.roundPts = 0;
    qs.forEach(function (q, i) {
      soloQIdx = i; currentStudentQ = q;
      const st = (TEST.roundSteps || [])[i] || {};
      perStep[st.type || '?'] = (perStep[st.type || '?'] || 0) + 1;
      seen.push({ q: q, step: st });
      let a;
      if (how === 'blank') a = '';
      else if (how === 'wrong') a = 'zzzz';
      else {
        a = q.answer;
        // An open question's q.answer can be the "no goal yet" option, which
        // is a decline, not a real answer. Pick something a learner would say.
        if (isOpenQ(q)) {
          a = (q.choices || []).find(c => (q.declines || []).indexOf(c) < 0) || q.answer;
        }
        // Write Two Sentences marks the model down when it is handed back, so
        // q.answer is the one answer a learner who did the task would not
        // give. A perfect run has to adapt it the way the round asks: two
        // sentences, each opening with a capital and carrying the one a name
        // or a country takes.
        if (q.freeText) a = 'My name is Ali. I am from Iraq.';
        // Right letters, no capitals, no spaces: the copy a learner at Stage A
        // makes. Only touches typed rounds; tapped ones keep the exact option.
        if (how === 'sloppy' && q.type === 'typein' && !q.anyAnswer) {
          a = String(a).toLowerCase().replace(/ /g, '');
        }
      }
      const tier = how === 'blank' ? 'wrong' : answerTier(q, a);
      testRecord(tier, tier === 'correct' ? 10 : 0, false, a);
    });
    testEndRound();
    TEST.round++;
  }
  const prof = acsfProfile(TEST.ev, true);
  return (new Function('ev', 'prof', 'seen', 'perStep', 'return (' + reportSrc + ')(ev,prof,seen,perStep)'))
    (TEST.ev, prof, seen, perStep);
};

/* Run PLAY inside the page. `report` is a function serialised as source, so it
   runs in the page too and can reach the app's own helpers. */
function play(page, how, report, mode) {
  return page.evaluate(([playSrc, how, reportSrc, mode]) => {
    return (new Function('return (' + playSrc + ')'))()(how, reportSrc, mode);
  }, [PLAY.toString(), how, report.toString(), mode || 'solo']);
}

/* --------------------------------------------------------------- the checks */

const CHECKS = {};
const check = (name, blurb, fn) => { CHECKS[name] = { blurb, fn }; };

check('boot', 'game.html loads with no page or console errors', async ctx => {
  for (const url of ['/game.html?mode=solo&game=signs',
                     '/game.html?mode=solo&game=test:level',
                     '/index.html', '/all-games.html']) {
    const page = await ctx.browser.newPage();
    const errs = [];
    page.on('pageerror', e => errs.push(e.message));
    page.on('console', m => {
      if (m.type() === 'error' && !/ERR_TUNNEL|Failed to load resource|net::/.test(m.text())) {
        errs.push(m.text());
      }
    });
    await page.goto(ctx.base + url, { waitUntil: 'domcontentloaded' });
    await page.waitForTimeout(1200);
    say('  ' + (errs.length ? 'x ' : '  ') + url + (errs.length ? '  ' + errs[0] : ''));
    errs.forEach(e => bad(url + ': ' + e));
    await page.close();
  }
});

check('integrity', 'every pool step and ladder rung deals, claims and has a skill', async ctx => {
  const out = await ctx.page.evaluate(() => {
    const bad = [];
    const known = t => isGenBank(t) || isPhonicsType(t) || poolFor(t).length > 0;
    let rungs = 0;
    Object.keys(TEST_LADDERS).forEach(function (sec) {
      TEST_LADDERS[sec].forEach(function (step, i) {
        rungs++;
        if (!known(step.type)) bad.push('ladder ' + sec + '[' + i + '] unknown type ' + step.type);
        let qs = [];
        try { qs = testQuestions(step, 3); }
        catch (e) { bad.push('ladder ' + sec + '[' + i + '] threw ' + e.message); return; }
        if (qs.length < 3) bad.push('ladder ' + sec + '[' + i + '] dealt only ' + qs.length + ' of 3');
      });
    });
    ACSF_POOL.forEach(function (st, i) {
      if (!known(st.type)) bad.push('pool[' + i + '] unknown type ' + st.type);
      let qs = [];
      try { qs = testQuestions(st, 1); }
      catch (e) { bad.push('pool[' + i + '] ' + st.type + ' threw ' + e.message); return; }
      if (!qs.length) bad.push('pool[' + i + '] ' + st.type + ' dealt nothing');
      if (!GAME_INFO[st.type] || !GAME_INFO[st.type].skill) bad.push('no skill named for ' + st.type);
      if (!acsfClaimsFor(st).length) bad.push('pool[' + i + '] ' + st.type + ' claims no feature');
    });
    // Every indicator the staircase walks needs a first stage the pool can ask,
    // or the learner is judged on a question never put to them.
    acsfWalked().forEach(function (ind) {
      if (!acsfFirstStage(ind)) bad.push('.' + ind + ' is walked but has no askable first stage');
    });
    BANK_SECTIONS.map(s => 'test:' + s.id).forEach(function (v) {
      const lad = ladderFor(v);
      if (!lad || !lad.length) bad.push('no ladder for ' + v);
    });
    const cov = {};
    ACSF_POOL.forEach(st => acsfClaimsFor(st).forEach(c => { cov[c[0] + '|' + c[1]] = 1; }));
    return { bad: bad, pool: ACSF_POOL.length, rungs: rungs, stages: Object.keys(cov).length };
  });
  say('  ' + out.pool + ' pool steps, ' + out.rungs + ' ladder rungs, ' +
      out.stages + ' stages the pool can ask');
  out.bad.forEach(bad);
});

check('run', 'the level check finishes through the real UI, four ways', async ctx => {
  for (const how of ['right', 'wrong', 'sloppy', 'timeout']) {
    const page = await openApp(ctx.browser, ctx.base, 'test:level');
    await page.click('.launch-begin');
    await page.waitForTimeout(300);
    let guard = 0, rounds = 0;
    while (guard++ < 500) {
      const st = await page.evaluate(() => {
        const on = [...document.querySelectorAll('.screen.active')].map(s => s.id);
        const rd = document.getElementById('screen-test-round');
        return { screen: on[0] || null, state: rd ? rd.dataset.state : null };
      });
      if (st.screen === 'screen-test-round') {
        if (st.state !== 'round') break;
        rounds++;
        await page.click('#screen-test-round .round-only button');
        await page.waitForTimeout(150);
        continue;
      }
      if (st.screen === 'screen-student-result') {
        await page.click('#solo-next-wrap button, #solo-next-wrap .btn');
        await page.waitForTimeout(120);
        continue;
      }
      if (st.screen === 'screen-student-answer') {
        if (how === 'timeout') {
          await page.evaluate(() => { if (!answered) submitAnswer(true); });
        } else {
          await page.evaluate(h => {
            const q = currentStudentQ;
            let a = h === 'wrong' ? 'zzzz' : q.answer;
            if (h === 'sloppy' && q.type === 'typein' && !q.anyAnswer) {
              a = String(a).toLowerCase().replace(/ /g, '');
            }
            answered = true; clearInterval(studentTimerInt);
            showSoloResult(a, q.answer, 10, false);
          }, how);
        }
        await page.waitForTimeout(110);
        continue;
      }
      await page.waitForTimeout(110);
    }
    const fin = await page.evaluate(() => {
      openAcsfPanel();
      return {
        asked: TEST.ev.asked,
        withEvidence: Object.keys(TEST.ev.byInd).length,
        walked: acsfWalked().length,
        panel: [...document.querySelectorAll('.screen.active')].map(s => s.id)[0],
        copy: acsfCopyText(acsfShown).length
      };
    });
    say('  ' + how.padEnd(8) + fin.asked + ' questions, evidence for ' +
        fin.withEvidence + ' of ' + fin.walked + ' indicators, report ' + fin.copy + ' chars');
    if (!fin.asked) bad('run ' + how + ': no questions were asked');
    if (fin.withEvidence < fin.walked) {
      bad('run ' + how + ': only ' + fin.withEvidence + ' of ' + fin.walked +
          ' indicators ended with any evidence');
    }
    if (fin.panel !== 'screen-test-acsf') bad('run ' + how + ': the teacher panel did not open');
    if (fin.copy < 200) bad('run ' + how + ': the copyable report is only ' + fin.copy + ' chars');
    page.errs.forEach(e => bad('run ' + how + ': ' + e));
    await page.close();
  }
});

check('evidence', 'the panel prints every question asked and the answer given to it', async ctx => {
  const page = await openApp(ctx.browser, ctx.base, 'test:level');
  await page.click('.launch-begin');
  await page.waitForTimeout(300);
  // Answered three ways in turn, so the list has a right answer, a wrong one
  // and an untouched question in it. Through the real UI, because what the
  // list prints is what was on the screen and only the UI puts it there.
  await page.evaluate(() => { window.__gave = []; });
  let guard = 0, n = 0;
  while (guard++ < 500) {
    const st = await page.evaluate(() => {
      const on = [...document.querySelectorAll('.screen.active')].map(s => s.id);
      const rd = document.getElementById('screen-test-round');
      return { screen: on[0] || null, state: rd ? rd.dataset.state : null };
    });
    if (st.screen === 'screen-test-round') {
      if (st.state !== 'round') break;
      await page.click('#screen-test-round .round-only button');
      await page.waitForTimeout(140);
      continue;
    }
    if (st.screen === 'screen-student-result') {
      await page.click('#solo-next-wrap button, #solo-next-wrap .btn');
      await page.waitForTimeout(110);
      continue;
    }
    if (st.screen === 'screen-student-answer') {
      const how = ['right', 'wrong', 'blank', 'timeout'][n++ % 4];
      await page.evaluate(h => {
        const q = currentStudentQ;
        const a = (h === 'blank' || h === 'timeout') ? '' : h === 'wrong' ? 'zzzz'
          : (q.freeText ? 'My name is Ali. I am from Iraq.' : String(q.answer));
        window.__gave.push(a);
        answered = true; clearInterval(studentTimerInt);
        // Pressing Submit over an untouched question and letting the clock run
        // out are the same empty answer and different things to read, so the
        // list has to tell them apart.
        showSoloResult(a, q.answer, 10, h === 'timeout');
      }, how);
      await page.waitForTimeout(100);
      continue;
    }
    await page.waitForTimeout(100);
  }
  const out = await page.evaluate(() => {
    const ev = TEST.ev;
    openAcsfPanel();
    const box = document.getElementById('acsf-evidence');
    const btn = document.getElementById('acsf-ev-btn');
    const shut = { hidden: box.hidden, blocks: box.querySelectorAll('.acsf-q').length,
                   copy: acsfCopyText(acsfShown, acsfEvidenceOn ? acsfShownEv : null) };
    toggleAcsfEvidence();
    const open = { hidden: box.hidden, shown: getComputedStyle(box).display,
                   blocks: box.querySelectorAll('.acsf-q').length,
                   copy: acsfCopyText(acsfShown, acsfEvidenceOn ? acsfShownEv : null) };
    // A feature the list prints under a question has to be one the profile
    // counted. Anything else is working the app never did, printed on a page a
    // teacher may act on.
    const loose = [], thin = [];
    (ev.qs || []).forEach(function (e, i) {
      if (!e.game || !e.ask) thin.push(i + 1 + ' ' + (e.game || '(no game)') + ': nothing to read');
      if (!e.feats.length) thin.push(i + 1 + ' ' + e.game + ': counted towards nothing');
      e.feats.forEach(function (f) {
        const w = ((ev.byInd[f.ind] || {})[f.lvl] || {}).why || {};
        if (!w[f.text]) loose.push(i + 1 + ' ' + e.game + ': .' + f.ind + ' ' + f.lvl + ' ' + f.text);
      });
    });
    // A teacher comes back to this page with the learner beside them, which
    // is the whole reason the run is kept on the device. The working has to
    // survive the reload with it.
    const kept = ((acsfLastRun() || {}).ev || {}).qs || [];
    return {
      asked: ev.asked, qs: (ev.qs || []).map(function (e) { return { ans: e.ans, how: e.how, game: e.game }; }),
      gave: window.__gave, shut: shut, open: open, loose: loose, thin: thin,
      kept: kept.length, btn: btn.textContent
    };
  });
  say('  ' + out.asked + ' questions asked, ' + out.qs.length + ' written down, ' +
      out.open.blocks + ' printed');
  if (out.qs.length !== out.asked) {
    bad('evidence: ' + out.asked + ' questions asked but ' + out.qs.length + ' written down');
  }
  if (out.qs.length !== out.gave.length) {
    bad('evidence: ' + out.gave.length + ' answers given but ' + out.qs.length + ' written down');
  }
  out.gave.forEach(function (a, i) {
    const e = out.qs[i];
    if (e && e.ans !== a.trim()) {
      bad('evidence: question ' + (i + 1) + ' was answered "' + a + '" and the list says "' + e.ans + '"');
    }
  });
  ['correct', 'wrong', 'blank', 'timeout'].forEach(function (h) {
    if (!out.qs.some(function (e) { return e.how === h; })) {
      bad('evidence: no question came out as ' + h + ', so that outcome is untested here');
    }
  });
  out.thin.forEach(x => bad('evidence: ' + x));
  out.loose.forEach(x => bad('evidence: a feature printed that the profile never counted: ' + x));
  if (out.kept !== out.qs.length) {
    bad('evidence: the run was saved with ' + out.kept + ' of its ' + out.qs.length +
        ' questions, so a teacher coming back to it loses the working');
  }
  if (!out.shut.hidden) bad('evidence: the questions are open before anyone asks for them');
  if (out.shut.copy.indexOf('THE QUESTIONS THIS RUN ASKED') >= 0) {
    bad('evidence: Copy carries the questions while they are hidden');
  }
  if (out.open.hidden || out.open.shown === 'none') bad('evidence: the button did not open the list');
  if (out.open.blocks !== out.qs.length) {
    bad('evidence: ' + out.qs.length + ' questions written down but ' + out.open.blocks + ' on the page');
  }
  if (out.open.copy.indexOf('THE QUESTIONS THIS RUN ASKED') < 0) {
    bad('evidence: Copy leaves the questions out while they are on the screen');
  }
  page.errs.forEach(e => bad('evidence: ' + e));
  await page.close();
});

/* Everything about the sheet that comes out of the printer. The panel is the
   one screen in this app meant to leave it, and a teacher printing from a
   phone got rows drawn on top of each other with the right-hand side cut off:
   the app is a fixed-height thing that scrolls inside itself, made of nested
   flex columns, and none of that survives being cut into pages. */
check('printable', 'the teacher panel prints as a document, not as an app', async ctx => {
  const page = await openApp(ctx.browser, ctx.base, 'test:level');
  // A synthetic run through the app's own round functions: this check is about
  // the page, not about the answering, and it needs a panel with both halves
  // on it. showStudentQuestion, because that is what puts a question on screen.
  await page.evaluate(() => {
    soloMode = true; myScore = 0; TEST = newTestGame('solo', 'test:level');
    let guard = 0;
    while (!testFinished() && guard++ < 40) {
      testStartRound();
      const qs = (soloQuestions || []).slice();
      TEST.tally = []; TEST.roundPts = 0;
      qs.forEach(function (q, i) {
        soloQIdx = i; currentStudentQ = q;
        showStudentQuestion(q, Date.now());
        const right = i % 3 !== 2;
        const a = right ? (q.freeText ? 'My name is Ali. I am from Iraq.' : q.answer) : 'zzzz';
        testRecord(right ? 'correct' : 'wrong', right ? 10 : 0, false, a);
      });
      testEndRound(); TEST.round++;
    }
    openAcsfPanel();
  });
  await page.emulateMedia({ media: 'print' });
  /* The sheet carries both halves whether or not the questions were opened on
     the screen first. It is the copy that gets filed and taken to the learner,
     and a teacher who presses Print without having scrolled has still asked
     for the report, not for half of it. */
  const shut = await page.evaluate(() => ({
    hidden: document.getElementById('acsf-evidence').hidden,
    list: getComputedStyle(document.getElementById('acsf-evidence')).display,
    blocks: document.querySelectorAll('#acsf-evidence .acsf-q').length,
    acts: getComputedStyle(document.querySelector('.acsf-acts')).display
  }));
  if (!shut.hidden) bad('printable: the questions are open on screen before anyone asks for them');
  if (shut.list === 'none') bad('printable: the questions do not print unless they were opened on screen first');
  if (!shut.blocks) bad('printable: there are no questions on the page to print');
  if (shut.acts !== 'none') bad('printable: the buttons print with the report');
  const out = await page.evaluate(() => {
    toggleAcsfEvidence();
    const panel = document.getElementById('screen-test-acsf');
    const bad = [];
    /* The chain the page is cut down. A printer needs one column as tall as it
       needs to be: anything on the way to it that is positioned, clipped, or
       held at the height of a phone screen either loses what will not fit or
       draws it over the next page. */
    let el = document.getElementById('acsf-evidence');
    while (el) {
      const c = getComputedStyle(el), nm = el.tagName.toLowerCase() + (el.id ? '#' + el.id : '');
      if (c.position !== 'static') bad.push(nm + ' prints ' + c.position + ', not static');
      if (c.overflowX !== 'visible' || c.overflowY !== 'visible') bad.push(nm + ' clips what it prints (overflow ' + c.overflowX + '/' + c.overflowY + ')');
      if (c.transform !== 'none') bad.push(nm + ' prints under a transform');
      if (parseFloat(c.minHeight) > 0) bad.push(nm + ' prints with a min-height of ' + c.minHeight + ', which is the phone\'s');
      el = el.parentElement;
    }
    /* No tall flex box anywhere in what is printed. Safari does not fragment a
       flex container: where one crosses a page break it draws the remainder
       over the next page instead of continuing onto it. A flex row short
       enough to sit inside a block that never breaks cannot meet a page edge,
       so the rule is about the tall ones. */
    const PAGE = 600;
    panel.querySelectorAll('*').forEach(function (e) {
      const c = getComputedStyle(e);
      if (!/flex|grid/.test(c.display)) return;
      if (e.getBoundingClientRect().height <= PAGE) return;
      bad.push((e.id ? '#' + e.id : '.' + String(e.className).split(' ')[0]) +
               ' is a ' + c.display + ' box ' + Math.round(e.getBoundingClientRect().height) +
               'px tall, taller than a page');
    });
    // Nothing may be wider than the paper it is printed on.
    const over = [];
    panel.querySelectorAll('*').forEach(function (e) {
      if (e.getBoundingClientRect().width > document.body.clientWidth + 1) {
        over.push((e.className && String(e.className).split(' ')[0]) || e.tagName.toLowerCase());
      }
    });
    const ink = s => { const el = document.querySelector(s); return el ? getComputedStyle(el) : null; };
    const q = ink('.acsf-q'), nm = ink('.acsf-q-game'), row = ink('.acsf-row');
    return {
      bad: bad, over: over.slice(0, 4),
      list: getComputedStyle(document.getElementById('acsf-evidence')).display,
      qBg: q && q.backgroundColor, qInk: nm && nm.color, rowBg: row && row.backgroundColor,
      // An indicator and a question stay whole; a skill group is taller than a
      // sheet as often as not, and asking for that whole only buys white paper.
      keepRow: row && (row.breakInside || row.pageBreakInside),
      keepQ: q && (q.breakInside || q.pageBreakInside),
      keepGroup: ink('.acsf-group') && (ink('.acsf-group').breakInside || ink('.acsf-group').pageBreakInside),
      newPage: ink('.acsf-ev-head') && (ink('.acsf-ev-head').breakBefore || ink('.acsf-ev-head').pageBreakBefore)
    };
  });
  say('  ' + (out.bad.length ? 'x ' : '') + 'the printed page is one plain column' +
      (out.bad.length ? ': ' + out.bad[0] : ''));
  out.bad.forEach(x => bad('printable: ' + x));
  out.over.forEach(x => bad('printable: ' + x + ' is wider than the paper'));
  if (out.list === 'none') bad('printable: the questions stopped printing once they were shown');
  if (out.qBg !== 'rgb(255, 255, 255)') bad('printable: a question prints on ' + out.qBg + ', not white paper');
  if (out.rowBg !== 'rgb(255, 255, 255)') bad('printable: an indicator prints on ' + out.rowBg + ', not white paper');
  if (out.qInk !== 'rgb(0, 0, 0)') bad('printable: a question prints in ' + out.qInk + ', not black ink');
  if (out.keepRow !== 'avoid') bad('printable: an indicator may be split across two pages');
  if (out.keepQ !== 'avoid') bad('printable: a question may be split from its answer across two pages');
  if (out.keepGroup === 'avoid') bad('printable: a whole skill group is held together, which ends a page early');
  if (!/page|always/.test(out.newPage || '')) bad('printable: the questions do not start their own page');
  // And the pages themselves: real pagination, not an emulated one. A page
  // that comes out blank is content that was pushed off the sheet.
  const pdf = await page.pdf({ format: 'A4', printBackground: true,
                               margin: { top: '12mm', bottom: '12mm', left: '10mm', right: '10mm' } });
  const pages = (pdf.toString('latin1').match(/\/Type\s*\/Page[^s]/g) || []).length;
  say('  ' + pages + ' pages of A4');
  if (pages < 2) bad('printable: the whole report came out on ' + pages + ' page');
  page.errs.forEach(e => bad('printable: ' + e));
  await page.close();
});

/* What is on the price tag has to be something that price would buy. Read the
   List has known this since it was written, capping its groceries at $20; Shop
   did not, and paid three dollars for shoes through every Stage A round the
   level check asks. */
check('prices', 'a shop round names something its price would buy', async ctx => {
  const out = await ctx.page.evaluate(() => {
    const bad = [], by = {};
    SHOP_ITEMS.forEach(it => { by[it.name] = it; });
    // Every round this bank can deal: paying and counting change, under $10
    // and over it, and the exact rounds the level check asks for by number.
    [['shop', 0], ['shop', 1], ['shop', 2],
     ['shopsmall', 0], ['shopsmall', 1], ['shopsmall', 2]].forEach(function (pair) {
      const qs = GEN_BANKS[pair[0]](40, pair[1]) || [];
      qs.forEach(function (q) {
        const it = by[q.item];
        if (!it) { bad.push(pair[0] + ' named "' + q.item + '", which is not a shop item'); return; }
        // The price on the tag, which for a change round is what the thing
        // cost and not the note that was handed over.
        const d = (q.mode === 'change' ? q.price : q.cents) / 100;
        if (d < it.low || d > it.high) {
          bad.push(pair[0] + ': ' + money(q.mode === 'change' ? q.price : q.cents) +
                   ' for ' + q.item + ', which costs $' + it.low + ' to $' + it.high);
        }
      });
    });
    /* And no gap anywhere the prices can land: every whole dollar and fifty
       cents from $1 to $100 has something that could cost it. A gap is not a
       wrong question today, it is the nearest fit quietly standing in for one,
       which is how "three dollars for shoes" reads in the first place. */
    const gaps = [];
    for (let c = 100; c <= 10000; c += 50) {
      if (!SHOP_ITEMS.some(it => c / 100 >= it.low && c / 100 <= it.high)) gaps.push(money(c));
    }
    return { bad: bad, gaps: gaps.slice(0, 6), items: SHOP_ITEMS.length };
  });
  say('  ' + out.items + ' items priced, 240 rounds dealt across both ranges');
  out.bad.slice(0, 8).forEach(x => bad('prices: ' + x));
  if (out.gaps.length) bad('prices: nothing in the shop costs ' + out.gaps.join(', '));
});

/* Directions are only fair if the words lead to one place, by a way somebody
   would really send you. Every question is built and then checked against its
   own words before it is dealt; this runs the same readings over hundreds
   more, and then draws on the real map with a finger, steady and unsteady,
   because a line that snaps to the wrong street, or is left behind when a
   corner is cut, is a wrong answer the learner did not give. */
check('routes', 'directions lead to one place by the short way, and the map marks the line that was drawn', async ctx => {
  const out = await ctx.page.evaluate(() => {
    const bad = [], words = {}, steps = {}, homes = {}, twoTurn = {};
    const lots = Object.values(routeLots());
    // Buildings do not overlap each other or the roads, and a line going in
    // stops inside its own building.
    lots.forEach(a => {
      lots.forEach(b => {
        if (a.id < b.id && a.x < b.x + b.w && b.x < a.x + a.w && a.y < b.y + b.h && b.y < a.y + a.h)
          bad.push(a.id + ' overlaps ' + b.id);
      });
      ROUTE_X.forEach(x => { if (a.x < x + 10 && x - 10 < a.x + a.w) bad.push(a.id + ' sits on a road'); });
      ROUTE_Y.forEach(y => { if (a.y < y + 10 && y - 10 < a.y + a.h) bad.push(a.id + ' sits on a road'); });
      a.keys.forEach(k => {
        const at = a.faces[k].at;
        if (!(at[0] > a.x && at[0] < a.x + a.w && at[1] > a.y && at[1] < a.y + a.h)) bad.push(a.id + ' is entered outside its walls');
      });
      if (!!a.corner !== (a.keys.length === 2)) bad.push(a.id + ' is a corner building with ' + a.keys.length + ' streets');
    });
    for (const from of [0, 1, 2, undefined]) {
      const qs = GEN_BANKS.route(100, from);
      if (qs.length !== 100) bad.push('round ' + from + ' dealt ' + qs.length + ' of 100');
      qs.forEach(q => {
        const said = q.question, D = routeLots()[q.dest];
        // The words walk to the street the place is on, by the way the answer takes.
        const walked = routeFollow(q.steps, q.places, q.dest, q.home);
        if (!walked || walked.join(' ') !== q.route.join(' ')) bad.push('the words lead elsewhere: ' + said);
        if (!D.faces[q.via]) bad.push('the place is not on the last street: ' + said);
        // Nobody is sent the long way round.
        if (routeWalk(q.route, q.dest, q.via, q.home) > routeShortest(q.dest, q.home) + 1) bad.push('the long way round: ' + said);
        // The place words fit one plain building, the right one.
        const fit = routeMatches(q.rel, q.places);
        if (fit.length !== 1 || fit[0] !== q.dest) bad.push('the place words fit ' + fit.length + ' buildings: ' + said);
        // The place words point at what is on the learner's own street: never
        // a building round the corner, and for "next to", the one walked past
        // when there is one.
        const entry = routeXY(q.route[q.route.length - 1], q.home);
        const along = id => routeGap(entry, routeLots()[id].faces[q.via].door);
        [q.rel.a, q.rel.b].filter(Boolean).forEach(id => {
          if (!routeLots()[id].faces[q.via]) bad.push('the place words name a building on another street: ' + said);
        });
        if (q.rel.rel === 'next') {
          const passed = D.ring.filter(a => routeLots()[a].faces[q.via] && along(a) < along(q.dest));
          if (passed.length && passed.indexOf(q.rel.a) < 0) bad.push('"next to" names the building beyond, not the one walked past: ' + said);
        }
        if (q.places[q.dest]) bad.push('the place is named on the map: ' + said);
        if (Object.values(q.places).indexOf(q.destName) >= 0) bad.push(q.destName + ' is on the map as well: ' + said);
        if (new Set(Object.values(q.places)).size !== Object.keys(q.places).length) bad.push('a name twice on one map');
        Object.values(q.places).concat(q.destName).forEach(n => { if (!routePlace(n) || !routePlace(n).icon) bad.push('no picture for ' + n); });
        // Every landmark the words name is on the map.
        q.steps.forEach(s => { if (s.lot && !q.places[s.lot]) bad.push('the words name a building with no name: ' + said); });
        if (/—|–/.test(said)) bad.push('a dash in: ' + said);
        if (q.say !== said) bad.push('what is heard is not what is shown: ' + said);
        // Marking: its own answer is right, and nothing drawn is nothing.
        if (answerTier(q, q.answer) !== 'correct') bad.push('its own answer is not marked right: ' + said);
        if (answerTier(q, '') !== 'wrong' || answerGiven(q, '')) bad.push('an empty map is marked as an answer');
        // Past the door to the far corner and back in is the same way.
        const far = D.faces[q.via].seg.find(n => n !== q.route[q.route.length - 1]);
        if (answerTier(q, q.route.concat(far).join(' ') + ' @' + q.dest) !== 'correct') bad.push('in from the far corner is not marked right: ' + said);
        // The right way to the wrong building on the right street is half right.
        lots.filter(l => l.faces[q.via] && l.id !== q.dest).forEach(l => {
          if (routeVerdict(q, q.route.join(' ') + ' @' + l.id) !== 'street') bad.push('the wrong building on the right street is not part marked: ' + said);
        });
        // The right building by another way is half right too.
        const other = D.faces[q.via].seg.find(n => n !== q.route[q.route.length - 1]);
        if (q.route.indexOf(other) < 0 && routeVerdict(q, 'S ' + q.home + ' X ' + other + ' @' + q.dest) !== 'place')
          bad.push('the right place another way is not part marked: ' + said);
        // A line that stops in the street has not answered.
        if (routeTier(q, q.route.join(' ')) !== 'wrong') bad.push('a line with no building is given marks');
        words[q.rel.rel] = (words[q.rel.rel] || 0) + 1;
        homes[q.home] = (homes[q.home] || 0) + 1;
        const turns = q.steps.filter(s => s.do === 'turn').length;
        if (turns === 2) twoTurn[q.dest] = 1;
        q.steps.forEach(s => { const k = s.do === 'turn' ? s.how : s.do; steps[k] = (steps[k] || 0) + 1; });
      });
    }
    // A game off the picker starts short and gets longer.
    const st = getQuestions('route', 10).map(q => q.stage);
    if (st.join() !== st.slice().sort().join() || st[0] !== 0 || st[st.length - 1] !== 2)
      bad.push('a game does not run short to long: ' + st.join(','));
    ['next', 'opposite', 'between', 'corner'].forEach(w => { if (!words[w]) bad.push('no question uses "' + w + '"'); });
    ['ahead', 'past', 'end', 'lot', 'count'].forEach(w => { if (!steps[w]) bad.push('no question uses the "' + w + '" step'); });
    ['N02', 'N12', 'N22'].forEach(h => { if (!homes[h]) bad.push('no question starts at ' + h); });
    // Two turns once ended at the same four buildings every time.
    if (Object.keys(twoTurn).length < 10) bad.push('two-turn questions end at only ' + Object.keys(twoTurn).length + ' buildings');
    return { bad: [...new Set(bad)], words: words, steps: steps, two: Object.keys(twoTurn).length };
  });
  say('  400 questions: place words ' + JSON.stringify(out.words) + ', steps ' + JSON.stringify(out.steps) +
      ', two turns end at ' + out.two + ' buildings');
  out.bad.slice(0, 10).forEach(x => bad('routes: ' + x));

  // Now with a finger on the real map, on a phone-sized screen.
  const page = await openApp(ctx.browser, ctx.base, 'route');
  await page.setViewportSize({ width: 390, height: 844 });
  await page.evaluate(() => { soloSelectedType = 'route'; soloMode = true; startSoloGame(); });
  await page.waitForSelector('#screen-student-answer.active', { timeout: 15000 });

  /* Fingers are not rulers. Each of these draws the right way over 150
     questions the way a hand does it: wobbling off the road, cutting corners,
     and moving faster than the phone reports. Every one has to write the
     right answer; the first-corner cut is the one that used to leave the
     line behind at the blue dot. */
  const hands = await page.evaluate(() => {
    function draw(q, o) {
      const pts = routeTarget(q), poly = [pts[0]];
      for (let i = 1; i < pts.length - 1; i++) {
        const a = pts[i - 1], c = pts[i], d = pts[i + 1];
        const la = Math.hypot(c[0] - a[0], c[1] - a[1]), ld = Math.hypot(d[0] - c[0], d[1] - c[1]);
        const r = Math.min(o.cut, la / 2, ld / 2);
        if (r < 1) { poly.push(c); continue; }
        const p1 = [c[0] + (a[0] - c[0]) * r / la, c[1] + (a[1] - c[1]) * r / la];
        const p2 = [c[0] + (d[0] - c[0]) * r / ld, c[1] + (d[1] - c[1]) * r / ld];
        for (let k = 0; k <= 4; k++) {
          const t = k / 4;
          poly.push([(1 - t) * (1 - t) * p1[0] + 2 * t * (1 - t) * c[0] + t * t * p2[0],
                     (1 - t) * (1 - t) * p1[1] + 2 * t * (1 - t) * c[1] + t * t * p2[1]]);
        }
      }
      poly.push(pts[pts.length - 1]);
      const phase = Math.random() * 6.28;
      let gone = 0, strayed = 0, was = null;
      renderRouteWidget(q); answered = false; routeDrawing = true;
      for (let i = 1; i < poly.length; i++) {
        const a = poly[i - 1], c = poly[i], L = Math.hypot(c[0] - a[0], c[1] - a[1]);
        if (L < .01) continue;
        const nx = -(c[1] - a[1]) / L, ny = (c[0] - a[0]) / L, last = i === poly.length - 1;
        for (let s = 0; s < L; s += o.step * (.6 + Math.random() * .8)) {
          const w = last ? 0 : Math.sin((gone + s) / 40 + phase) * o.wob + (Math.random() - .5) * o.noise;
          routeMoveTo(routeLast = [a[0] + (c[0] - a[0]) * s / L + nx * w, a[1] + (c[1] - a[1]) * s / L + ny * w]);
          // A building lit up on the way past, before the last stretch.
          if (routeIn && routeIn !== was && i < poly.length - 2) strayed++;
          was = routeIn;
        }
        gone += L;
      }
      routeMoveTo(routeLast = o.end ? o.end(q) : pts[pts.length - 1]);
      routeUp({});
      return { ok: routeTier(q, document.getElementById('student-ans-input').value) === 'correct', strayed: strayed,
               got: document.getElementById('student-ans-input').value };
    }
    const kinds = { steady: { step: 6, wob: 4, noise: 3, cut: 10 }, shaky: { step: 10, wob: 10, noise: 8, cut: 20 },
                    fast: { step: 28, wob: 8, noise: 6, cut: 30 }, wide: { step: 12, wob: 14, noise: 8, cut: 34 },
                    swipe: { step: 55, wob: 6, noise: 6, cut: 35 },
                    // The end of the line, where it was hard: lifting on the
                    // pavement outside the door rather than deep in the building.
                    kerb: { step: 8, wob: 4, noise: 3, cut: 15, end: q => {
                      const f = routeLots()[q.dest].faces[q.via];
                      return [f.door[0] + Math.sign(f.at[0] - f.door[0]) * 10, f.door[1] + Math.sign(f.at[1] - f.door[1]) * 10]; } } };
    const keep = currentStudentQ, qs = [0, 1, 2].reduce((o, st) => o.concat(GEN_BANKS.route(50, st)), []), res = {};
    Object.keys(kinds).forEach(k => {
      let ok = 0, strayed = 0, miss = '';
      qs.forEach(q => { const r = draw(q, kinds[k]); if (r.ok) ok++; else if (!miss) miss = q.answer + ' drew ' + (r.got || 'nothing'); strayed += r.strayed; });
      res[k] = { ok: ok, of: qs.length, strayed: strayed, miss: miss };
    });
    renderRouteWidget(keep); answered = false;
    return res;
  });
  say('  hands: ' + Object.keys(hands).map(k => k + ' ' + hands[k].ok + '/' + hands[k].of).join(', '));
  Object.keys(hands).forEach(k => {
    const h = hands[k];
    if (h.ok !== h.of) bad('routes: a ' + k + ' hand drawing the right way wrote the wrong answer ' + (h.of - h.ok) + ' times in ' + h.of + ', e.g. ' + h.miss);
    if (k === 'steady' && h.strayed) bad('routes: a steady hand lit up a building on the way past ' + h.strayed + ' times');
  });

  const screen = (pts) => page.evaluate(pts => {
    const svg = document.getElementById('route-svg'), m = svg.getScreenCTM();
    return pts.map(([x, y]) => { const p = svg.createSVGPoint(); p.x = x; p.y = y; const r = p.matrixTransform(m); return [r.x, r.y]; });
  }, pts);
  const draw = async (pts, wobble) => {
    const s = await screen(pts);
    await page.mouse.move(s[0][0], s[0][1]); await page.mouse.down();
    for (let i = 1; i < s.length; i++) {
      for (let k = 1; k <= 10; k++) {
        await page.mouse.move(s[i - 1][0] + (s[i][0] - s[i - 1][0]) * k / 10 + (k % 2 ? wobble : -wobble),
                              s[i - 1][1] + (s[i][1] - s[i - 1][1]) * k / 10 + (k % 2 ? -wobble : wobble));
      }
    }
    await page.mouse.up();
    return page.evaluate(() => document.getElementById('student-ans-input').value);
  };
  const results = [];
  for (const how of ['right', 'nothing', 'back', 'street', 'tap']) {
    const q = await page.evaluate(() => currentStudentQ);
    const pts = await page.evaluate(q => routeTarget(q), q);
    const along = pts.slice(0, pts.length - 2);
    let got, want = '';
    if (how === 'right') { got = await draw(pts, 5); want = q.answer; }
    else if (how === 'nothing') got = await page.evaluate(() => document.getElementById('student-ans-input').value);
    else if (how === 'back') {
      // Out along the way and all the way back again rubs the line out.
      const there = await draw(along, 0);
      if (there === '') results.push('a line along the streets wrote nothing');
      got = await draw(along.slice().reverse(), 0);
    } else if (how === 'tap') {
      // Lifts in the street outside, then taps the building.
      const s = await screen([pts[pts.length - 3], [(pts[pts.length - 3][0] + pts[pts.length - 2][0]) / 2, (pts[pts.length - 3][1] + pts[pts.length - 2][1]) / 2]]);
      await draw(along, 0);
      const m = await screen([pts[pts.length - 1]]);
      await page.mouse.click(m[0][0], m[0][1]);
      got = await page.evaluate(() => document.getElementById('student-ans-input').value); want = q.answer;
    } else {
      // Stops in the street outside. Submit asks once for a building, then takes it.
      got = await draw(along, 0); want = q.route.join(' ');
      await page.click('#student-submit-btn');
      const held = await page.evaluate(() => ({ on: document.querySelector('.screen.active').id,
        hint: document.getElementById('route-hint').textContent, loud: document.getElementById('route-hint').classList.contains('nudge') }));
      if (held.on !== 'screen-student-answer' || !held.loud || !/building/i.test(held.hint))
        results.push('Submit over a line in the street was taken without asking for a building');
    }
    if (got !== want) results.push(how + ': the map wrote "' + got + '", wanted "' + want + '" for: ' + q.question);
    if (how === 'right') {
      const lit = await page.evaluate(q => !!document.querySelector('#route-lot-' + q.dest + '.on'), q);
      if (!lit) results.push('the building the line went into did not light up');
    }
    await page.click('#student-submit-btn');
    await page.waitForSelector('#screen-student-result.active', { timeout: 5000 });
    const pts2 = await page.textContent('#result-points');
    const seen = await page.evaluate(() => {
      const svg = document.querySelector('#result-word svg'), right = svg && svg.querySelector('.rm-right'), mine = svg && svg.querySelector('.rm-ink');
      const next = document.querySelector('#solo-next-wrap .btn').getBoundingClientRect();
      // The right way is drawn after the learner's line, so it shows on top of it.
      return { right: !!right, onTop: !right || !mine || !!(mine.compareDocumentPosition(right) & Node.DOCUMENT_POSITION_FOLLOWING),
               nextOn: next.bottom <= innerHeight, ids: document.querySelectorAll('#route-dot').length };
    });
    if (!seen.right) results.push(how + ': the result does not show the way on the map');
    if (!seen.onTop) results.push(how + ': the right way is hidden under the learner\'s line');
    if (!seen.nextOn) results.push(how + ': Next is off the bottom of the result screen');
    if (seen.ids > 1) results.push('two maps on the page share an id');
    if ((how === 'right' || how === 'tap') && !/points 🎯/.test(pts2)) results.push('the right line was not marked right: ' + pts2);
    if (how !== 'right' && how !== 'tap' && !/No points/.test(pts2)) results.push(how + ' was given points: ' + pts2);
    await page.evaluate(() => soloNextQuestion());
    await page.waitForSelector('#screen-student-answer.active', { timeout: 5000 });
  }
  say('  drew the right way, nothing, out and back, a line left in the street, and lift then tap the building, on the real map');
  results.forEach(x => bad('routes: ' + x));
  page.errs.forEach(x => bad('routes: ' + x));
  await page.close();
});

check('money', 'an amount is marked as an amount, however it is written', async ctx => {
  const out = await ctx.page.evaluate(() => {
    const bad = [], seen = [];
    // Marked the way the app marks it, through the app's own function.
    const mark = (q, typed) => answerTier(q, typed);
    /* Every way of writing one amount that a learner might reasonably write,
       and the ways that are a different amount. The reported bug is the first
       line of the first list: a $2 coin whose answer was "2.00" and whose box
       said "e.g. 2". */
    const forms = c => {
      const ok = [moneyAnswer(c), '$' + moneyAnswer(c)];
      const no = [];
      if (c % 100 === 0) {
        ok.push(String(c / 100), '$' + String(c / 100), (c / 100) + ' dollars');
      }
      if (c < 100) {
        const cc = (c < 10 ? '0' : '') + c;
        ok.push('0.' + cc, '.' + cc, c + 'c', c + ' cents');
      } else if (c % 100) {
        ok.push(Math.floor(c / 100) + ' dollars and ' + (c % 100) + ' cents');
        // The digits with the point taken out: the string the letters test used
        // to read as the same answer.
        no.push(String(c));
      } else {
        no.push(String(c));
      }
      no.push(moneyAnswer(c + 100), moneyAnswer(c >= 200 ? c - 100 : c + 1000));
      return { ok: ok, no: no };
    };
    /* A shape read off the round's own placeholder, with this question's amount
       written into it. The placeholder is an example, and an example a round
       will not accept is the fault one step before the marking. */
    const asShown = (eg, c) => {
      if (eg.indexOf('$') >= 0) return '$' + moneyAnswer(c);
      if (/c$/.test(eg)) return c < 100 ? c + 'c' : null;
      if (eg.indexOf('.') >= 0) return moneyAnswer(c);
      return c % 100 === 0 ? String(c / 100) : null;   // bare is dollars
    };

    // Every step of the pool that takes an amount, and both ranges of each.
    [['numeralwrite', 0], ['numeralwrite', 1], ['addmoney', 0], ['addmoney', 1],
     ['shopsmall', 1], ['shopsmall', 2], ['shop', 1], ['shop', 2]].forEach(pair => {
      const qs = (GEN_BANKS[pair[0]](30, pair[1]) || []).filter(q => q.money);
      if (!qs.length && pair[0] !== 'numeralwrite') {
        bad.push(pair[0] + ' from ' + pair[1] + ' deals no money question');
      }
      qs.forEach(q => {
        const want = moneyCents(q.answer);
        if (!want) { bad.push(pair[0] + ': the answer "' + q.answer + '" is not an amount'); return; }
        const c = want.cents; seen.push(c);
        const f = forms(c);
        f.ok.forEach(w => {
          if (mark(q, w) !== 'correct') {
            bad.push(pair[0] + ': "' + w + '" is not marked right for ' + money(c));
          }
        });
        f.no.forEach(w => {
          if (mark(q, w) === 'correct') {
            bad.push(pair[0] + ': "' + w + '" is marked right for ' + money(c));
          }
        });
        /* The numeral read and the unit missed. Half marks, because telling a
           20c coin from a $20 note is the feature this round is evidence for. */
        if (c < 100 && mark(q, String(c)) !== 'partial') {
          bad.push(pair[0] + ': "' + c + '" for ' + money(c) + ' is ' +
                   mark(q, String(c)) + ', not half marks');
        }
        (String(q.placeholder || '').replace(/^e\.g\.\s*/, '').split(/\s+or\s+/))
          .filter(Boolean).forEach(eg => {
            if (!moneyCents(eg)) {
              bad.push(pair[0] + ': the box shows "' + eg + '", which is not an amount');
              return;
            }
            const w = asShown(eg, c);
            if (w && mark(q, w) !== 'correct') {
              bad.push(pair[0] + ': the box shows "' + eg + '" and "' + w +
                       '" is marked wrong for ' + money(c));
            }
          });
      });
    });

    /* And the sweep: a round that takes a typed amount and was never flagged is
       marked as letters, which is the whole of this bug. */
    Object.keys(GEN_BANKS).forEach(t => {
      [0, 1, 2].forEach(f => {
        let qs = [];
        try { qs = GEN_BANKS[t](8, f) || []; } catch (e) { return; }
        qs.forEach(q => {
          if (q.money || (q.type !== 'typein' && q.type !== 'shop')) return;
          const text = String(q.question || '') + ' ' + String(q.say || '');
          if (/\$|\bcents?\b|\bdollars?\b/.test(text) || /^\d+\.\d{2}$/.test(q.answer || '')) {
            bad.push(t + ' asks for an amount ("' + q.question + '") and is not marked as money');
          }
        });
      });
    });
    return { bad: [...new Set(bad)], n: seen.length, amounts: [...new Set(seen)].length };
  });
  say('  ' + out.n + ' money questions marked, ' + out.amounts + ' different amounts');
  out.bad.slice(0, 10).forEach(x => bad('money: ' + x));
});

check('ordering', 'no indicator is awarded a level without the one below it', async ctx => {
  const out = await ctx.page.evaluate(() => {
    // Every combination of per-level verdicts, including levels never asked.
    const bad = [];
    const mkE = v => v === null ? null : {
      seen: 4, right: v === 'yes' ? 4 : v === 'part' ? 2 : 0,
      why: { x: { n: 4, ok: v === 'yes' ? 4 : v === 'part' ? 2 : 0, partial: 0 } }
    };
    const vs = [null, 'no', 'part', 'yes'];
    let n = 0;
    vs.forEach(a => vs.forEach(b => vs.forEach(c => {
      n++;
      const ev = newAcsfEvidence(); ev.asked = 0;
      ev.byInd = { '03': { PLA: mkE(a), PLB: mkE(b), L1: mkE(c) } };
      Object.keys(ev.byInd['03']).forEach(k => { if (!ev.byInd['03'][k]) delete ev.byInd['03'][k]; });
      const r = acsfProfile(ev, true).rows.find(x => x.ind === '03');
      const lvl = r.level;
      if (lvl === 'PLB' && a !== 'yes') bad.push('PLA=' + a + ' PLB=' + b + ' L1=' + c + ' awarded PLB');
      if (lvl === 'L1' && (a !== 'yes' || b !== 'yes')) {
        bad.push('PLA=' + a + ' PLB=' + b + ' L1=' + c + ' awarded L1');
      }
    })));
    return { bad: bad, n: n };
  });
  say('  ' + out.n + ' combinations of per-level verdicts checked');
  out.bad.forEach(x => bad('ordering: ' + x));
});

check('blanks', 'pressing Submit over an untouched question is not an attempt', async ctx => {
  const probe = await ctx.page.evaluate(() => {
    // The shapes an untouched answer arrives in, one per question type that
    // submits something other than an empty string.
    return [
      [{ type: 'typein' }, '', false, 'typed nothing'],
      [{ type: 'typein' }, '   ', false, 'only spaces'],
      [{ type: 'typein' }, 'milk', true, 'typed a word'],
      [{ type: 'shop' }, moneyAnswer(0), false, 'shop, no coins picked'],
      [{ type: 'shop' }, moneyAnswer(450), true, 'shop, coins picked'],
      [{ type: 'form' }, ' |  | ', false, 'form, no chips placed'],
      [{ type: 'form' }, 'Ali | Hassan | ', true, 'form, chips placed'],
      [{ type: 'unscramble' }, '', false, 'tiles, none placed'],
      [{ type: 'clockset' }, '', false, 'clock, hands untouched'],
      [{ type: 'route' }, '', false, 'map, nothing drawn'],
      [{ type: 'route' }, 'S N12', true, 'map, a line drawn'],
      [{ type: 'mc' }, 'milk', true, 'an option tapped']
    ].map(p => ({ label: p[3], want: p[2], got: !!answerGiven(p[0], p[1]) }));
  });
  probe.forEach(p => {
    if (p.got !== p.want) {
      bad('answerGiven: ' + p.label + ' counts as ' + (p.got ? 'an answer' : 'nothing') +
          ', should be ' + (p.want ? 'an answer' : 'nothing'));
    }
  });
  say('  answerGiven: ' + probe.filter(p => p.got === p.want).length + ' of ' + probe.length + ' shapes right');

  // And the whole run: Submit pressed over every question with nothing entered.
  const out = await play(ctx.page, 'blank', function (ev, prof) {
    // The .01 rows are the ones a run signal is written from ("follows
    // simple instructions", "takes part"), so a blank run shows up there.
    const learning = prof.rows.filter(r => r.ind === '01')
      .reduce((a, r) => a.concat((r.why || []).filter(w => !w.notAsked)
        .map(w => ({ lvl: w.lvl, text: w.text, n: w.n, ok: w.ok }))), []);
    return {
      asked: ev.asked, tries: ev.attempts, blanks: ev.blanks || 0,
      learning: learning,
      awarded: prof.rows.filter(r => r.level && r.level !== 'NYA')
                        .map(r => r.code + '=' + r.level)
    };
  });
  say('  a run of Submit-with-nothing: ' + out.asked + ' asked, ' +
      out.tries + ' attempts, ' + out.blanks + ' blanks');
  if (out.tries > 0) bad('blanks: ' + out.tries + ' blank submissions were counted as attempts');
  if (out.awarded.length) {
    bad('blanks: a learner who entered nothing was still awarded ' + out.awarded.join(', '));
  }
  // Three separate faults made the same screenshot once: the attempts counter,
  // the signal that reads it, and the level ordering that let PLB stand
  // without PLA. Each is checked on its own, because any one of them alone is
  // enough to tell a teacher that a learner who did nothing took part.
  out.learning.forEach(w => {
    if (w.ok > 0) {
      bad('blanks: "' + w.text.slice(0, 50) + '" reports ' + w.ok + ' of ' + w.n +
          ' after a run where nothing was entered');
    }
  });
  say('  .01 signals after that run: ' +
      (out.learning.map(w => w.lvl + ' ' + w.ok + '/' + w.n).join(', ') || 'none'));
});

check('gating', 'a failed indicator is never asked, or credited, above its stage', async ctx => {
  const out = await ctx.page.evaluate(() => {
    // A learner good at everything except reading .03/.04. Nothing at Stage B
    // for those two should ever be put to them, or credited to them.
    soloMode = true;
    TEST = newTestGame('solo', 'test:level');
    const askedAt = {}, creditedAt = {};
    let guard = 0;
    while (!testFinished() && guard++ < 90) {
      testStartRound();
      const qs = (soloQuestions || []).slice();
      if (!qs.length) break;
      TEST.tally = []; TEST.roundPts = 0;
      qs.forEach(function (q, i) {
        soloQIdx = i; currentStudentQ = q;
        const st = (TEST.roundSteps || [])[i] || {};
        const cl = acsfClaimsFor(st);
        const reading = cl.some(c => c[0] === '03' || c[0] === '04');
        cl.filter(c => acsfStageOpen(c[0], c[1]))
          .forEach(c => { askedAt[c[0] + '|' + c[1]] = 1; });
        const a = reading ? 'zzzz' : q.answer;
        const tier = reading ? 'wrong' : answerTier(q, a);
        testRecord(tier, tier === 'correct' ? 10 : 0, false, a);
      });
      testEndRound();
      TEST.round++;
    }
    Object.keys(TEST.ev.byInd).forEach(function (ind) {
      Object.keys(TEST.ev.byInd[ind]).forEach(function (lvl) { creditedAt[ind + '|' + lvl] = 1; });
    });
    return {
      total: TEST.ev.asked,
      askedAbove: Object.keys(askedAt).filter(k => /^0[34]\|(PLB|L1)/.test(k)),
      creditedAbove: Object.keys(creditedAt).filter(k => /^0[34]\|(PLB|L1)/.test(k)),
      othersClimbed: Object.keys(TEST.plan.done)
        .filter(k => !/^0[34]/.test(k) && TEST.plan.done[k] === 'yes' && /PLB/.test(k)).length
    };
  });
  say('  a learner who fails only Reading .03/.04: ' + out.total + ' questions, ' +
      out.othersClimbed + ' other stages still climbed to PLB');
  out.askedAbove.forEach(k => bad('gating: ' + k + ' was asked above a stage the learner failed'));
  out.creditedAbove.forEach(k => bad('gating: ' + k + ' was credited above a stage the learner failed'));
  if (!out.othersClimbed) bad('gating: failing .03/.04 stopped every other indicator climbing too');
});

/* The report that earned this one: a teacher sent a screenshot of .12 reading
   "Working towards PLA.12, some of it came through, not enough of it to say
   more", and asked why the candidate had not got Stage B. The candidate had
   done nothing wrong. .12 carried alwaysPartial, which acsfLevelState applies
   at every level, so no run could ever award it and the two Stage B questions
   the app has were never once asked. .02 and .01 were failing the same way for
   different reasons. A run answered perfectly is the one case where the report
   cannot blame the learner, so it is the case worth pinning down. */
check('reachable', 'a perfect run awards every indicator the top its evidence supports', async ctx => {
  const RUNS = 4;
  const tally = {};
  for (let i = 0; i < RUNS; i++) {
    const out = await play(ctx.page, 'right', (ev, prof) => {
      /* Not meta.ceiling: the top an indicator can honestly reach. Every Level 1
         claim in the app is marked partial on purpose, because one round is not
         the sustained performance Level 1 describes, and acsfLevelState will not
         award a level carried only by partial claims. So .03 .04 and .08 stop at
         Stage B and are right to.
           The app works this out itself now, in acsfAwardCeiling, because the
         panel needs the same answer to decide whether to print "at least": a
         verdict and the bar it is judged against drifting apart is the bug this
         whole file exists to catch. Called here rather than recomputed, so there
         is one definition and the check reads the one the app ships. */
      const top = acsfAwardCeiling;
      return acsfWalked().map(ind => {
        const r = prof.rows.find(x => x.ind === ind);
        /* A level cannot be both awarded and never asked about. The staircase
           only judges a stage once every feature in it has been dealt, so a row
           saying "not asked" underneath an awarded level means the plan counted
           a feature as shown that the learner was never given: My Learning
           deals five different asks and only two stand for a feature, and
           marking the bank's whole list on the first of them told the staircase
           that "locates learning materials" had been put to the learner while
           the panel printed, truthfully, that it had not. */
        const ghost = r.why.filter(w => w.notAsked && r.level &&
                                        acsfLvlNo(w.lvl) <= acsfLvlNo(r.level))
                           .map(w => w.lvl + ' ' + w.text);
        /* The app's own ceiling must never be printed as the learner's
           shortfall. A row that reached the top this app can award says "at
           least", because what stopped the climb was the app running out of
           things to ask, not the learner running out of answers. .03 .04 and
           .08 read "PLB.03 / Working towards Level 1.03" under a performance
           with nothing wrong in it, which is a sentence about a learner. */
        const atTop = r.level && top(ind) && acsfLvlNo(r.level) >= acsfLvlNo(top(ind));
        return { ind: ind, want: top(ind), got: r.level, line: r.line, ghost: ghost,
                 shortfall: !!(atTop && !/^At least /.test(r.line || '')),
                 sub: r.sub || '' };
      });
    });
    out.forEach(r => {
      const t = tally[r.ind] || (tally[r.ind] = { want: r.want, hit: 0, n: 0, lines: {} });
      t.n++;
      if (r.got === r.want) t.hit++;
      t.lines[r.line] = (t.lines[r.line] || 0) + 1;
      r.ghost.forEach(g => bad('reachable: .' + r.ind + ' was awarded ' + r.got +
                               ' with a feature the panel calls not asked: ' + g));
      if (r.shortfall) {
        bad('reachable: .' + r.ind + ' reached the top this app can award but reads "' +
            r.line + '" instead of "At least ...", so the app\'s ceiling is printed ' +
            'as the learner\'s shortfall');
      }
      if (r.shortfall && /Working towards/.test(r.sub)) {
        bad('reachable: .' + r.ind + ' is at the app\'s ceiling but its note still says "' +
            r.sub + '"');
      }
    });
  }
  Object.keys(tally).sort().forEach(ind => {
    const t = tally[ind];
    say('  .' + ind + '  ' + t.hit + '/' + t.n + ' reached ' + (t.want || 'nothing to reach') +
        '   ' + Object.keys(t.lines).join(' | '));
    // Every run, not most of them. .01 used to come out three different ways
    // across four identical perfect runs, which is a verdict about the deal
    // rather than about the learner.
    if (t.want && t.hit < t.n) {
      bad('reachable: .' + ind + ' reached ' + t.want + ' on only ' + t.hit + ' of ' + t.n +
          ' perfect runs (' + Object.keys(t.lines).join(' | ') + ')');
    }
  });
});

check('leaks', 'no question speaks or shows its own answer, and no two options collide', async ctx => {
  const rows = await ctx.page.evaluate(() => {
    soloMode = true;
    const names = [...new Set(Object.keys(GEN_BANKS)
      .concat(BANK_SECTIONS.reduce((a, s) => a.concat(s.banks), [])))];
    const out = [];
    let n = 0;
    names.forEach(function (g) {
      [0, 1, 2].forEach(function (from) {
        let qs = [];
        try {
          qs = isGenBank(g) ? GEN_BANKS[g](14, from) : getQuestions(g, 14);
          // A bank that can be played as tap-the-answer gets its options at
          // round time, so a check that skips this never sees them.
          if (mcAppliesTo(g)) attachMcChoices(qs, g);
        }
        catch (e) { out.push(g + ' [' + from + '] threw ' + e.message); return; }
        (qs || []).forEach(function (q) {
          n++;
          const say = String(q.say || '');
          const ans = String(q.answer == null ? '' : q.answer);
          const nAns = normalize(ans), nSay = normalize(say);
          const asked = String(q.question || '') + ' ' + String(q.label || '');
          // Reading the answer out is the commonest way a question stops
          // measuring anything. Two ways it is not a leak: the speech is only
          // the visible prompt read aloud, so it reveals nothing that is not
          // already on the screen; or the question says the answer is in what
          // you hear, which is the whole task of a listening round. Anything
          // else, a prompt that asks one thing on screen and says another out
          // loud, hands the answer over.
          const onScreen = normalize(String(q.question || '').replace(/<[^>]*>/g, ' '));
          const listening = /you hear|listen/i.test(asked);
          if (nAns && nSay && nSay.indexOf(nAns) >= 0 && nSay !== onScreen && !listening) {
            out.push(g + ': the prompt says "' + say + '" but asks "' +
                     String(q.question || '').replace(/<[^>]*>/g, ' ').trim() +
                     '". The answer ' + ans + ' is only in the audio');
          }
          if (q.choices && q.choices.length) {
            const norm = q.choices.map(c => q.exact ? String(c).trim() : normalize(String(c)));
            const want = q.exact ? ans.trim() : nAns;
            const hits = norm.filter(c => c === want).length;
            // normalize() strips punctuation, so $3.20 and $320 are one option.
            if (hits !== 1) {
              out.push(g + ': ' + hits + ' of [' + q.choices.join(' | ') + '] match answer ' + ans);
            }
            const dup = norm.filter((c, i) => norm.indexOf(c) !== i);
            if (dup.length) out.push(g + ': duplicate options [' + q.choices.join(' | ') + ']');
            /* Every option of an ordering round is the same tiles in a
               different order. Put In Order offered "3 9", "9 3", "I was
               tired on Sunday night." and "She is from Vietnam too.", because
               two tiles have only two orderings and the rest were padded from
               the bank that shares this question's *shape* rather than its
               content. Three options that are not orderings at all point at
               the answer as plainly as any spoken leak. */
            if (q.type === 'unscramble' || q.type === 'gramscramble') {
              const tiles = function (x) {
                return String(x).trim().split(/\s+/).map(w => normalize(w)).sort().join(' ');
              };
              const want = tiles(ans);
              const odd = q.choices.filter(c => tiles(c) !== want);
              if (odd.length) {
                out.push(g + ': ' + odd.length + ' of [' + q.choices.join(' | ') +
                         '] are not orderings of ' + ans);
              }
            }
          }
          if (/🔊|hear|listen/i.test(asked) && !say) {
            out.push(g + ': asks the learner to listen but plays nothing. ' + asked.trim());
          }
        });
        /* The picture identifies the question, not the answer. Safe or Private
           took its icon straight from the answer, 🙂 for safe and 🔒 for private,
           over two options, so the padlock was the answer printed above the
           question. Every rule above reads the speech and the options; none of
           them had ever looked at the icon.

           Where the picture IS the question it identifies the answer too, and
           rightly: a device round shows a keyboard and asks what it is called.
           So the tell is narrower than "the icon predicts the answer". It is a
           round whose written question already carries the item, and whose
           pictures are fewer than its questions and line up one for one with the
           answers it has to give. That is a picture of the answer and nothing
           else. */
        const iconed = (qs || []).filter(q => q.icon);
        if (iconed.length > 3) {
          const icons = new Set(iconed.map(q => String(q.icon)));
          const prompts = new Set(iconed.map(q => String(q.question || '')));
          const answers = new Set(iconed.map(q => normalize(String(q.answer == null ? '' : q.answer))));
          const seen = {};
          let tells = true;
          iconed.forEach(function (q) {
            const k = String(q.icon), a = normalize(String(q.answer == null ? '' : q.answer));
            if (seen[k] === undefined) seen[k] = a; else if (seen[k] !== a) tells = false;
          });
          if (tells && icons.size > 1 && icons.size === answers.size && icons.size < prompts.size) {
            out.push(g + ' [' + from + ']: ' + icons.size + ' pictures over ' + prompts.size +
                     ' questions, one for each of its ' + answers.size +
                     ' answers. The picture is a picture of the answer');
          }
        }
      });
    });
    return { out: [...new Set(out)], n: n };
  });
  say('  ' + rows.n + ' questions read across every bank');
  rows.out.forEach(bad);
});

check('audio', 'Hear it again appears exactly where a round speaks', async ctx => {
  const out = await ctx.page.evaluate(() => {
    soloMode = true;
    const names = [...new Set(Object.keys(GEN_BANKS)
      .concat(BANK_SECTIONS.reduce((a, s) => a.concat(s.banks), [])))];
    const mism = [], per = {};
    let n = 0;
    names.forEach(function (g) {
      [0, 1].forEach(function (from) {
        let qs = [];
        try {
          qs = isGenBank(g) ? GEN_BANKS[g](8, from) : getQuestions(g, 8);
          if (mcAppliesTo(g)) attachMcChoices(qs, g);
        } catch (e) { return; }
        qs.forEach(function (q) {
          n++;
          const speaks = !!speechFor(q);
          currentStudentQ = q;
          showStudentQuestion(q, Date.now());
          const shown = document.getElementById('s-hear-btn').style.display !== 'none';
          per[g] = per[g] || { speaks: 0, shown: 0 };
          if (speaks) per[g].speaks++;
          if (shown) per[g].shown++;
          if (speaks !== shown) {
            mism.push(g + ': ' + (speaks ? 'speaks but shows no button' : 'shows the button but says nothing') +
                      '. ' + String(q.question || q.answer || '').slice(0, 40));
          }
        });
      });
    });
    try { clearInterval(studentTimerInt); } catch (e) {}
    return { mism: [...new Set(mism)], n: n,
             speaking: Object.keys(per).filter(k => per[k].speaks > 0).length };
  });
  say('  ' + out.n + ' questions shown, ' + out.speaking + ' banks speak');
  out.mism.forEach(bad);
});

check('speech', 'a word is still heard after the app has been away', async ctx => {
  // "The pronunciation did not play, even with the volume up, so I could not
  // pick the right option." A phone pauses the speech engine when the page
  // goes into the background and does not reliably start it again; every
  // word after that was accepted and never heard, while the music came back
  // because the audio context is resumed by name. Nothing on the screen said
  // so, on a round whose whole task is to tap the word you just heard.
  //
  // Half of this check is a sweep: cancel() and then speak() was written out
  // fourteen times over, and one copy fixed would have left thirteen live.
  const stray = [];
  ['index.html', 'game.html', 'tracing.html'].forEach(f => {
    const src = fs.readFileSync(path.join(ROOT, f), 'utf8');
    const n = (src.match(/speechSynthesis\.speak\(/g) || []).length;
    if (n) stray.push('speech: ' + f + ' speaks directly ' + n + ' time' + (n === 1 ? '' : 's') +
                      ' instead of through speakUtterance(), so it cannot wake the engine first');
    // The locale belongs to applyVoice, which walks down to whatever English
    // the phone has. A page naming one for itself is a page that can be mute.
    const locale = (src.match(/\.lang\s*=\s*'en-[A-Z]{2}'/g) || []).length;
    if (locale) stray.push('speech: ' + f + ' sets a locale on an utterance ' + locale +
                           ' time' + (locale === 1 ? '' : 's') + ' instead of leaving it to applyVoice()');
    if (!/src="speech\.js"/.test(src)) stray.push('speech: ' + f + ' does not load speech.js');
  });
  // A page that speaks but is not precached cannot speak offline.
  const sw = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
  if (!/\.\/speech\.js/.test(sw)) bad('speech: speech.js is not in the service worker CORE list');
  stray.forEach(bad);

  // The other half is the phone: pause the engine the way a notification
  // does, come back, and see whether the next word and the replay button are
  // heard.
  const page = await ctx.browser.newPage({ viewport: { width: 420, height: 860 } });
  await page.addInitScript(() => {
    // An engine that behaves like a phone's: paused while the page is away,
    // and dropping anything handed to it while it is.
    let paused = false;
    const log = [];
    window.__speech = { log, get paused() { return paused; }, pause() { paused = true; } };
    Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: {
      get speaking() { return false; }, get pending() { return false; },
      get paused() { return paused; },
      // A phone with a voice, because a phone without one is the voices
      // check's business and an empty list now means "wait for the list".
      getVoices() { return [{ name: 'Samantha', lang: 'en-US' }]; },
      speak(u) { log.push({ text: u.text, heard: !paused }); },
      cancel() {}, pause() { paused = true; }, resume() { paused = false; },
      addEventListener() {}, removeEventListener() {}
    } });
    // A plain utterance, so the fake voice above can be assigned to one.
    window.SpeechSynthesisUtterance = function (t) {
      this.text = t; this.lang = ''; this.rate = 1; this.pitch = 1; this.volume = 1; this.voice = null;
      this.addEventListener = function () {};
    };
  });
  await page.goto(ctx.base + '/game.html?mode=solo&game=sightwords', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => typeof ACSF_POOL !== 'undefined', null, { timeout: 15000 });
  const out = await page.evaluate(async () => {
    soloSelectedType = 'sightwords'; soloMode = true; mcMode = true;
    startSoloGame();
    const first = window.__speech.log.length;
    // The phone goes away: a notification, the lock screen, a call.
    window.speechSynthesis.pause();
    Object.defineProperty(document, 'visibilityState', { value: 'hidden', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    Object.defineProperty(document, 'visibilityState', { value: 'visible', configurable: true });
    document.dispatchEvent(new Event('visibilitychange'));
    window.__speech.log.length = 0;
    soloNextQuestion();          // the next word the round deals
    const next = window.__speech.log.slice();
    window.__speech.log.length = 0;
    studentReplay();             // and the learner pressing Hear it again
    const again = window.__speech.log.slice();
    try { clearInterval(studentTimerInt); } catch (e) {}
    return { first: first, next: next, again: again };
  });
  await page.close();
  if (!out.first) bad('speech: the first question of a words game said nothing at all');
  [['the next question', out.next], ['Hear it again', out.again]].forEach(([what, said]) => {
    if (!said.length) bad('speech: ' + what + ' said nothing after the app came back');
    else if (said.some(s => !s.heard)) {
      bad('speech: ' + what + ' ("' + said[0].text + '") was handed to a paused engine after the ' +
          'app came back, so the learner heard nothing');
    }
  });
  say('  3 pages swept for a stray speak(), and a words round played across a background pause');
});

check('voices', 'no Australian voice never means no sound', async ctx => {
  // "If the phone has en-US or en-GB installed but not en-AU, and the code
  // passes lang = 'en-AU' without falling back, the utterance can silently do
  // nothing." It could, in three places: applyVoice asked for a bare en-AU
  // whenever the voice list had not loaded, tracing.html asked for it always,
  // and an === 'en-AU' test did not recognise the en_AU that Android reports.
  const page = await ctx.browser.newPage({ viewport: { width: 420, height: 860 } });
  await page.addInitScript(() => {
    // An engine whose voice list, and whose willingness to use a voice, the
    // test sets: a listed voice with no data behind it is the iOS case where
    // the Australian Siri voice was never downloaded.
    let voices = [], hollow = [], mute = false;
    const said = [];
    window.__eng = {
      said: said,
      set(v, opts) { voices = v; hollow = (opts || {}).hollow || []; mute = !!(opts || {}).mute; },
      arrive(v) { voices = v; try { window.speechSynthesis.dispatchEvent(new Event('voiceschanged')); } catch (e) {} }
    };
    const listeners = {};
    Object.defineProperty(window, 'speechSynthesis', { configurable: true, value: {
      get speaking() { return false; }, get pending() { return false; }, get paused() { return false; },
      getVoices() { return voices; },
      speak(u) {
        said.push({ text: u.text, voice: u.voice ? u.voice.name : null, lang: u.lang });
        const dead = mute || (u.voice && hollow.indexOf(u.voice.name) >= 0);
        if (mute && !u.voice) { return; }                       // nothing at all, ever
        setTimeout(() => {
          if (dead) u._fire('error', { error: 'synthesis-failed' });
          else { u._fire('start', {}); u._fire('end', {}); }
        }, 0);
      },
      cancel() {}, resume() {}, pause() {},
      addEventListener(k, f) { (listeners[k] = listeners[k] || []).push(f); },
      removeEventListener() {},
      dispatchEvent(e) { (listeners[e.type] || []).forEach(f => f(e)); }
    } });
    window.SpeechSynthesisUtterance = function (t) {
      this.text = t; this.lang = ''; this.rate = 1; this.pitch = 1; this.volume = 1; this.voice = null;
      const ls = {};
      this.addEventListener = (k, f) => { (ls[k] = ls[k] || []).push(f); };
      this._fire = (k, d) => { (ls[k] || []).forEach(f => f(d || {})); };
    };
  });
  await page.goto(ctx.base + '/game.html?mode=solo&game=sightwords', { waitUntil: 'domcontentloaded' });
  await page.waitForFunction(() => typeof speakUtterance === 'function', null, { timeout: 15000 });

  const AU = { name: 'Karen', lang: 'en-AU' }, AU_ = { name: 'Karen', lang: 'en_AU' };
  const GB = { name: 'Daniel', lang: 'en-GB' }, US = { name: 'Samantha', lang: 'en-US' };
  const IN = { name: 'Veena', lang: 'en-IN' }, FA = { name: 'Dariush', lang: 'fa-IR' };

  // Each case: the voice list the phone has, and the voice the learner should
  // end up hearing. The last field is what used to happen instead.
  const cases = [
    { what: 'only American English', list: [US, FA],      want: 'en-US' },
    { what: 'British and American',  list: [US, GB, FA],  want: 'en-GB' },
    { what: 'Australian as en_AU',   list: [US, AU_],     want: 'en_AU' },
    { what: 'Australian present',    list: [US, GB, AU],  want: 'en-AU' },
    { what: 'Indian English only',   list: [IN, FA],      want: 'en-IN' },
    { what: 'no English at all',     list: [FA],          want: 'en'    },
    { what: 'a hollow Australian voice', list: [AU, GB, US], hollow: ['Karen'], want: 'en-GB' }
  ];
  for (const c of cases) {
    const heard = await page.evaluate(async (c) => {
      window.__eng.set(c.list, { hollow: c.hollow || [] });
      window.__eng.said.length = 0;
      workingVoice = null;                       // each case is a fresh device
      const u = new SpeechSynthesisUtterance('cat');
      applyVoice(u);
      await new Promise(r => { u.onend = r; u.onerror = r; speakUtterance(u); setTimeout(r, 3000); });
      const said = window.__eng.said;
      return said.length ? said[said.length - 1].lang : null;
    }, c);
    if (heard !== c.want) {
      bad('voices: with ' + c.what + ' the learner should hear ' + c.want +
          ' but the utterance went out as ' + heard);
    }
  }

  // The list that has not loaded yet. This is the one that reached learners:
  // every call site asks while getVoices() is still empty.
  const late = await page.evaluate(async () => {
    window.__eng.set([], {});
    window.__eng.said.length = 0;
    workingVoice = null;
    const u = new SpeechSynthesisUtterance('cat');
    applyVoice(u);                                    // nothing to pick yet
    speakUtterance(u);
    await new Promise(r => setTimeout(r, 120));
    const spokeEarly = window.__eng.said.slice();
    window.__eng.arrive([{ name: 'Samantha', lang: 'en-US' }]);
    await new Promise(r => setTimeout(r, 200));
    return { early: spokeEarly, all: window.__eng.said.slice() };
  });
  if (late.early.length) {
    bad('voices: spoke as ' + late.early[0].lang + ' before the phone had loaded its voice list');
  }
  if (!late.all.length || late.all[late.all.length - 1].lang !== 'en-US') {
    bad('voices: a list that arrived late was not used; the word went out as ' +
        (late.all.length ? late.all[late.all.length - 1].lang : 'nothing'));
  }

  // A list that never arrives must still ask for English, not for a locale
  // this phone may not have.
  const never = await page.evaluate(async () => {
    window.__eng.set([], {});
    window.__eng.said.length = 0;
    workingVoice = null;
    const u = new SpeechSynthesisUtterance('cat');
    applyVoice(u);
    await new Promise(r => { u.onend = r; u.onerror = r; speakUtterance(u); setTimeout(r, 1200); });
    return window.__eng.said.slice();
  });
  if (!never.length) bad('voices: with no voice list at all, nothing was spoken');
  else if (never[never.length - 1].lang !== 'en') {
    bad('voices: with no voice list at all the word went out as ' +
        never[never.length - 1].lang + ', which a phone without that locale will not say');
  }

  // And the verdict the rest of the app reads: false while anything is heard,
  // true only when every rung has been tried and none of them made a sound.
  const silent = await page.evaluate(async () => {
    window.__eng.set([{ name: 'Samantha', lang: 'en-US' }], {});
    workingVoice = null;
    const ok = new SpeechSynthesisUtterance('cat');
    applyVoice(ok);
    await new Promise(r => { ok.onend = r; ok.onerror = r; speakUtterance(ok); setTimeout(r, 1500); });
    const afterGood = speechIsSilent();
    window.__eng.set([{ name: 'Samantha', lang: 'en-US' }], { hollow: ['Samantha'], mute: true });
    workingVoice = null;
    const bad2 = new SpeechSynthesisUtterance('cat');
    applyVoice(bad2);
    await new Promise(r => { bad2.onend = r; bad2.onerror = r; speakUtterance(bad2); setTimeout(r, 3000); });
    return { afterGood: afterGood, afterBad: speechIsSilent() };
  });
  if (silent.afterGood) bad('voices: a phone that spoke was recorded as having no voice');
  if (!silent.afterBad) bad('voices: a phone where every rung failed was not recorded as silent');

  await page.close();
  say('  ' + cases.length + ' voice sets, a list that arrives late, one that never does');
});

check('repeats', 'no bank repeats inside a run, and the launch count is a real count', async ctx => {
  const rows = await ctx.page.evaluate(() => {
    return Object.keys(GEN_BANKS).map(function (g) {
      resetGenSeen();
      const ten = getQuestions(g, 10), tk = new Set(ten.map(qKey));
      resetGenSeen();
      const twenty = getQuestions(g, 20), wk = new Set(twenty.map(qKey));
      return {
        g: g, got10: ten.length, dup10: ten.length - tk.size,
        got20: twenty.length, dup20: twenty.length - wk.size,
        distinct: genDistinctCount(g), line: countLine(countFor(g, 10))
      };
    });
  });
  const worst = rows.filter(r => r.dup10 || r.dup20);
  say('  ' + rows.length + ' generated banks dealt at 10 and at 20');
  worst.forEach(r => bad('repeats: ' + r.g + ' repeats ' + r.dup10 + ' of 10 and ' +
                         r.dup20 + ' of 20 (' + r.distinct + ' distinct questions exist)'));
  rows.forEach(r => {
    // The launch screen said "12 available" because 12 was written there as a
    // literal. A count that is not measured is a promise the bank cannot keep.
    const claimed = (String(r.line).match(/(\d+)/) || [])[1];
    if (claimed && Number(claimed) > r.distinct) {
      bad('repeats: ' + r.g + ' promises "' + r.line + '" but only ' + r.distinct + ' exist');
    }
    // And the other way: Forms said "4 available, 10 will be used" over a game
    // that dealt ten different questions, because only round 0 was counted.
    const dealt = r.got10 - r.dup10;
    if (claimed && Number(claimed) < dealt) {
      bad('repeats: ' + r.g + ' says "' + r.line + '" but one game deals ' + dealt +
          ' different questions');
    }
  });

  /* "In one game the same person's ID card came up twice in a row." Forms
     walked its people with the round number, so a game alternating form and
     card only reached half of them, and the rounds left over were cards picked
     at random. A ten question game has room for every person once each way. */
  const forms = await ctx.page.evaluate(() => {
    const who = q => q.type === 'form'
      ? 'form ' + q.question.replace('Fill in the form for ', '')
      : 'card ' + ((q.icon.match(/<div>([A-Z ]+)<\/div>/) || [])[1]);
    const out = { running: [], twice: [] };
    for (let k = 0; k < 200; k++) {
      resetGenSeen();
      const w = getQuestions('forms', 10).map(who);
      for (let i = 1; i < w.length; i++) {
        if (w[i] === w[i - 1] && out.running.length < 3) out.running.push(w.join(', '));
      }
      if (new Set(w).size < w.length && out.twice.length < 3) out.twice.push(w.join(', '));
    }
    return out;
  });
  forms.running.forEach(g => bad('repeats: forms dealt the same person twice running: ' + g));
  forms.twice.forEach(g => bad('repeats: forms dealt one person\'s form or card twice in ten: ' + g));
});

check('rounds', 'a step deals the round it names, however many you ask for', async ctx => {
  /* "Why did I get five copy a word questions?" was a step's claims disagreeing
     with what its round showed. This is the same disagreement one level down, and
     it hid for as long as it did because every other check deals a pool step eight
     or twenty questions at a time while a run deals it one.

     Devices chose between naming a device and saying what it is for on `i%2`, the
     draw index. Ask for twelve and you see both; ask for one and `i` is 0 and you
     see naming, every single time. The step that carries the two "understands the
     purpose" features dealt the naming round on every run in production, and the
     staircase marked both features shown off the answer.

     So: deal each step the way a run deals it, and the way a game deals it, and
     compare. A round the step deals often when asked for many and never once when
     asked for one is a round chosen by the draw index. The share is what keeps a
     bank of a hundred prices out of it: each sum or amount is a few percent of the
     draw, while a round kind is a third or a half of it. */
  const SHARE = 0.15;      // below this it is content varying, not a round kind
  const DRAWS = 40;
  const out = await ctx.page.evaluate(([share, draws]) => {
    const bad = [];
    /* What a round IS, rather than what this draw of it says: its answer shape,
       the label above it, and the opening of the question. The prices and sums
       that vary inside one round stay inside one key that way. */
    const key = q => (q.type || 'mc') + ' | ' + (q.label || '') + ' | ' +
      String(q.question || '').replace(/<[^>]*>/g, ' ').trim().split(/\s+/).slice(0, 4).join(' ');
    ACSF_POOL.forEach(function (st) {
      const one = {}, many = {};
      let total = 0;
      for (let i = 0; i < draws; i++) {
        // Dealt fresh each time: the no-repeat memory is what let the odd purpose
        // question through now and then, which is the sort of luck that turns a
        // broken step into a flaky one instead of a failing one.
        resetGenSeen();
        try { testQuestions(st, 1).forEach(q => { one[key(q)] = 1; }); } catch (e) { return; }
      }
      for (let i = 0; i < 4; i++) {
        resetGenSeen();
        try {
          testQuestions(st, 20).forEach(q => { many[key(q)] = (many[key(q)] || 0) + 1; total++; });
        } catch (e) { return; }
      }
      if (!total) return;
      Object.keys(many).forEach(function (k) {
        if (one[k] || many[k] / total < share) return;
        bad.push(acsfStepKey(st) + ' deals "' + k.split(' | ').pop() + '" as ' +
                 Math.round(many[k] / total * 100) + '% of a long draw and never once ' +
                 'in ' + draws + ' single draws');
      });
    });
    return { bad: bad, pool: ACSF_POOL.length };
  }, [SHARE, DRAWS]);
  say('  ' + out.pool + ' pool steps dealt ' + DRAWS + ' times one at a time and four times twenty at a time');
  out.bad.forEach(x => bad('rounds: ' + x));
});

check('picker', 'a game chosen from the picker deals every round its bank has', async ctx => {
  /* "I checked Safe or Private. It was all just type this code."

     `rounds` asks whether a pool step deals the round it names. This is the
     other caller: the picker, which names no round at all. `getQuestions`
     passes `from` on as undefined for exactly that reason, and says so in its
     comment: round 0 and "no round asked for" are not the same request. Three
     banks had not been told: they read `from||0` or `if(from)`, so undefined
     collapsed onto round 0 and the other half of the game was unreachable
     outside the level check. Safe or Private dealt the code and never the
     judgement it is named after, Copy It dealt a word and never a name or a
     number, and Where Is It offered up and down when its own blurb promises
     left, right, in front and behind.

     So: deal each bank the way the picker deals it, deal it again at every
     `from` the level check names for it, and compare the round kinds. A kind
     the bank will deal when asked and never deals when not asked for is a
     round the picker cannot reach. */
  const FLOOR = 0.05;    // below this share it is content varying, not a round
  const DRAWS = 6, N = 40;
  const out = await ctx.page.evaluate(([floor, draws, n]) => {
    soloMode = true;
    const bad = [], seen = [];
    /* The same idea of a round as `rounds` uses, with digits taken out so one
       round's prices, sums and dates stay inside one key instead of becoming a
       round apiece. */
    const key = q => (q.type || 'mc') + ' | ' + (q.label || '') + ' | ' +
      String(q.question || '').replace(/<[^>]*>/g, ' ').replace(/\d+/g, '#')
        .trim().split(/\s+/).slice(0, 4).join(' ');
    const draw = fn => {
      const hits = {};
      let total = 0;
      for (let i = 0; i < draws; i++) {
        // Fresh each time: the no-repeat memory would otherwise hide a round
        // behind the luck of the dedupe rather than fail on it.
        resetGenSeen();
        let got = [];
        try { got = fn() || []; } catch (e) { return null; }
        got.forEach(q => { hits[key(q)] = (hits[key(q)] || 0) + 1; total++; });
      }
      return total ? { hits: hits, total: total } : null;
    };
    // Every bank the picker offers a tab for, which is where a learner meets it.
    const tabs = [...new Set([...document.querySelectorAll('.q-type-tab[data-type]')]
      .map(b => b.dataset.type).filter(isGenBank))];
    tabs.forEach(function (g) {
      const picked = draw(() => getQuestions(g, n));
      if (!picked) return;
      // The rounds the app itself asks this bank for, by name.
      const froms = [...new Set(ACSF_POOL.concat(TEST_LADDERS ? Object.keys(TEST_LADDERS)
        .reduce((a, k) => a.concat(TEST_LADDERS[k]), []) : [])
        .filter(s => s.type === g).map(s => s.from || 0))];
      if (!froms.length) return;
      seen.push(g + ' (' + froms.length + ')');
      froms.forEach(function (f) {
        const named = draw(() => GEN_BANKS[g](n, f));
        if (!named) return;
        Object.keys(named.hits).forEach(function (k) {
          if (picked.hits[k] || named.hits[k] / named.total < floor) return;
          bad.push(g + ' at from ' + f + ' deals "' + k.split(' | ').pop() +
                   '" as ' + Math.round(named.hits[k] / named.total * 100) +
                   '% of its draw, and the picker never deals it at all');
        });
      });
    });
    return { bad: bad, seen: seen };
  }, [FLOOR, DRAWS, N]);
  say('  ' + out.seen.length + ' generated banks on the picker, each dealt ' +
      DRAWS + ' x ' + N + ' the picker\'s way and at every round the app names');
  out.bad.forEach(x => bad('picker: ' + x));
});

check('oddone', 'the odd one out is clearly odd', async ctx => {
  // "I get coffee, bag, pen and bus. The answer is bus because it's transport,
  // but it could be coffee too because it's food and the others are things."
  //
  // Whether a category is clearly nameable is a judgement no script can make:
  // "household" and "toys" read as categories but behave as catch-alls, and
  // almost anything can be argued into them. So this check does the two
  // computable parts and then makes the judgement part impossible to skip:
  // adding a category fails here until someone has thought about every
  // pairing it creates and recorded the decision below.
  const REVIEWED = ['animals', 'fruit', 'transport', 'clothes', 'body',
                    'food', 'weather', 'colors', 'numbers', 'actions'];
  const out = await ctx.page.evaluate(reviewed => {
    const bad = [];
    const names = Object.keys(ODD_GROUPS);
    names.filter(n => reviewed.indexOf(n) < 0).forEach(n => {
      bad.push('the category "' + n + '" has not been through a pairing review. ' +
               'check it against every other category, then add it to REVIEWED in this check');
    });
    reviewed.filter(n => names.indexOf(n) < 0).forEach(n => {
      bad.push('the category "' + n + '" is reviewed here but no longer exists');
    });
    // Two categories that share a word can put the same word on both sides.
    names.forEach(function (a, i) {
      names.slice(i + 1).forEach(function (b) {
        if (oddClashes(a, b)) return;
        const shared = ODD_GROUPS[a].filter(w => ODD_GROUPS[b].indexOf(w) >= 0);
        if (shared.length) {
          bad.push(a + ' and ' + b + ' both contain ' + shared.join(', ') +
                   ' but are not declared a conflict');
        }
      });
    });
    const qs = genOddOneOut(80);
    const pairs = {};
    qs.forEach(function (q) {
      pairs[q.group + ' + ' + q.oddGroup] = 1;
      if (oddClashes(q.group, q.oddGroup)) {
        bad.push('a round paired ' + q.group + ' with ' + q.oddGroup + ', which are declared to clash');
      }
      if (ODD_GROUPS[q.group].indexOf(q.answer) >= 0) {
        bad.push('the odd word is also in the group: ' + q.answer + ' in ' + q.group);
      }
      const same = q.choices.filter(c => c !== q.answer);
      if (same.some(w => ODD_GROUPS[q.group].indexOf(w) < 0)) {
        bad.push('a word that should belong is not in ' + q.group + ': ' + same.join('/'));
      }
      const es = q.choices.map(c => emo(c));
      if (new Set(es).size !== es.length) {
        bad.push('two options show the same picture: ' + q.choices.join('/'));
      }
    });
    return { n: qs.length, bad: [...new Set(bad)], pairs: Object.keys(pairs).length,
             cats: names.length };
  }, REVIEWED);
  say('  ' + out.cats + ' categories, ' + out.n + ' rounds across ' + out.pairs + ' pairings');
  out.bad.forEach(x => bad('oddone: ' + x));
});

check('signs', 'every sign is the Australian form, wordless, and precached', async ctx => {
  // "Some of the signs in level check and the game are different from
  // Australian signs and may be interpreted in different ways. They can be
  // especially challenging for pre learners who do not work on them."
  //
  // Three of the eleven drawings ran the prohibition band from lower left to
  // upper right. ISO 7010 and AS 1319 run it the other way, and it was wrong
  // in all three, because the line was written out once per file: rule 20 in
  // its usual shape. No Parking drew its P as a <text> element, so the sign
  // changed shape on any device without Arial.
  //
  // The wordless line is the bank's own rule, from the comment above SIGNS:
  // "a sign that says EXIT tests nothing, but a green running figure asks the
  // learner to read the meaning." A drawing carrying its own answer in letters
  // is answered by matching two strings, which is a different task from
  // reading the sign, and a different task again for a learner who has letters
  // than for one who has none. The photo this set was redrawn from had "Bus
  // Stop" written across the bus stop flag, which is why the line is here.
  // The options are the other half of the report, and no script can judge
  // them: whether "Chemist" is a fair reading of a green cross is a fact about
  // Australia, not about the file. Five of them were readings of their own
  // picture, so a learner who read the sign correctly was marked wrong. A green
  // cross is what Australian pharmacies put on the shopfront; a red disc says
  // stop; a figure going over backwards says no running; a running figure says
  // do not run; and a vehicle drawn front on has a windscreen and lights
  // whether it runs on a road or on rails.
  //
  // So this does what `oddone` does with its categories: it makes the judgement
  // impossible to skip. Changing an option, or adding a sign, fails here until
  // somebody has looked at the drawing again and written the new set down.
  const REVIEWED = {
    'no-smoking':  ['No cooking', 'No matches', 'No smoking', 'Smoking area'],
    'no-parking':  ['Bus parking', 'No parking', 'Parking here', 'Pay to park'],
    'no-entry':    ['Come in', 'Do not enter', 'One way', 'Push the door'],
    'wet-floor':   ['Clean the floor', 'Mind the step', 'Swimming pool', 'Wet floor'],
    'danger':      ['Danger', 'Information', 'Question', 'Turn left'],
    'first-aid':   ['Add here', 'First aid', 'Hospital car park', 'Staff only'],
    'exit':        ['Entry only', 'Exit this way', 'Fire alarm', 'Sports room'],
    'toilets':     ['Changing room', 'Family room', 'Toilets', 'Waiting room'],
    'wheelchair':  ['Bicycle parking', 'Hospital', 'No wheelchairs', 'Wheelchair access'],
    'no-food':     ['Free lunch', 'No food or drink', 'Restaurant', 'Wash your hands'],
    'bus-stop':    ['Bus stop', 'Car park', 'No buses', 'Taxi rank'],
  };

  const signs = await ctx.page.evaluate(() =>
    SIGNS.map(s => ({ icon: s.icon, answer: s.answer, alts: s.alts })));
  const dir = path.join(ROOT, 'icons');
  const files = fs.readdirSync(dir).filter(f => /^sign-.+\.svg$/.test(f));
  const sw = fs.readFileSync(path.join(ROOT, 'sw.js'), 'utf8');
  let bands = 0;

  signs.forEach(function (s) {
    const name = 'sign-' + s.icon + '.svg';
    const file = path.join(dir, name);
    if (!fs.existsSync(file)) {
      bad('signs: ' + s.answer + ' has no drawing at icons/' + name);
      return;
    }
    // Comments carry the reasoning, including the words this check forbids on
    // the face of a sign, so they come out before anything is read.
    const body = fs.readFileSync(file, 'utf8').replace(/<!--[\s\S]*?-->/g, '');

    const offered = [s.answer].concat(s.alts).sort().join(' / ');
    if (!REVIEWED[s.icon]) {
      bad('signs: ' + s.icon + ' has not been through an options review. Look at the ' +
          'drawing and ask of every option whether it is a fair reading of that picture ' +
          'in Australia, then write the set into REVIEWED in this check');
    } else if (REVIEWED[s.icon].join(' / ') !== offered) {
      bad('signs: the options on ' + s.icon + ' have changed since they were reviewed.\n' +
          '      reviewed: ' + REVIEWED[s.icon].join(' / ') + '\n' +
          '      now:      ' + offered + '\n' +
          '      Look at the drawing again: an option that is also a correct reading of ' +
          'that picture marks a learner wrong for reading the sign right');
    }

    if (/<text[\s>]|<tspan[\s>]/.test(body)) {
      bad('signs: ' + name + ' draws with a <text> element. Draw it as a path: ' +
          'on a device without that font the shape of the sign changes');
    }
    const shown = (body.match(/>[^<>]+</g) || []).join(' ').toLowerCase();
    [s.answer].concat(s.alts).forEach(function (w) {
      if (shown.indexOf(w.toLowerCase()) >= 0) {
        bad('signs: ' + name + ' has "' + w + '" written on it, which is one of its own ' +
            'options. A sign carrying its answer in words is answered by matching ' +
            'letter shapes, not by reading the sign');
      }
    });

    (body.match(/<line[^>]*>/g) || []).forEach(function (ln) {
      const num = a => Number((ln.match(new RegExp(a + '="([-\\d.]+)"')) || [])[1]);
      const x1 = num('x1'), y1 = num('y1'), x2 = num('x2'), y2 = num('y2');
      if (![x1, y1, x2, y2].every(Number.isFinite)) return;
      // Short or axis-aligned lines are detail, not the band.
      if (Math.abs(x2 - x1) < 8 || Math.abs(y2 - y1) < 8) return;
      bands++;
      if ((x2 - x1) * (y2 - y1) <= 0) {
        bad('signs: the band on ' + name + ' runs lower left to upper right. ' +
            'ISO 7010 and AS 1319 run it upper left to lower right, which is the way ' +
            'it appears on the street');
      }
    });

    if (sw.indexOf('./icons/' + name) < 0) {
      bad('signs: icons/' + name + ' is not in the sw.js precache list, so a learner ' +
          'who opens the game offline gets a question with no picture');
    }
  });

  Object.keys(REVIEWED).filter(k => !signs.some(s => s.icon === k)).forEach(function (k) {
    bad('signs: ' + k + ' is reviewed in this check but is no longer in SIGNS');
  });

  const used = signs.map(s => 'sign-' + s.icon + '.svg');
  files.filter(f => used.indexOf(f) < 0).forEach(function (f) {
    bad('signs: icons/' + f + ' is not used by any sign in SIGNS');
  });
  say('  ' + signs.length + ' signs, ' + files.length + ' drawings, ' + bands + ' prohibition bands');
});

check('propernouns', 'a name keeps its capital in the answer and in the hint', async ctx => {
  // "Months need a capital first letter. Both hint and correct answer should
  // be fixed."
  //
  // Days had already been fixed for exactly this and months were missed, on
  // the very next line, because the decision was written out once per bank.
  // A round that shows "November" and marks "november" makes writing the
  // capital a near miss and leaving it off full marks, which is backwards.
  // The hint is the same fault one step further on: it reveals the first
  // parts of the answer, and the phoneme tiles it builds them from are all
  // lowercase, so it printed "n" over a word the round was teaching as
  // "November".
  const out = await ctx.page.evaluate(() => {
    buildBank();
    const bad = [];
    let n = 0;
    Object.keys(questionBank).forEach(function (g) {
      (questionBank[g] || []).forEach(function (q) {
        if (!q || q.type !== 'word' || !q.word) return;
        n++;
        const word = String(q.word);
        const ans = String(q.answer === null || q.answer === undefined ? '' : q.answer);
        if (spellLetterForm(word) !== spellLetterForm(ans)) {
          bad.push(g + ': shows "' + word + '" but the answer is "' + ans + '"');
          return;
        }
        // Only words that carry a capital are in question. A common noun is
        // spelled lowercase and lowercase is what it should mark.
        if (word !== word.toLowerCase() && ans !== word) {
          bad.push(g + ': shows "' + word + '" but marks "' + ans +
                   '", so writing the capital is scored as a near miss');
        }
        const revealed = hintParts({ answer: ans }).join('');
        if (revealed !== ans) {
          bad.push(g + ': the hint for "' + ans + '" spells it "' + revealed + '"');
        }
      });
    });
    return { bad: [...new Set(bad)], n: n };
  });
  say('  ' + out.n + ' spelling words checked');
  out.bad.forEach(x => bad('propernouns: ' + x));
});

check('models', 'an example would score full marks under its own round\'s rule', async ctx => {
  // "The sentence needs correct capitalization and punctuation. Two full
  // stops, and two capital letters in each sentence are needed."
  //
  // Tightening a rule is how a round starts showing an Example that its own
  // marking calls partly correct. Four of the six Write Two Sentences models
  // carry one capital in a sentence ("I work in a shop. I start at nine."),
  // so a blanket two-capital rule would have done exactly that. The rule
  // belongs to the model whose ask names a name and a country, and this is
  // what keeps the ask, the example and the marking in step.
  const out = await ctx.page.evaluate(() => {
    const bad = [];
    SENTENCE_MODELS.forEach(function (m, i) {
      const q = GEN_BANKS['modelsentence'](1, i)[0];
      // The example must be well formed by the rule its own round applies:
      // marked against a different example, so the copy test does not fire,
      // it is just a learner's two sentences and should score full marks.
      const other = SENTENCE_MODELS[(i + 1) % SENTENCE_MODELS.length].model;
      const tier = typeinTier(Object.assign({}, q, { answer: other }), m.model);
      if (tier !== 'correct') {
        bad.push('"' + m.model + '" is shown as the Example but its own round marks it ' + tier);
      }
      // "Some may just copy." Handing the example back is not adapting it.
      if (typeinTier(q, m.model) === 'correct') {
        bad.push('"' + m.model + '" scores full marks when copied straight back');
      }
      if (typeinTier(q, m.model.toUpperCase()) === 'correct' ||
          typeinTier(q, m.model.replace(/\s+/g, '  ')) === 'correct') {
        bad.push('"' + m.model + '" scores full marks when copied back with the case or spacing changed');
      }
      if (String(q.icon || '').indexOf('Example') < 0) {
        bad.push('"' + m.model + '" is shown with no Example label over it');
      }
      // A round may only demand the capital a proper noun takes when it has
      // told the learner that is what it wants.
      if ((q.capsEach || 1) > 1 && !/name and country/i.test(q.question)) {
        bad.push('"' + q.question + '" demands ' + q.capsEach +
                 ' capitals a sentence without naming what the second is for');
      }
    });
    ACSF_POOL.filter(s => s.type === 'modelsentence').forEach(function (s) {
      if (s.from === undefined || s.from === null) {
        bad.push('the modelsentence pool step names no model, so the level check ' +
                 'gets whichever one index 0 happens to be');
      }
    });
    return { bad: [...new Set(bad)], n: SENTENCE_MODELS.length };
  });
  say('  ' + out.n + ' examples checked against their own marking');
  out.bad.forEach(x => bad('models: ' + x));
});

check('register', 'the level check stays at the register it is for', async ctx => {
  // Three rules. Two from one report: "questions chosen from elementary
  // phonics may have words that are too difficult for a pre-learner", and
  // "a listening or writing test with a sentence gap to type into may be
  // harder than PLA or PLB requires". The third from another asking whether
  // two digit deduction questions are needed for PLB numeracy.
  //
  // Length is a bad proxy here and the numbers say so: the pool's longest word
  // is "wheelchairs" on a street sign, which a PLA learner is genuinely
  // expected to recognise, while the elementary bank's longest is the shorter
  // "generation" inside "The nation ___ a new station for the next
  // generation". What separates them is not size, it is what the learner has
  // to do. So the rules are about source and task, not word counts.
  const out = await ctx.page.evaluate(() => {
    const bad = [];
    // Every answer a step can deal, drawn wide enough to see the whole list.
    const poolWords = function (st) {
      let qs = [];
      try { qs = testQuestions(st, 60); } catch (e) { return []; }
      return [...new Set(qs.map(q => String(q.answer || '').toLowerCase()))];
    };
    // 1. Nothing in the pool comes from the elementary banks. They are written
    //    to exercise longer words; a pre-level learner is not assessed by
    //    them, they are defeated by them. Level 1 evidence bought at that
    //    price is not worth having.
    const ELEMENTARY = ['elementary', 'wp2:gap', 'wp2:word', 'wp2:build'];
    ACSF_POOL.forEach(function (st) {
      if (ELEMENTARY.indexOf(st.type) >= 0) {
        bad.push(acsfStepKey(st) + ' draws from the elementary bank ' + st.type);
      }
    });
    // 2. A gap in a sentence may be tapped from options, never typed. Reading
    //    a sentence well enough to choose the missing word is a pre-level
    //    task; producing it from nothing is not.
    const gaps = [];
    // Options are attached when a round deals the step, not when the bank
    // makes the question, so a check that reads testQuestions() alone sees
    // every mc step as typed. Deal it the way testStartRound does.
    ACSF_POOL.forEach(function (st) {
      let qs = [];
      try { qs = testQuestions(st, 6); if (st.mc) attachMcChoices(qs, st.type); }
      catch (e) { return; }
      qs.forEach(function (q) {
        const isGap = !!q.blank ||
                      /_{2,}/.test(String(q.question || '') + String(q.display || ''));
        // Dragging given tiles into order is assembling, not producing: the
        // words are all on the screen. Typing is producing from nothing.
        const tiles = ['unscramble', 'gramscramble', 'phbuild'].indexOf(q.type) >= 0;
        const typed = !tiles && !(q.choices && q.choices.length);
        if (isGap && typed) gaps.push(acsfStepKey(st));
      });
    });
    [...new Set(gaps)].forEach(k => bad.push(k + ' asks the learner to type a word into a sentence gap'));
    // 3. Nothing in the pool asks the learner to subtract. "Sometimes two
    //    digit deduction questions are used. Is this needed for PLB?" It is
    //    not: across all twenty key performance features of .09 .10 and .11
    //    at both stages, the only arithmetic named is adding, and even that
    //    is held to totals of 100 with no carrying. Shop's change round was
    //    in the pool, so a learner who could recognise every note and coin
    //    still had to take $16.50 off $50 to show it.
    const sums = [];
    ACSF_POOL.forEach(function (st) {
      let qs = [];
      try { qs = testQuestions(st, 6); } catch (e) { return; }
      qs.forEach(function (q) {
        const text = String(q.question || '') + ' ' + String(q.say || '');
        if (q.mode === 'change' || /\d\s*(-|\u2212|minus|take away|less than)\s*\d/i.test(text)) {
          sums.push(acsfStepKey(st));
        }
      });
    });
    [...new Set(sums)].forEach(k => bad.push(k + ' asks the learner to subtract'));
    /* 4. A step serving a Stage A feature deals only what that feature names.
          Every one of these was a question credited to a stage above the one
          it belonged to: "6 dollars and 50 cents" against "whole dollar
          monetary amounts up to $10", a price of $10.50 against the same
          words, "behind" against a feature whose own example is "up, down",
          "3:45" against "digital time in whole hours", "necklace" against "a
          very limited number of extremely familiar words", and "Do you work?"
          against "recognises frequently used question words, e.g. who, what".
          A stage is not a rough band. It is a list of what may be asked. */
    const over = [];
    ACSF_POOL.forEach(function (st) {
      /* Read against the features doing the claiming, not against every step
         that happens to show a number. Which Comes First deals the sentence
         "I have lunch at 12:30." and its feature is "Follows print from left
         to right and top to bottom": the clock in it is not what the learner
         is being asked about, and flagging it would be the check inventing a
         rule the framework never wrote.
           Both stages, not just Stage A. "Digital time in whole hours" is a
         Stage B feature, and the quarter hours were being credited to it. */
      const claims = acsfClaimsFor(st);
      /* Money at Stage A only. Every Stage A money feature says "whole dollar"
         in its own words, three times over, and that is what was being broken.
         Stage B is where cents belong and its features say so: "Monetary
         amounts up to $100, e.g. 50c, $24.50", "= $25.20". */
      const money = claims.some(c => c[1] === 'PLA' && /whole dollar/.test(c[2].toLowerCase()));
      // Time at any stage, because the feature itself names the limit and it
      // happens to sit at Stage B: "Digital time in whole hours".
      const time = claims.some(c => /whole hours/.test(c[2].toLowerCase()));
      if (!money && !time) return;
      let qs = [];
      try { qs = testQuestions(st, 10); if (st.mc) attachMcChoices(qs, st.type); }
      catch (e) { return; }
      const k = acsfStepKey(st);
      qs.forEach(function (q) {
        const said = String(q.say || '');
        const face = [q.answer].concat(q.choices || []).join(' ');
        // "$6.50" and "50c" are the same fault wearing different clothes, and
        // reading only for a decimal point let Put In Order deal 5c, 10c and
        // 50c against "whole dollar notes and coins up to $10".
        const spoken = /\bcents?\b/i.test(said);
        const shown = /\d+\.(?!00\b)\d\d/.test(face) || /\b\d{1,2}c\b/.test(face);
        if (money && (spoken || shown)) {
          over.push(k + ' deals an amount with cents: ' + (spoken ? said : face).slice(0, 40));
        }
        if (time && /\b\d{1,2}:(?!00\b)\d\d/.test(face)) {
          over.push(k + ' deals a time that is not a whole hour: ' + face.slice(0, 40));
        }
      });
    });
    // The word lists, where the fault is what the bank holds and not the draw.
    ACSF_POOL.forEach(function (st) {
      if (st.type === 'position' && !st.from) {
        poolWords(st).forEach(function (w) {
          if (w !== 'up' && w !== 'down') {
            over.push(acsfStepKey(st) + ' deals the position word "' + w + '"');
          }
        });
      }
      /* The level check does not dictate words. Three word lists were tried
         and each was reported too hard; the fault was the task, not the list.
         Hearing a word and typing it with nothing on the screen asks for more
         than PLB.06 "Writes a very limited number of extremely familiar
         words", and it is not how a pre-level PTA asks for it. */
      if (st.type === 'spelling') {
        over.push(acsfStepKey(st) + ' dictates words, which is harder than the feature it claims');
      }
      if (st.type === 'questionwords') {
        poolWords(st).forEach(function (w) {
          if (WH_WORDS.indexOf(w) < 0) {
            over.push(acsfStepKey(st) + ' asks for "' + w + '", which is not a question word');
          }
        });
      }
      /* A Stage A listening feature that names single words is answered in a
         word or two. Greetings credited "Understands basic one word greetings"
         off "How old are you?" answered by "I am forty years old." among three
         other sentences, and the Initial EAL unit behind that feature is
         "Responds to one word greetings and leave taking". */
      const claims = acsfClaimsFor(st);
      const single = claims.some(c => c[0] === '08' && c[1] === 'PLA' &&
                                      /single words|one word/i.test(c[2]));
      /* And the Stage A sign feature, "Begins to recognise common signs,
         supported by visuals, e.g. stop, go", is asked with other signs as the
         wrong options. The close phrases every sign carries ("No cooking"
         beside "No smoking") are the Stage B feature, linking phrases,
         pictures and signs. */
      const signA = claims.some(c => c[1] === 'PLA' && /recognise common signs/i.test(c[2]));
      /* A Stage A feature that says "Copies" is shown by copying: the model is
         on the screen. Write the Number dictated "three" and "10 dollars" at
         Stage A against "Copies numbers of one or two digits" and "Copies:
         ... whole dollar monetary amounts up to $10", and the PTA asks the
         same thing as "Copy $5" with the $5 on the page. A picture carries the
         model too: a note drawn with 5 on it is copied from. */
      const copies = claims.some(c => c[1] === 'PLA' && /^Copies/.test(c[2]));
      if (copies) {
        let cq = [];
        try { cq = testQuestions(st, 30); } catch (e) { cq = []; }
        cq.forEach(function (q) {
          if (q.choices && q.choices.length) return;
          const ic = String(q.icon || '');
          const text = ic.replace(/<[^>]*>/g, ' ').trim();
          const shown = /<img|<svg/i.test(ic) ||
            (text && (q.money ? (moneyCents(text) || {}).cents === (moneyCents(String(q.answer)) || {}).cents
                              : normalize(text).indexOf(normalize(String(q.answer))) >= 0));
          if (!shown) {
            over.push(acsfStepKey(st) + ' claims a Stage A "Copies" feature and puts nothing ' +
                      'on the screen to copy: "' + String(q.question || '').slice(0, 30) + '"');
          }
        });
      }
      if (!single && !signA) return;
      let qs = [];
      try { qs = testQuestions(st, 30); if (st.mc) attachMcChoices(qs, st.type); }
      catch (e) { return; }
      const signNames = SIGNS.map(x => normalize(x.answer));
      qs.forEach(function (q) {
        (q.choices || []).forEach(function (w) {
          const words = String(w).replace(/[.,!?]/g, ' ').trim().split(/\s+/);
          if (single && words.length > 2) {
            over.push(acsfStepKey(st) + ' answers a single word feature with "' + w + '"');
          }
          if (signA && signNames.indexOf(normalize(w)) < 0) {
            over.push(acsfStepKey(st) + ' offers "' + w + '" at Stage A, which is not a sign');
          }
        });
      });
    });
    [...new Set(over)].forEach(x => bad.push(x));
    return { bad: bad, pool: ACSF_POOL.length };
  });
  say('  ' + out.pool + ' pool steps checked for source, task and arithmetic');
  out.bad.forEach(x => bad('register: ' + x));
});

/* "A learner at Pre Level 1 Stage A cannot read Goodbye / Please / Good
   morning." The listening, numeracy and digital rounds were answered by
   reading their options, so a reading failure was recorded against .08 to .13
   and every indicator was confounded with .03 and .04. An option now speaks
   when its chip is tapped, or carries a picture, or is a numeral. */
check('options', 'an option a pre-level learner cannot read can be heard', async ctx => {
  const out = await ctx.page.evaluate(() => {
    const bad = [];
    // Indicators where reading the option is not the thing being measured.
    const NONREADING = ['08', '09', '10', '11', '12', '13'];
    ACSF_POOL.forEach(function (st) {
      let qs = [];
      try { qs = testQuestions(st, 8); if (st.mc) attachMcChoices(qs, st.type); }
      catch (e) { return; }
      const claims = acsfClaimsFor(st);
      const nonReading = claims.length &&
        claims.every(c => NONREADING.indexOf(c[0]) >= 0);
      qs.forEach(function (q) {
        /* 3. And the same for the prompt. A round outside Reading and Writing
              says what to do out loud: "Smallest to biggest" was shown and
              never spoken, so a learner who could order coins perfectly well
              had no way to learn that ordering was the task. The options half
              of this rule is below; they are one rule seen from two sides. */
        if (nonReading && !speechFor(q)) {
          bad.push(acsfStepKey(st) + ' never says what to do: "' +
                   String(q.question || q.label || '').slice(0, 40) + '"');
        }
        const opts = q.choices || [];
        if (!opts.length) return;
        /* 1. Hearing an option may not hand the answer over. Sight Words says
              "that" and asks which written word it is; speaking the options
              would let a learner match sound to sound and never read. */
        if (q.hearOpts) {
          const said = normalize(speechFor(q) || '');
          const ans = normalize(q.answer || '');
          if (ans && said && said.indexOf(ans) >= 0) {
            bad.push(acsfStepKey(st) + ' speaks its options and its own answer: "' +
                     String(q.question || '').slice(0, 40) + '"');
          }
        }
        /* 2. Every option of a round that is not about reading has to be
              reachable without reading it: a drawing the bank supplied, a
              picture from the emoji map, a numeral, or the chip. */
        if (!nonReading) return;
        const pics = opts.map(w => (q.art && q.art[w]) || emo(w));
        const allPics = pics.every(Boolean) && !q.textOnly &&
                        !pics.some((e, i) => pics.indexOf(e) !== i);
        opts.forEach(function (w) {
          /* A numeral, a time, an amount or an ordinal symbol is not something
             the learner has to read: recognising it is the numeracy feature
             itself ("Matches 0 to 10 symbols with oral name", "Recognise oral
             ordinal numbers from 1st to 3rd"). Words are the problem. */
          const numeric = !/[a-z]/i.test(String(w)) ||
                          /^\d+(st|nd|rd|th)$/i.test(String(w).trim()) ||
                          /^\d[\d:.$ ]*(am|pm)?$/i.test(String(w).trim());
          if (q.hearOpts || allPics || numeric) return;
          bad.push(acsfStepKey(st) + ' asks the learner to read "' + w +
                   '" to answer a question about .' + claims[0][0]);
        });
      });
    });
    return { bad: [...new Set(bad)], pool: ACSF_POOL.length };
  });
  say('  ' + out.pool + ' pool steps checked for an option that can only be read');
  out.bad.forEach(x => bad('options: ' + x));
});

check('spread', 'no one game fills the level check', async ctx => {
  // "Why did I get 5 or maybe 6 copy a word questions?" A step that keeps
  // coming back is usually the picker's model of it disagreeing with what the
  // round credits, so the staircase never records it as done.
  const MAX = 4;
  /* A budget, not a law of nature. The level check asks what the staircase
     needs and no more, so this number only moves when the claim map moves.
     It caught three questions a perfect run was spending on steps whose whole
     worth had already been taken by an earlier pick in the same round: the
     ranking for a round is worked out before any of its questions is chosen,
     so it cannot see its own overlap. If this fails after a deliberate change
     to the pool, read the new number, satisfy yourself the extra questions are
     each showing something, and move it. If it fails after a change to the
     picker, it is probably padding.
       Moved from 60 to 64 when the level check began asking four features no
     run had reached (picture and word at Stage A .04, and the three about short
     personal questions at .08), and moved a fifth, a familiar word heard, off
     Letter Names and onto Listen and Do. A perfect run went to 62. */
  const BUDGET = 64;
  for (const how of ['right', 'sloppy']) {
    const out = await play(ctx.page, how, function (ev, prof, seen, perStep) {
      const labels = {};
      seen.forEach(function (s) {
        if (s.q.label) labels[s.step.type + ' / ' + s.q.label] = (labels[s.step.type + ' / ' + s.q.label] || 0) + 1;
      });
      return { asked: ev.asked, per: perStep, labels: labels };
    });
    const over = Object.keys(out.per).filter(k => out.per[k] > MAX);
    say('  ' + how.padEnd(8) + out.asked + ' questions over ' +
        Object.keys(out.per).length + ' games, most-dealt ' +
        Object.keys(out.per).sort((a, b) => out.per[b] - out.per[a])[0] +
        ' x' + Math.max(...Object.values(out.per)));
    over.forEach(k => bad('spread (' + how + '): ' + k + ' was dealt ' + out.per[k] +
                          ' times, more than ' + MAX));
    if (out.asked > BUDGET) {
      bad('spread (' + how + '): the run asks ' + out.asked + ' questions, over the ' +
          BUDGET + ' it needs. Check whether a step is being dealt that shows nothing ' +
          'the round had not already asked for');
    }
    Object.keys(out.labels).forEach(k => {
      if (out.labels[k] > MAX) bad('spread (' + how + '): ' + k + ' came up ' + out.labels[k] + ' times');
    });
  }
});

/* "One slip on a three-feature stage closes the indicator at NYA." A Stage A
   stage of three features with one wrong answer is 2 of 3, which is under the
   three-quarters bar, so acsfReviewStages closed the indicator and the learner
   was reported NYA and never asked Stage B. A second ask is what the whole of
   Pre Level 1 is described as needing: "may require prompting" is in the Stage
   B features themselves. */
check('retry', 'a wrong answer at Stage A earns one second ask, and only one', async ctx => {
  // A learner who is right about everything except the first ask of Reading
  // .03 and .04 at Stage A, and right when asked again. They must climb.
  const out = await ctx.page.evaluate(missTwice => {
    const play = function (retryGoesRight) {
      soloMode = true; myScore = 0;
      TEST = newTestGame('solo', 'test:level');
      const retried = [], seen = {};
      let guard = 0, thirds = [];
      while (!testFinished() && guard++ < 90) {
        testStartRound();
        const qs = (soloQuestions || []).slice();
        if (!qs.length) break;
        TEST.tally = []; TEST.roundPts = 0;
        qs.forEach(function (q, i) {
          soloQIdx = i; currentStudentQ = q;
          const st = (TEST.roundSteps || [])[i] || {};
          const again = q.retryOf || null;
          if (again) {
            retried.push(again.slice());
            // A feature may not come back a third time.
            again.forEach(function (k) {
              if (seen[k]) thirds.push(k);
              seen[k] = 1;
            });
          }
          // Does this question stand for a Stage A reading feature?
          const reading = ((q.acsf || acsfClaimsFor(st)) || [])
            .some(c => (c[0] === '03' || c[0] === '04') && c[1] === 'PLA');
          const miss = reading && (!again || !retryGoesRight);
          let a;
          if (miss) a = 'zzzz';
          else {
            a = q.answer;
            if (isOpenQ(q)) a = (q.choices || []).find(c => (q.declines || []).indexOf(c) < 0) || q.answer;
            if (q.freeText) a = 'My name is Ali. I am from Iraq.';
          }
          const tier = miss ? 'wrong' : answerTier(q, a);
          testRecord(tier, tier === 'correct' ? 10 : 0, false, a);
        });
        testEndRound();
        TEST.round++;
      }
      return {
        asked: TEST.ev.asked,
        retries: retried.length,
        thirds: [...new Set(thirds)],
        left: (TEST.plan.retry || []).length,
        // Queued against actually asked. A second ask that is queued and then
        // quietly thrown away is the same to the learner as never having one,
        // and it does not show up as a leftover: dropping it empties the queue
        // too. Drawing a single candidate and abandoning the retry when it
        // collided with the question they just missed lost about one run in
        // five this way.
        queued: Object.keys(TEST.plan.retried).length,
        asked2: [...new Set([].concat.apply([], retried))].length,
        done: Object.assign({}, TEST.plan.done),
        prompted: Object.keys(TEST.ev.byInd).reduce(function (n, ind) {
          const lv = TEST.ev.byInd[ind].PLA || { why: {} };
          return n + Object.keys(lv.why).filter(k => lv.why[k].prompted).length;
        }, 0)
      };
    };
    /* The same learner, but every second ask is offered the very question
       they just missed as its first candidate. A bank does collide on its own
       (a dozen signs, and the draw is a shuffle), and when it did, a retry
       that took one candidate and gave up on a collision lost the second ask
       without trace. Forced here so it is not left to chance. */
    const real = window.testQuestions;
    const last = {};
    window.testQuestions = function (step, n) {
      const got = real(step, n) || [];
      const k = acsfStepKey(step);
      const dup = last[k];
      if (dup && n > 1) got.unshift(Object.assign({}, dup));
      else if (dup && n === 1) return [Object.assign({}, dup)];
      if (got.length) last[k] = got[got.length - 1];
      return got;
    };
    let collided;
    try { collided = play(true); } finally { window.testQuestions = real; }
    return { rescued: play(true), stuck: play(false), collided: collided };
  }, false);

  const r = out.rescued, k = out.stuck;
  say('  slipped once then right: ' + r.asked + ' questions, ' + r.retries +
      ' second asks, .03 Stage A ' + (r.done['03|PLA'] || 'open'));
  say('  wrong both times:        ' + k.asked + ' questions, ' + k.retries +
      ' second asks, .03 Stage A ' + (k.done['03|PLA'] || 'open'));

  if (!r.retries) bad('retry: a wrong answer at Stage A earned no second ask');
  const c = out.collided;
  say('  every second ask offered the missed question first: ' + c.asked2 +
      ' of ' + c.queued + ' features still got one');
  [r, k, c].forEach(x => {
    if (x.asked2 < x.queued) {
      bad('retry: ' + (x.queued - x.asked2) + ' of ' + x.queued +
          ' features earned a second ask and never got one');
    }
  });
  ['03', '04'].forEach(ind => {
    if (r.done[ind + '|PLA'] !== 'yes') {
      bad('retry: .' + ind + ' Stage A came back "' + (r.done[ind + '|PLA'] || 'open') +
          '" for a learner who slipped once and was right when asked again');
    }
    if (k.done[ind + '|PLA'] === 'yes') {
      bad('retry: .' + ind + ' Stage A was awarded to a learner who was wrong both times');
    }
  });
  if (!r.prompted) bad('retry: nothing on the panel records that a feature took a second ask');
  ['03', '04'].forEach(ind => {
    if (c.done[ind + '|PLA'] !== 'yes') {
      bad('retry: .' + ind + ' Stage A came back "' + (c.done[ind + '|PLA'] || 'open') +
          '" when the second ask was offered the missed question first');
    }
  });
  r.thirds.forEach(x => bad('retry: ' + x + ' was asked a third time'));
  k.thirds.forEach(x => bad('retry: ' + x + ' was asked a third time'));
  if (r.left) bad('retry: ' + r.left + ' second asks were still queued when the run ended');
});

check('variants', 'every ordinary Test Yourself ladder still finishes', async ctx => {
  const results = await ctx.page.evaluate(() => {
    const variants = ['test:*'].concat(BANK_SECTIONS.filter(s => s.id !== '*').map(s => 'test:' + s.id));
    const out = [];
    variants.forEach(function (v) {
      try {
        soloMode = true; myScore = 0;
        TEST = newTestGame('solo', v, false);
        let rounds = 0, asked = 0, short = 0;
        while (rounds < testRounds()) {
          TEST.round = rounds + 1;
          testStartRound();
          const qs = (soloQuestions || []).slice();
          if (qs.length < TEST_PER_ROUND) short++;
          TEST.tally = []; TEST.roundPts = 0;
          qs.forEach(function (q, i) {
            soloQIdx = i; currentStudentQ = q; asked++;
            const tier = answerTier(q, q.answer);
            testRecord(tier, 10, false, q.answer);
          });
          testEndRound();
          rounds++;
        }
        out.push({ v: v, ok: true, rounds: rounds, asked: asked, short: short });
      } catch (e) {
        out.push({ v: v, ok: false, err: e.message });
      }
    });
    return out;
  });
  say('  ' + results.length + ' variants, ' + results.filter(r => r.ok && !r.short).length + ' clean');
  results.forEach(r => {
    if (!r.ok) bad('variants: ' + r.v + ' threw ' + r.err);
    else if (r.short) bad('variants: ' + r.v + ' dealt ' + r.short + ' short rounds');
    else if (!r.asked) bad('variants: ' + r.v + ' asked nothing');
  });
});

/* Nothing in here ever reached the classroom, and it rotted quietly: every
   decision made about the level check since it was split out of Test Yourself
   went into the solo path alone. A teacher could pick Level Check in the lobby
   and press Start, and the guard on the phone's side, written when a ladder was
   the only kind of test there was, turned the whole room away. The ones
   that did start would have sat a shorter clock and finished at a card with no
   way to the report. So this is the sweep for one sentence: the mode decides
   who pressed Start, and nothing else about the test. */
check('classroom', 'a level check sat in class is the test sat alone, and ends with its report', async ctx => {
  const out = await ctx.page.evaluate(() => {
    const bad = [];
    const $ = id => document.getElementById(id);

    /* Every test the teacher's picker can start is one a phone really starts.
       Put to startStudentTest itself rather than to a copy of its guard here:
       a check that re-states the rule it is checking passes whatever the app
       does with it. The room is a stub, so the phone runs the part that is its
       own: the guard, the clock, and the first round dealt. */
    const realRoom = roomRef, realPlayer = playerId, realSolo = soloMode;
    const asPlayer = (saved, room) => {
      playerId = 'p1'; soloMode = false;
      roomRef = { child: () => ({ once: (e, cb) => cb({ val: () => saved }), update: () => {} }) };
      TEST = null; soloQuestions = []; myScore = 0;
      try { startStudentTest(room); } catch (e) { bad.push('startStudentTest threw: ' + e.message); }
      clearInterval(studentTimerInt);
      try { window.speechSynthesis && window.speechSynthesis.cancel(); } catch (e) {}
      return TEST;
    };
    [...document.querySelectorAll('#screen-teacher-lobby .q-type-tab')]
      .map(t => t.dataset.type).filter(t => t && isTestType(t))
      .forEach(t => {
        const game = asPlayer({}, { testType: t, testSecs: defaultSecsFor(t) });
        if (!game) bad.push('the teacher can start ' + t + ', and no phone in the room deals it');
        else if (!soloQuestions.length) bad.push(t + ' started in class and dealt no first question');
      });

    /* A phone that reloaded part-way through a level check has nothing in the
       room to pick up: the staircase and the evidence were in memory. It sits
       the check again, from round one and from nought points, rather than
       carrying on from a round number it can only be cut off against. */
    const resumed = asPlayer({ round: 7, level: 0, score: 90, tstate: 'playing' },
                             { testType: 'test:level', testSecs: ACSF_SECS });
    if (resumed) {
      if (resumed.round !== 1) bad.push('a reloaded level check resumed at round ' + resumed.round);
      if (myScore !== 0) bad.push('a level check sat again carried ' + myScore + ' points into the new run');
      if (resumed.secs !== ACSF_SECS) bad.push('a class level check deals on ' + resumed.secs + 's, not ' + ACSF_SECS);
    }
    roomRef = realRoom; playerId = realPlayer; soloMode = realSolo; TEST = null;

    // The same clock, whatever either picker's hidden seconds box was left at.
    selectedQType = 'test:level'; soloSelectedType = 'test:level';
    $('t-limit').value = '10'; $('solo-t-limit').value = '10';
    if (hostSeconds() !== ACSF_SECS) {
      bad.push('a level check runs on ' + hostSeconds() + 's in class, not ' + ACSF_SECS);
    }
    if (soloSeconds() !== hostSeconds()) {
      bad.push('a level check runs on ' + soloSeconds() + 's alone and ' + hostSeconds() + 's in class');
    }

    // The teacher's two screens name the test, and promise it no length.
    updateQCountDisplay();
    const lobby = $('q-count-display').textContent;
    if (/\d+ rounds/.test(lobby)) bad.push('the lobby promises a level check a fixed number of rounds: ' + lobby);
    renderTestHostHead('test:level');
    if ($('test-host-name').textContent !== gameInfoFor('test:level').name) {
      bad.push('the host screen calls a level check "' + $('test-host-name').textContent + '"');
    }
    if (/\d+ rounds/.test($('test-host-len').textContent)) {
      bad.push('the host screen promises a level check rounds: ' + $('test-host-len').textContent);
    }
    // and the ordinary test keeps the wording it had.
    renderTestHostHead('test:*');
    if (!/10 rounds each/.test($('test-host-len').textContent)) {
      bad.push('Test Yourself lost its round count from the host screen');
    }

    // The track measures a level check in skills settled, not against a round
    // count it will run straight past.
    TEST = newTestGame('host', 'test:level');
    const el = document.createElement('div');
    renderTestTrack(el, [{ id: 'a', name: 'Ana', round: 17, level: 0, score: 30,
                           tstate: 'playing', color: '#fff', settled: 4, skills: 12, asked: 51 }]);
    const rowText = el.textContent, rod = el.querySelector('.tgt-rod').style.width;
    if (rowText.indexOf('/' + TEST_ROUNDS) >= 0) {
      bad.push('the host track counts a level check against ' + TEST_ROUNDS + ' rounds: ' + rowText);
    }
    if (Math.round(parseFloat(rod)) !== 33) {
      bad.push('the rod for 4 of 12 skills settled is ' + rod);
    }

    // Both endings offer the report, and only after a level check.
    const btnsOn = () => [...document.querySelectorAll('#screen-test-round .test-acsf-btn')]
      .filter(b => b.getClientRects().length > 0).length;
    const seen = {};
    ['solo', 'class'].forEach(m => {
      myScore = 0;
      TEST = newTestGame(m, 'test:level');
      TEST.ev.asked = 5;
      showTestCard(0, true);
      seen[m] = btnsOn();
      if (seen[m] !== 1) {
        bad.push('the ' + m + ' ending offers ' + seen[m] + ' ways to the report, not one');
      }
      TEST = newTestGame(m, 'test:*');
      showTestCard(0, true);
      if (btnsOn()) bad.push('an ordinary ' + m + ' test offers the teacher panel');
    });

    return { bad: bad, lobby: lobby, rowText: rowText };
  });
  say('  track row: ' + out.rowText);
  out.bad.forEach(bad);

  /* And the run itself. Same pool, same staircase, same length, same evidence:
     the class run is only a solo run somebody else started. */
  const report = (ev, prof) => ({
    asked: ev.asked,
    withEvidence: Object.keys(ev.byInd).length,
    walked: acsfWalked().length,
    finished: !acsfOpenStages().length
  });
  const solo = await play(ctx.page, 'right', report, 'solo');
  const klass = await play(ctx.page, 'right', report, 'class');
  say('  perfect run: ' + solo.asked + ' questions alone, ' + klass.asked + ' in class');
  if (!klass.finished) bad('classroom: a level check sat in class did not settle every skill');
  if (klass.withEvidence < klass.walked) {
    bad('classroom: a class run ended with evidence for only ' + klass.withEvidence +
        ' of ' + klass.walked + ' indicators');
  }
  if (klass.asked !== solo.asked) {
    bad('classroom: the same perfect run is ' + solo.asked + ' questions alone and ' +
        klass.asked + ' in class');
  }
});

check('coverage', 'the coverage totals match the rows they count', async () => {
  // The totals table is read as the app's honest account of what it claims, so
  // it going stale is the same class of fault as a claim the app cannot meet.
  // It had drifted by three: two features moved to "not assessed" when the
  // My Learning game question came out, and one moved to "from the run" when
  // the Stage A goal stopped being asked. Counted rather than trusted now.
  const md = fs.readFileSync(path.join(ROOT, 'docs', 'acsf-coverage.md'), 'utf8');
  const rows = md.match(/^\|\s*\d+\s*\|[^|]*\|\s*([^|]+?)\s*\|[^|]*\|\s*$/gm) || [];
  const counted = {};
  rows.forEach(r => {
    const mark = r.split('|')[3].trim();
    counted[mark] = (counted[mark] || 0) + 1;
  });
  const stated = {};
  (md.match(/^\|\s*(✅ had it|📊 from the run|🔧 extended|🆕 built|❌ not assessed)\s*\|\s*(\d+)\s*\|\s*$/gm) || [])
    .forEach(r => { const p = r.split('|'); stated[p[1].trim()] = Number(p[2].trim()); });
  const total = Object.values(counted).reduce((a, b) => a + b, 0);
  say('  ' + total + ' feature rows across ' + Object.keys(counted).length + ' marks');
  Object.keys(counted).forEach(k => {
    if (stated[k] === undefined) bad('coverage: no total stated for "' + k + '"');
    else if (stated[k] !== counted[k]) {
      bad('coverage: "' + k + '" is stated as ' + stated[k] + ' but ' + counted[k] + ' rows carry it');
    }
  });
  const statedTotal = Number((md.match(/^\|\s*\*\*Total\*\*\s*\|\s*\*\*(\d+)\*\*\s*\|\s*$/m) || [])[1]);
  if (statedTotal !== total) {
    bad('coverage: the total is stated as ' + statedTotal + ' but ' + total + ' rows were counted');
  }
});

check('links', 'the generated short pages are in step with build-links.py', async () => {
  // The stubs, sitemap.xml and sw.js are checked in because Pages publishes
  // the repo as it stands and nothing re-runs the generator at deploy time.
  // So they drift silently. Regenerate into a snapshot, compare, and put back
  // whatever moved. This reads the files rather than asking git, so it works
  // on a tree with other work in progress.
  const targets = fs.readdirSync(ROOT)
    .filter(f => f.endsWith('.html'))
    .concat(['sitemap.xml', 'sw.js'])
    .filter(f => fs.existsSync(path.join(ROOT, f)))
    .map(f => path.join(ROOT, f));
  const before = new Map(targets.map(f => [f, fs.readFileSync(f)]));
  try {
    execFileSync('python3', [path.join(ROOT, 'tools', 'build-links.py')], { cwd: ROOT });
  } catch (e) {
    bad('links: build-links.py failed. ' + (e.stderr ? e.stderr.toString().trim() : e.message));
    return;
  }
  const moved = [];
  for (const [f, was] of before) {
    if (!fs.readFileSync(f).equals(was)) { moved.push(path.basename(f)); fs.writeFileSync(f, was); }
  }
  // A file the generator creates that was never checked in counts too.
  fs.readdirSync(ROOT).filter(f => (f.endsWith('.html') || f === 'sitemap.xml' || f === 'sw.js'))
    .map(f => path.join(ROOT, f))
    .filter(f => !before.has(f))
    .forEach(f => { moved.push(path.basename(f) + ' (not checked in)'); fs.unlinkSync(f); });
  if (moved.length) {
    moved.forEach(m => bad('links: ' + m + ' is out of step with build-links.py'));
    say('  the tree has been put back; run python3 tools/build-links.py and commit the result');
  } else {
    say('  ' + targets.length + ' pages match what build-links.py produces');
  }
});

check('gamepages', 'every game has a start page that offers what the game does and Play reaches its first question', async ctx => {
  // Every game on the picker has a page, and each page's settings are the
  // ones game.html gives that game: the seconds it starts from, whether it
  // takes the Multiple Choice switch and which way the switch starts. The
  // pages are generated from Python and the defaults live in JS, so this is
  // where the two meet.
  const games = await ctx.page.evaluate(() =>
    [...document.querySelectorAll('#screen-solo-setup .q-type-tab[data-type]')]
      .map(b => b.dataset.type).filter(t => UNSHAREABLE_GAMES.indexOf(t) < 0)
      .map(t => ({ t, slug: GAME_SLUG[t] || null, mc: mcAppliesTo(t), mcOn: defaultMcFor(t),
                   secs: defaultSecsFor(t), test: isTestType(t), level: isLevelCheck(t),
                   special: isSpecialGame(t) })));
  let pages = 0;
  for (const g of games) {
    if (!g.slug) { bad('gamepages: ' + g.t + ' is on the picker and has no slug in GAME_SLUG'); continue; }
    const file = path.join(ROOT, g.slug + '.html');
    if (!fs.existsSync(file)) { bad('gamepages: ' + g.slug + '.html is missing'); continue; }
    const html = fs.readFileSync(file, 'utf8');
    pages++;
    const want = (cond, what) => { if (!cond) bad('gamepages: ' + g.slug + ' ' + what); };
    want(html.includes('name="game" value="' + g.t + '"'), 'does not start ' + g.t);
    want(!/name="robots"[^>]*noindex/.test(html), 'is kept out of search');
    want(/<h1[^>]*>[^<]+<\/h1>/.test(html), 'has no h1');
    want(html.includes('game.html?mode=teacher'), 'does not link the Teacher Game');
    want(!/[–—]/.test(html), 'carries an en or em dash');
    want(html.includes('name="play" value="1"') === !g.special, g.special
      ? 'starts the game, but its settings are only on the app\'s start screen'
      : 'does not go straight to the first question');
    const mc = html.match(/id="gp-mc-val" value="(\d)" data-default="(\d)"/);
    want(!!mc === (g.mc && !g.special), g.mc ? 'has no Multiple Choice switch' : 'offers a Multiple Choice switch that changes nothing');
    if (mc) want(mc[2] === (g.mcOn ? '1' : '0'), 'starts the switch ' + (mc[2] === '1' ? 'on' : 'off') + ', the game starts it ' + (g.mcOn ? 'on' : 'off'));
    const secs = html.match(/id="gp-t"[^>]*value="(\d+)"/);
    want(!!secs === !(g.level || g.special), secs ? 'offers seconds the game ignores' : 'has no seconds box');
    if (secs) want(+secs[1] === g.secs, 'starts at ' + secs[1] + ' seconds, the game at ' + g.secs);
    want(/id="gp-q"/.test(html) === !(g.test || g.special), g.test ? 'offers a question count a test ignores' : 'has no question count');
  }
  say('  ' + pages + ' start pages match their games');

  // Play, through the real UI: a count and a switch set on the page arrive in
  // the game, and the learner lands on question 1 rather than on a second
  // start screen. Then the dice page, which hands over to the app's own one.
  const page = await ctx.browser.newPage({ viewport: { width: 390, height: 844 } });
  const errs = [];
  page.on('pageerror', e => errs.push(e.message));
  await page.goto(ctx.base + '/fruits', { waitUntil: 'domcontentloaded' });
  const wide = await page.evaluate(() => document.documentElement.scrollWidth > innerWidth);
  if (wide) bad('gamepages: /fruits scrolls sideways at phone width');
  // The app comes into the page in the background; Play then runs it here.
  // Safari plays no sound on a page that has not itself been tapped, so the
  // first question has to be up before the tap's click handler returns, on
  // this same page: "Play twice, the first time looks like a reload".
  await page.waitForFunction(() => typeof bootApp === 'function', null, { timeout: 15000 })
    .catch(() => bad('gamepages: the app never loaded into /fruits'));
  await page.fill('#gp-q', '7');
  await page.click('#gp-mc');
  const r = await page.evaluate(() => {
    window.__samePage = true;
    document.querySelector('.launch-begin').click();
    const active = document.querySelector('.screen.active');
    return { screen: active && active.id, n: (soloQuestions || []).length, mc: mcMode,
             same: window.__samePage === true, url: location.pathname + location.search,
             wide: document.documentElement.scrollWidth > innerWidth };
  });
  if (!r.same) bad('gamepages: Play on /fruits left the page');
  if (r.screen === 'screen-solo-launch') bad('gamepages: Play on /fruits stopped on a second start screen');
  else if (!/question|student/i.test(r.screen || '')) bad('gamepages: Play on /fruits did not reach a question (' + r.screen + ')');
  if (r.n !== 7) bad('gamepages: Play on /fruits asked for 7 questions and dealt ' + r.n);
  if (r.mc !== false) bad('gamepages: Multiple Choice was switched off on /fruits and came on in the game');
  if (r.wide) bad('gamepages: the game in /fruits scrolls sideways at phone width');
  say('  /fruits: 7 questions, typing  ->  ' + r.n + ' dealt, ' + (r.mc ? 'multiple choice' : 'typing')
      + ', on ' + r.screen + ' inside the tap, at ' + r.url);
  // Back from the game returns to the start card.
  await page.goBack();
  await page.waitForSelector('#gp-form', { timeout: 10000 })
    .catch(() => bad('gamepages: Back from the game did not return to the start card'));
  // Start Practice on the picker opens the start screen in the app itself. It
  // used to load the game's own page, which on Safari sometimes took a second
  // tap and looked like a reload.
  await page.goto(ctx.base + '/game.html?mode=solo', { waitUntil: 'load' });
  await page.waitForFunction(() => !!document.querySelector('#screen-solo-setup.active'), null, { timeout: 15000 });
  const pick = await page.evaluate(() => {
    window.__samePage = true;
    document.querySelector('#screen-solo-setup .q-type-tab[data-type="sightwords"]').click();
    document.querySelector('#screen-solo-setup .solo-start-bar button').click();
    return { same: window.__samePage === true,
             screen: (document.querySelector('.screen.active') || {}).id, game: soloSelectedType };
  });
  await page.waitForTimeout(500);
  const still = await page.evaluate(() => window.__samePage === true);
  if (!pick.same || !still) bad('gamepages: Start Practice on the picker left the page');
  if (pick.screen !== 'screen-solo-launch' || pick.game !== 'sightwords')
    bad('gamepages: Start Practice on the picker did not open Sight Words\' start screen (' + pick.screen + ')');
  await page.goto(ctx.base + '/dice', { waitUntil: 'domcontentloaded' });
  await page.click('.launch-begin');
  await page.waitForFunction(() => !!document.querySelector('#screen-solo-launch.active'), null, { timeout: 15000 })
    .catch(() => bad('gamepages: Open on /dice did not reach the dice settings'));
  errs.forEach(e => bad('gamepages: ' + e));
  await page.close();
});

/* ------------------------------------------------------------------- probe */

/* Not a check. Prints real questions from a bank as text, which is the fastest
   way to confirm or refute a report before touching anything. */
async function probe(ctx, bank, n) {
  if (!bank) {
    const names = await ctx.page.evaluate(() => [...new Set(Object.keys(GEN_BANKS)
      .concat(BANK_SECTIONS.reduce((a, s) => a.concat(s.banks), [])))].sort());
    say('Name a bank:\n  ' + names.join('  '));
    return;
  }
  const out = await ctx.page.evaluate(([g, n]) => {
    soloMode = true;
    const qs = [];
    /* `null` first, and it is not round 0: it is what the picker passes, and it
       is the draw a learner who chose the game off the launch screen actually
       meets. Probing only 0, 1 and 2 is how "Safe or Private was all just type
       this code" stayed invisible to the tool meant to reproduce it. */
    [null, 0, 1, 2].forEach(function (from) {
      let got = [];
      try {
        /* A fixed bank takes `from` too: Signs, Messages and Question Words
           deal a different draw to a level-check step than to the picker, and
           a probe that dropped it printed the picker's draw under every round. */
        got = isGenBank(g) ? GEN_BANKS[g](n, from == null ? undefined : from)
                           : getQuestions(g, n, from == null ? undefined : from);
        // Show the round as a learner meets it: a bank that can be tapped gets
        // its options when the round deals it, not when the bank builds it.
        if (mcAppliesTo(g)) attachMcChoices(got, g);
      } catch (e) {
        qs.push({ err: 'from ' + (from == null ? 'picker' : from) + ' threw ' + e.message }); return;
      }
      (got || []).forEach(q => qs.push({
        from: from == null ? 'picker' : from,
        label: q.label || '',
        question: String(q.question || '').replace(/<[^>]*>/g, ' ').replace(/\s+/g, ' ').trim(),
        say: q.say || '',
        choices: (q.choices || []).join(' | '),
        answer: String(q.answer == null ? '' : q.answer),
        type: q.type || 'mc',
        speaks: !!speechFor(q),
        secs: answerSeconds(q, ACSF_SECS)
      }));
    });
    return qs;
  }, [bank, n || 8]);
  out.forEach(q => {
    if (q.err) { say('  ' + q.err); return; }
    say('  [' + q.from + '] ' + (q.label ? q.label + ': ' : '') + (q.question || '(no prompt)'));
    if (q.say) say('        says: "' + q.say + '"');
    if (q.choices) say('        options: ' + q.choices);
    say('        answer: ' + q.answer + '   type ' + q.type +
        '   ' + q.secs + 's' + (q.speaks ? '   speaks' : ''));
  });
}

/* ------------------------------------------------- the home page's own checks
   These open index.html, not the game. The page is given a stand-in voice
   instead of the machine's, because what is checked is what the page does
   with a voice, and a real one would make the answer depend on the machine.
   Kinds of voice:
     talks    says everything, and reports where each word starts
     silent   says everything, and reports no word positions
     tapOnly  says only what is asked within a second of a tap, like Safari on
              an iPhone, and drops the rest without a start or an error. */

const FAKE_VOICE = kind => `(()=>{
  const KIND=${JSON.stringify(kind)};
  window.__asked=[]; window.__said=[]; window.__lastTap=-9999; window.__ev=[];
  document.addEventListener('pointerdown',()=>{ window.__lastTap=performance.now(); },true);
  const synth={speaking:false,pending:false,paused:false,
    getVoices(){return [{name:'Test',lang:'en-AU',localService:true,default:true,voiceURI:'t'}];},
    addEventListener(){},removeEventListener(){},onvoiceschanged:null,
    cancel(){ (this._t||[]).forEach(clearTimeout); this._t=[]; this.speaking=false; },
    resume(){}, pause(){},
    speak(u){ this.cancel(); if(!u.text) return;
      const tapped=performance.now()-window.__lastTap<1000;
      window.__asked.push({text:u.text,tapped:tapped,at:Math.round(performance.now())});
      if(KIND==='tapOnly'&&!tapped) return;
      window.__said.push({text:u.text,at:Math.round(performance.now())});
      this.speaking=true; const T=this._t=[];
      const fire=(n,e)=>u.dispatchEvent(Object.assign(new Event(n),e||{}));
      T.push(setTimeout(()=>fire('start'),20));
      let t=60, re=/\\S+/g, m;
      while((m=re.exec(u.text))){ if(KIND!=='silent') T.push(setTimeout(((c)=>()=>fire('boundary',{name:'word',charIndex:c}))(m.index),t)); t+=250; }
      T.push(setTimeout(()=>{ this.speaking=false; fire('end'); },t)); }
  };
  Object.defineProperty(window,'speechSynthesis',{value:synth,configurable:true});
  class U extends EventTarget{ constructor(t){super(); this.text=t; this.rate=1; this.pitch=1; this.volume=1; this.voice=null; this.lang='';}
    set onend(f){this._oe=f; if(f) this.addEventListener('end',f);} get onend(){return this._oe||null;}
    set onerror(f){this._er=f;} get onerror(){return this._er||null;}
    set onstart(f){this._os=f; if(f) this.addEventListener('start',f);} get onstart(){return this._os||null;}
    set onboundary(f){this._ob=f; if(f) this.addEventListener('boundary',f);} get onboundary(){return this._ob||null;} }
  window.SpeechSynthesisUtterance=U;
  const t0=performance.now();
  new MutationObserver(ms=>ms.forEach(m=>{
    const el=m.target; if(m.attributeName!=='class'||!el.classList) return;
    const was=(m.oldValue||'').split(' ');
    if(el.classList.contains('tile')){ const on=el.classList.contains('so-lit'); if(on!==was.includes('so-lit')&&on) window.__ev.push({k:'tile',t:el.textContent,at:Math.round(performance.now()-t0)}); }
    if(el.classList.contains('sw')){ const on=el.classList.contains('on'); if(on&&!was.includes('on')) window.__ev.push({k:'word',t:el.textContent,at:Math.round(performance.now()-t0)}); }
  })).observe(document,{subtree:true,attributes:true,attributeOldValue:true});
})();`;

const UA = {
  chrome: 'Mozilla/5.0 (Linux; Android 14; Pixel 8) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0 Mobile Safari/537.36',
  iphone: 'Mozilla/5.0 (iPhone; CPU iPhone OS 18_7 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.7 Mobile/15E148 Safari/604.1',
  // An iPad asks for the desktop page and says it is a Mac.
  ipad: 'Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15_7) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/18.7 Safari/605.1.15'
};

async function openHome(ctx, voice, ua, opts) {
  const context = await ctx.browser.newContext({
    userAgent: UA[ua || 'chrome'], viewport: { width: 400, height: 860 },
    hasTouch: ua === 'ipad', reducedMotion: (opts && opts.reduced) ? 'reduce' : 'no-preference'
  });
  await context.addInitScript(FAKE_VOICE(voice));
  if (ua === 'ipad') await context.addInitScript(() => Object.defineProperty(navigator, 'maxTouchPoints', { get: () => 5 }));
  // Nothing outside the repo is fetched: fonts and counters are not what is checked.
  await context.route(/^https?:\/\/(?!127\.0\.0\.1)/, r => r.abort());
  const page = await context.newPage();
  page.errs = [];
  page.on('pageerror', e => page.errs.push('page error: ' + e.message));
  await page.goto(ctx.base + '/index.html', { waitUntil: 'load' });
  await page.waitForTimeout(500);
  page.close2 = () => context.close();
  return page;
}
const pause = (page, ms) => page.waitForTimeout(ms);

/* Put Words 1 or 2 on a given word. */
async function showWord(page, wp, word) {
  const ok = await page.evaluate(([wp, word]) => {
    const fams = wp === 'wp1' ? wp1Families : wp2Families;
    for (let f = 0; f < fams.length; f++) {
      const w = fams[f].words.indexOf(word);
      if (w >= 0) { wpState[wp].familyIdx = f; wpState[wp].wordIdx = w; renderWord(wp); return true; }
    }
    return false;
  }, [wp, word]);
  if (!ok) bad('the word "' + word + '" is no longer in ' + wp + ', so a check that uses it must change');
  return ok;
}
const leftOver = page => page.evaluate(() =>
  document.querySelectorAll('.so-lit,.so-blend,.so-hide,.so-btn.speaking,.so-invite').length);

check('soundout', 'Sound it out: every word has the recordings it needs, plays them in order, ends with the word, and is left clean', async ctx => {
  // 1. The data: a word with no button, a tile with no recording, or a file
  //    that is not on disk is what "only f lights up and no sound" was.
  const page = await openHome(ctx, 'talks');
  await page.click('.nav-tab.sec-words1'); await pause(page, 200);
  const data = await page.evaluate(() => {
    const out = { none: [], mismatch: [], files: {}, tts: 0, total: 0, noBtn: [], base: AUDIO_BASE };
    for (const wp of ['wp1', 'wp2']) {
      const fams = wp === 'wp1' ? wp1Families : wp2Families;
      fams.forEach((f, fi) => f.words.forEach((w, wi) => {
        wpState[wp].familyIdx = fi; wpState[wp].wordIdx = wi; renderWord(wp);
        out.total++;
        const plan = soPlan(wp);
        if (!plan) { out.none.push(wp + ':' + w); return; }
        if (plan.length !== document.getElementById(wp + '-tiles').children.length) out.mismatch.push(wp + ':' + w);
        if (document.getElementById(wp + '-soBtn').hidden) out.noBtn.push(wp + ':' + w);
        plan.forEach(p => { if (typeof p === 'string') out.files[p] = 1; else if (p && p.tts) out.tts++; });
      }));
    }
    return out;
  });
  say('  ' + data.total + ' words in Words 1 and 2, ' + Object.keys(data.files).length + ' recordings used, ' + data.tts + ' spoken endings');
  if (data.none.length) bad('no Sound it out plan for ' + data.none.length + ' words: ' + data.none.slice(0, 8).join(' '));
  if (data.mismatch.length) bad('plan and tiles differ in length for ' + data.mismatch.slice(0, 8).join(' '));
  if (data.noBtn.length) bad('the button is hidden on a word that has a plan: ' + data.noBtn.slice(0, 8).join(' '));
  Object.keys(data.files).forEach(f => {
    if (!fs.existsSync(path.join(ROOT, data.base, f))) bad('Sound it out names a recording that is not on disk: ' + f);
  });
  if (!(data.tts >= 15)) bad('spoken endings (-tion, -sion, -cian, -ture) are no longer in Sound it out: ' + data.tts + ' tiles');

  // 2. A run: sounding tiles light in order, a silent tile never does, an
  //    ending is said by the voice before the word, the word is said once at
  //    the end, and nothing is left lit or closed up.
  const runs = [['wp1', 'cat', ['c', 'a', 't'], 'cat'],
                ['wp2', 'fine', ['f', 'i', 'n'], 'fine'],
                ['wp2', 'station', ['s', 't', 'a'], 'station']];
  for (const [wp, word, expectLit, expectSaid] of runs) {
    await page.click(wp === 'wp1' ? '.nav-tab.sec-words1' : '.nav-tab.sec-words2'); await pause(page, 200);
    if (!await showWord(page, wp, word)) continue;
    await page.evaluate(() => { __said.length = 0; __ev.length = 0; });
    await page.click('#' + wp + '-soBtn');
    await pause(page, word === 'station' ? 7500 : 6000);
    const r = await page.evaluate(() => ({ said: __said.map(s => s.text), lit: __ev.filter(e => e.k === 'tile').map(e => e.t), left: 0 }));
    r.left = await leftOver(page);
    say('  ' + word + ': lit ' + r.lit.join(' ') + ' | voice said ' + JSON.stringify(r.said) + ' | left over ' + r.left);
    if (r.lit.slice(0, expectLit.length).join('') !== expectLit.join('')) bad(word + ': tiles lit as "' + r.lit.join(' ') + '", not "' + expectLit.join(' ') + '" first');
    if (r.said[r.said.length - 1] !== expectSaid) bad(word + ': the run did not end with the word said; the voice said ' + JSON.stringify(r.said));
    if (r.said.filter(t => t === expectSaid).length !== 1) bad(word + ': the whole word was said ' + r.said.filter(t => t === expectSaid).length + ' times, not once');
    if (word === 'station' && r.said[0] !== 'shen') bad('station: the ending -tion was not said by the voice before the word: ' + JSON.stringify(r.said));
    if (word === 'fine' && r.lit.length !== 3) bad('fine: ' + r.lit.length + ' tiles lit, so the silent e was sounded or a tile was skipped');
    if (r.left) bad(word + ': ' + r.left + ' lit, closed-up or pulsing things left behind after the run');
  }

  // 3. Next sounds the new word out by itself, and any tap on a tile, the
  //    word button or Next again takes the run over.
  await page.click('.nav-tab.sec-words1'); await pause(page, 200);
  await showWord(page, 'wp1', 'cat');
  await page.evaluate(() => { __said.length = 0; });
  await page.click('#wp1-next'); await pause(page, 500);
  const started = await page.evaluate(() => document.querySelectorAll('.so-lit,.so-btn.speaking').length);
  if (!started) bad('Next in Words 1 did not start Sound it out on the new word');
  await page.click('#wp1-next'); await pause(page, 300);
  const afterNext = await leftOver(page);
  if (afterNext > 2) bad('Next while a run was going left ' + afterNext + ' things lit or closed up from the old word');
  await pause(page, 6500);
  if (await leftOver(page)) bad('after Next twice, something was left lit or closed up');
  await page.click('.nav-tab.sec-words2'); await pause(page, 200);
  await page.click('.nav-tab.sec-sentences'); await pause(page, 400);
  if (await leftOver(page)) bad('leaving Words with a run going left something lit');
  if (page.errs.length) page.errs.forEach(e => bad('Words: ' + e));
  await page.close2();

  // 4. A phone that drops speech not asked for from a tap. The word is asked
  //    for at most twice, the button to hear it is left pulsing until it is
  //    tapped, a page that has missed twice stops asking, and a tap is heard.
  const t = await openHome(ctx, 'tapOnly');
  await t.click('.nav-tab.sec-words1'); await pause(t, 200);
  const rounds = [];
  for (let i = 0; i < 3; i++) {
    await t.evaluate(() => { __asked.length = 0; });
    await t.click('#wp1-next', { force: true });
    await pause(t, i < 2 ? 7000 : 5500);
    rounds.push(await t.evaluate(() => ({
      asked: __asked.filter(a => !a.tapped).length,
      late: __asked.filter(a => !a.tapped && a.at > 0).length,
      pulsing: document.getElementById('wp1-audioBtn').classList.contains('so-invite')
    })));
  }
  say('  a phone that drops the word: asks ' + rounds.map(r => r.asked).join(', ') + ' | pulsing ' + rounds.map(r => r.pulsing).join(', '));
  rounds.forEach((r, i) => { if (!r.pulsing) bad('a phone that drops the word: Hear the word was not left pulsing after Next #' + (i + 1)); });
  if (rounds[0].asked > 2 || rounds[1].asked > 2) bad('a phone that drops the word was asked for it ' + rounds[0].asked + ' and ' + rounds[1].asked + ' times; the voice fallback should stop at once');
  if (rounds[2].asked !== 0) bad('after two misses on a page the word was still asked for (' + rounds[2].asked + ' times)');
  await pause(t, 2000);
  if (!(await t.evaluate(() => document.getElementById('wp1-audioBtn').classList.contains('so-invite')))) bad('Hear the word stopped pulsing by itself before it was tapped');
  await t.evaluate(() => { __said.length = 0; });
  await t.click('#wp1-audioBtn', { force: true }); await pause(t, 700);
  const tapped = await t.evaluate(() => ({ said: __said.length, pulsing: document.getElementById('wp1-audioBtn').classList.contains('so-invite') }));
  if (!tapped.said) bad('tapping Hear the word on a phone that drops other speech was not heard');
  if (tapped.pulsing) bad('Hear the word kept pulsing after it was tapped');
  if (t.errs.length) t.errs.forEach(e => bad('tap-only voice: ' + e));
  await t.close2();

  // 5. iPhone and iPad: no Sound it out at all, Next only shows the word, and
  //    Hear the word still works. (Tested on an iPhone: the voice drops the
  //    word, and once it has spoken the recordings stop playing.)
  for (const ua of ['iphone', 'ipad']) {
    const p = await openHome(ctx, 'tapOnly', ua);
    await p.click('.nav-tab.sec-words1'); await pause(p, 200);
    const shown = await p.evaluate(() => [!document.getElementById('wp1-soBtn').hidden, !document.getElementById('wp1-soBtn').hidden]);
    await p.evaluate(() => { __asked.length = 0; });
    await p.click('#wp1-next', { force: true }); await pause(p, 700);
    const s = await p.evaluate(() => ({ btn: !document.getElementById('wp1-soBtn').hidden, run: document.querySelectorAll('.so-lit,.so-blend,.so-btn.speaking').length, asked: __asked.length }));
    if (s.btn) bad(ua + ': the Sound it out button is shown');
    if (s.run || s.asked) bad(ua + ': Next started a run or asked the voice for something (' + s.run + ' lit, ' + s.asked + ' asked)');
    await p.evaluate(() => { __said.length = 0; });
    await p.click('#wp1-audioBtn', { force: true }); await pause(p, 600);
    if (!(await p.evaluate(() => __said.length))) bad(ua + ': Hear the word was not heard');
    p.errs.forEach(e => bad(ua + ': ' + e));
    await p.close2();
  }
});

check('wordlines', 'Sentences and Speaking: a spelled name is said letter by letter with pauses, and a word is marked only when the phone reports it', async ctx => {
  const spelled = await openHome(ctx, 'talks');
  // 1. What counts as a spelled name, and what does not.
  const seg = await spelled.evaluate(() => {
    const letters = t => spellSegments(t).filter(s => s.letter).map(s => s.text).join('');
    return {
      dash: letters('I spell my name D-A-V-I-D.'),
      comma: letters('My name is spelled D, A, V, I, D.'),
      two: letters('Say A-B now'), shirt: letters('He wears a T-shirt'),
      plain: letters('My name is David Johnson.'), mr: letters('Mr A Smith lives here'),
      pieces: spellSegments('I spell my name D-A-V-I-D.').map(s => s.text)
    };
  });
  if (seg.dash !== 'DAVID') bad('"D-A-V-I-D" is split into "' + seg.dash + '" instead of D A V I D');
  if (seg.comma !== 'DAVID') bad('"D, A, V, I, D" is split into "' + seg.comma + '"');
  if (seg.two || seg.shirt || seg.plain || seg.mr) bad('ordinary text was taken for a spelled name: ' + JSON.stringify([seg.two, seg.shirt, seg.plain, seg.mr]));
  say('  pieces: ' + JSON.stringify(seg.pieces));

  // 2. Said letter by letter, by the letter's name, with a pause after each.
  await spelled.click('.nav-tab.sec-sentences'); await pause(spelled, 300);
  await spelled.evaluate(() => {
    const row = [...document.querySelectorAll('.sentence-row')].find(r => /D-A-V-I-D/.test(r.textContent));
    window.__row = row; row.querySelector('.sentence-play-btn').click();
  });
  await pause(spelled, 7000);
  const said = await spelled.evaluate(() => __said.map(s => ({ t: s.text, at: s.at })));
  const names = said.map(s => s.t);
  say('  said: ' + JSON.stringify(names));
  const want = ['I spell my name', 'dee', 'ay', 'vee', 'eye', 'dee'];
  if (want.some((w, i) => !names[i] || names[i].replace(/\s+$/, '') !== w)) bad('a spelled name was not said as I spell my name / dee / ay / vee / eye / dee: ' + JSON.stringify(names));
  const gaps = said.slice(1, 6).map((s, i, a) => i ? s.at - a[i - 1].at : null).filter(x => x);
  if (gaps.some(g => g < 600)) bad('letters of a spelled name followed each other with too little pause: ' + gaps.join(', ') + ' ms between starts');
  if (spelled.errs.length) spelled.errs.forEach(e => bad('Sentences: ' + e));
  await spelled.close2();

  // 3. A word is marked only when the phone reports where words start. A
  //    phone that does not report them gets no mark, never a guessed one.
  for (const [kind, expectMarks] of [['talks', true], ['silent', false]]) {
    const p = await openHome(ctx, kind);
    await p.click('.nav-tab.sec-sentences'); await pause(p, 300);
    await p.evaluate(() => { __ev.length = 0; document.querySelector('.sentence-row .sentence-play-btn').click(); });
    await pause(p, 3200);
    const ev = await p.evaluate(() => ({ marks: __ev.filter(e => e.k === 'word').map(e => e.t), spoken: document.querySelector('.sentence-row .sentence-text').textContent.trim(), left: document.querySelectorAll('.sentence-text .sw.on').length }));
    say('  ' + kind + ' voice: marked ' + JSON.stringify(ev.marks));
    if (expectMarks) {
      const words = ev.spoken.split(/\s+/).filter(Boolean);
      if (ev.marks.length < 2 || ev.marks[0] !== words[0]) bad('a phone that reports words did not mark the first word of "' + ev.spoken + '": ' + JSON.stringify(ev.marks));
      let at = -1; ev.marks.forEach(m => { const i = words.indexOf(m, at + 1); if (i < 0) bad('a marked word is out of order or not in the line: ' + m); else at = i; });
    } else if (ev.marks.length) bad('a phone that reports no word positions was shown marks anyway: ' + JSON.stringify(ev.marks));
    if (ev.left) bad(kind + ' voice: a word was still marked after the line ended');
    p.errs.forEach(e => bad(kind + ' voice: ' + e));
    await p.close2();
  }
});

check('homefx', 'Alphabet and Letter Sounds: the small letter fits its card, and the letter that makes the sound is marked in every example word', async ctx => {
  const p = await openHome(ctx, 'talks');
  const a = await p.evaluate(() => {
    const cards = [...document.querySelectorAll('.alpha-card')];
    cards.forEach(c => c.classList.add('playing'));
    return cards.map(c => ({ l: c.querySelector('.alpha-letter').firstChild.textContent,
      low: (c.querySelector('.alpha-letter .low') || {}).textContent, over: c.scrollWidth > c.clientWidth + 1 }));
  });
  say('  ' + a.length + ' alphabet cards');
  if (a.length !== 26) bad('the alphabet has ' + a.length + ' cards, not 26');
  a.forEach(c => {
    if (c.low !== c.l.toLowerCase()) bad('the card for ' + c.l + ' shows "' + c.low + '" as its small letter');
    if (c.over) bad('the card for ' + c.l + ' is too narrow for the capital and the small letter together');
  });
  await p.click('.nav-tab.sec-sounds'); await pause(p, 300);
  const s = await p.evaluate(() => [...document.querySelectorAll('.example-pill')].map(x => {
    const m = x.querySelector('.pl'); const word = x.children[1] && x.children[1].textContent;
    return { word, mark: m && m.textContent, block: x.closest('.letter-block').querySelector('.letter-block-letter').textContent };
  }));
  say('  ' + s.length + ' example words');
  s.forEach(w => {
    if (!w.mark) bad('"' + w.word + '" under ' + w.block + ' has no letter marked');
    else if (!w.word.toLowerCase().includes(w.mark.toLowerCase())) bad('the mark in "' + w.word + '" is "' + w.mark + '", which is not in the word');
    else if (w.mark.toLowerCase() !== w.block.toLowerCase() && w.mark.toLowerCase() !== 'ar') bad('"' + w.word + '" under ' + w.block + ' marks "' + w.mark + '"');
  });
  if (s.some(w => !w.word)) bad('an example word has lost its text');
  p.errs.forEach(e => bad('home page: ' + e));
  await p.close2();
});

check('gamefx', 'Game answers: points count to the right figure and never over a wrong answer, the jingle comes before the confetti, and the last screen counts right answers', async ctx => {
  const page = await openApp(ctx.browser, ctx.base, 'signs');
  const setup = () => page.evaluate(() => { soloMode = true; document.getElementById('solo-q-limit').value = '10'; startSoloGame(); });
  await setup(); await page.waitForTimeout(300);

  // 1. Right, then wrong straight after: the count of the right one must not
  //    write over the wrong one ("+2470 points" on a miss).
  const quick = await page.evaluate(async () => {
    window.__order = []; const pj = playCorrectJingle, bc = burstConfetti;
    playCorrectJingle = function () { __order.push('jingle'); return pj.apply(this, arguments); };
    burstConfetti = function () { __order.push('burst'); return bc.apply(this, arguments); };
    const q = currentStudentQ; answered = true; clearInterval(studentTimerInt);
    showSoloResult(q.answer, q.answer, 10, false);
    const order = __order.slice();
    await new Promise(r => setTimeout(r, 120));
    answered = true; showSoloResult('zzzz', q.answer, 10, false);
    await new Promise(r => setTimeout(r, 1500));
    return { order, pts: document.getElementById('result-points').textContent, total: document.getElementById('result-total').textContent };
  });
  say('  right then wrong: ' + JSON.stringify(quick));
  if (quick.order[0] !== 'jingle') bad('the jingle is not started before the confetti is drawn: ' + quick.order.join(', '));
  if (quick.pts !== 'No points this round') bad('a wrong answer shown straight after a right one reads "' + quick.pts + '"');

  // 2. A right answer: the count ends on exactly the points the total gained.
  const right = await page.evaluate(async () => {
    const q = soloQuestions[soloQIdx]; const before = myScore; answered = true;
    showSoloResult(q.answer, q.answer, 10, false);
    await new Promise(r => setTimeout(r, 1500));
    return { gained: myScore - before, pts: document.getElementById('result-points').textContent, total: document.getElementById('result-total').textContent, myScore };
  });
  const shown = Number((right.pts.match(/\+(\d+)/) || [])[1]);
  if (shown !== right.gained) bad('the points shown (' + right.pts + ') are not the points gained (' + right.gained + ')');
  if (right.total !== 'Your total: ' + right.myScore + ' pts') bad('the total shown (' + right.total + ') is not the score (' + right.myScore + ')');

  // 3. The last screen: right answers counted, a burst only at 7 in 10 or better.
  for (const [rightN, burst] of [[7, true], [4, false]]) {
    await setup(); await page.waitForTimeout(200);
    const fin = await page.evaluate(async rightN => {
      const bc = burstConfetti; window.__bursts = 0; burstConfetti = function () { __bursts++; return bc.apply(this, arguments); };
      for (let i = 0; i < 10; i++) {
        soloQIdx = i; currentStudentQ = soloQuestions[i]; answered = true; clearInterval(studentTimerInt);
        showSoloResult(i < rightN ? currentStudentQ.answer : 'zzzz', currentStudentQ.answer, 10, false);
      }
      __bursts = 0; showSoloFinal();
      await new Promise(r => setTimeout(r, 2200));
      return { text: document.getElementById('solo-final-right').textContent, bursts: __bursts, pts: document.getElementById('solo-final-pts').textContent, score: myScore };
    }, rightN);
    say('  ' + rightN + ' right of 10: ' + JSON.stringify(fin));
    if (fin.text !== rightN + ' of 10 right') bad(rightN + ' right answers shown as "' + fin.text + '"');
    if (!!fin.bursts !== burst) bad(rightN + ' of 10 right: ' + (fin.bursts ? 'a burst was drawn' : 'no burst') + ', expected ' + (burst ? 'one' : 'none'));
    if (fin.pts !== '⭐' + fin.score) bad('the final points show "' + fin.pts + '", not ⭐' + fin.score);
  }
  [...new Set(page.errs)].forEach(e => bad('game: ' + e));
  await page.close();

  // 4. A phone set to reduce motion gets the final figures at once, no burst.
  const rm = await ctx.browser.newContext({ reducedMotion: 'reduce', viewport: { width: 420, height: 860 } });
  const rp = await rm.newPage(); const errs = [];
  rp.on('pageerror', e => errs.push(e.message));
  await rp.goto(ctx.base + '/game.html?mode=solo&game=signs', { waitUntil: 'domcontentloaded' });
  await rp.waitForFunction(() => typeof ACSF_POOL !== 'undefined'); await rp.waitForTimeout(300);
  const red = await rp.evaluate(() => {
    soloMode = true; startSoloGame();
    const q = currentStudentQ; answered = true; clearInterval(studentTimerInt);
    showSoloResult(q.answer, q.answer, 10, false);
    return { pts: document.getElementById('result-points').textContent, canvas: (document.getElementById('confettiCanvas') || {style: {}}).style.display };
  });
  if (!/^\+\d+ points/.test(red.pts) || /\+0 /.test(red.pts)) bad('reduced motion: the points were not final at once: ' + red.pts);
  if (red.canvas === 'block') bad('reduced motion: confetti was drawn');
  errs.forEach(e => bad('reduced motion: ' + e));
  await rm.close();
});

/* -------------------------------------------------------------------- main */

async function main() {
  const args = process.argv.slice(2);
  if (args[0] === 'list' || args[0] === '--help' || args[0] === '-h') {
    say('checks:');
    Object.keys(CHECKS).forEach(k => say('  ' + k.padEnd(10) + CHECKS[k].blurb));
    say('  probe <bank> [n]  print real questions from a bank');
    return 0;
  }
  const { chromium } = loadPlaywright();
  const server = await serve();
  let browser;
  try {
    browser = await chromium.launch();
  } catch (e) {
    console.error('Cannot launch Chromium: ' + e.message +
                  '\nInstall it with:  npx playwright install chromium');
    await server.close();
    return 2;
  }
  const page = await openApp(browser, server.base, 'signs');
  const ctx = { browser, page, base: server.base };
  let code = 0;
  try {
    if (args[0] === 'probe') {
      await probe(ctx, args[1], Number(args[2]) || 8);
    } else {
      const wanted = args.length ? args : Object.keys(CHECKS);
      const unknown = wanted.filter(w => !CHECKS[w]);
      if (unknown.length) {
        console.error('Unknown check: ' + unknown.join(', ') +
                      '\nTry: node tools/checks/check.js list');
        code = 2;
      } else {
        for (const name of wanted) {
          PROBLEMS = [];
          say('\n== ' + name + ': ' + CHECKS[name].blurb);
          try {
            await CHECKS[name].fn(ctx);
          } catch (e) {
            bad(name + ' threw: ' + (e && e.stack ? e.stack.split('\n')[0] : e));
          }
          if (PROBLEMS.length) {
            code = 1;
            PROBLEMS.forEach(p => say('  FAIL  ' + p));
            say('  ' + PROBLEMS.length + ' problem' + (PROBLEMS.length === 1 ? '' : 's'));
          } else {
            say('  ok');
          }
        }
        // Anything the app logged while the checks ran belongs to whoever
        // changed it last, so it fails too.
        if (ctx.page.errs.length) {
          code = 1;
          say('\n== the page itself logged errors while the checks ran');
          [...new Set(ctx.page.errs)].forEach(e => say('  FAIL  ' + e));
        }
        say('\n' + (code ? 'FAILED' : 'all checks passed'));
      }
    }
  } finally {
    await browser.close();
    await server.close();
  }
  return code;
}

main().then(c => process.exit(c)).catch(e => { console.error(e); process.exit(2); });
