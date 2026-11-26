// Neon Abyss v0.1.0 — headless browser render check.
// Serves the game dir over local HTTP, loads it in a headless
// browser, and asserts the M1 core, by hook and by eye:
//   - the menu renders over a LIVE 3D demo (the solver plays floor
//     1 behind the menu), with no version/engine text anywhere the
//     player can see, one clear primary Play action, and 3 floor
//     cards
//   - Play starts floor 1 with the HUD; stepping moves the delver
//     ON SCREEN, advances the turn, and the chaser visibly responds
//     (screen-space asserted — the Drift M2 lesson); the HUD
//     HP/shards/key/turn readouts follow
//   - named denied cues: wall step and locked-exit step name the
//     reason (Tide lesson), never silence; queue-full names itself
//   - the autopilot (solver bot) clears floor 1 and floor 3 in the
//     real browser, the complete screen shows score + parts + rank,
//     the best score is saved, floor 2 unlocks
//   - pause focuses Resume; Enter resumes
//   - ?floor=3 jumps straight into floor 3 (the playtest path)
//   - feel state returns to rest; shake/flash/music toggles work;
//     the FPS guard steps the DPR cap down on a 2x-DPI page
//   - portrait layout fits with the HUD visible
//   - zero console errors and zero page errors
//
// Run: node tests/render-check.js (chromium headless shell; Three.js
// is fulfilled from a local curl cache via page.route so the check
// does not depend on CDN reachability from the browser — the
// shipped game still loads Three.js from the CDN, same setup as
// neon-tumble).
import http from 'node:http';
import fs from 'node:fs';
import path from 'node:path';
import os from 'node:os';
import { fileURLToPath } from 'node:url';
import { createRequire } from 'node:module';
import { execFile } from 'node:child_process';

const GAME_DIR = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');
const SHOTS_DIR = path.join(os.tmpdir(), 'neon-abyss-render-check');
const THREE_URL = 'https://cdn.jsdelivr.net/npm/three@0.160.0/build/three.module.js';
const THREE_CACHE = path.join(os.tmpdir(), 'neon-abyss-three-0.160.0.module.js');

async function fetchThreeModule() {
  try {
    const st = fs.statSync(THREE_CACHE);
    if (st.size > 100000) return THREE_CACHE;
  } catch { /* not cached yet */ }
  const tumbleCache = path.join(os.tmpdir(), 'neon-tumble-three-0.160.0.module.js');
  try {
    const st = fs.statSync(tumbleCache);
    if (st.size > 100000) { fs.copyFileSync(tumbleCache, THREE_CACHE); return THREE_CACHE; }
  } catch { /* fall through to curl */ }
  await new Promise((resolve, reject) => {
    execFile('curl', ['-s', '-o', THREE_CACHE, THREE_URL], (err) => (err ? reject(err) : resolve()));
  });
  const st = fs.statSync(THREE_CACHE);
  if (st.size < 100000) throw new Error('downloaded Three.js module is unexpectedly small');
  return THREE_CACHE;
}

const MIME = {
  '.html': 'text/html',
  '.js': 'text/javascript',
  '.css': 'text/css',
  '.svg': 'image/svg+xml',
  '.json': 'application/json',
};
function findHeadlessShell() {
  const base = path.join(os.homedir(), '.cache', 'ms-playwright');
  try {
    for (const entry of fs.readdirSync(base)) {
      const candidate = path.join(base, entry, 'chrome-headless-shell-linux64', 'chrome-headless-shell');
      if (fs.existsSync(candidate)) return candidate;
    }
  } catch { /* cache dir missing */ }
  return null;
}
function loadPlaywright() {
  const require = createRequire(import.meta.url);
  const candidates = [
    '../node_modules/playwright-core',
    '../../neon-surge/node_modules/playwright-core',
    '../../neon-hexfall/node_modules/playwright-core',
  ];
  for (const c of candidates) {
    try { return require(fileURLToPath(new URL(c, import.meta.url))); } catch { /* try next */ }
  }
  throw new Error('playwright-core not found (looked in neon-abyss, neon-surge and neon-hexfall node_modules)');
}

const server = http.createServer((req, res) => {
  const urlPath = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
  const file = path.join(GAME_DIR, urlPath === '/' ? 'index.html' : urlPath);
  if (!file.startsWith(GAME_DIR) || !fs.existsSync(file) || fs.statSync(file).isDirectory()) {
    res.writeHead(404);
    res.end('not found');
    return;
  }
  res.writeHead(200, { 'content-type': MIME[path.extname(file)] || 'application/octet-stream' });
  fs.createReadStream(file).pipe(res);
});
await new Promise((resolve) => server.listen(0, '127.0.0.1', resolve));
const port = server.address().port;

const { chromium } = loadPlaywright();
const errors = [];
const failures = [];
function check(name, cond, extra) {
  if (cond) console.log('  PASS ' + name);
  else { failures.push(name); console.error('  FAIL ' + name + (extra !== undefined ? ' — ' + extra : '')); }
}

let browser;
try {
  const cached = await fetchThreeModule();
  const executablePath = findHeadlessShell();
  browser = await chromium.launch({
    ...(executablePath ? { executablePath } : {}),
    args: ['--no-sandbox', '--use-angle=swiftshader', '--enable-unsafe-swiftshader', '--autoplay-policy=no-user-gesture-required'],
  });
  fs.mkdirSync(SHOTS_DIR, { recursive: true });

  async function newPage(context, tag) {
    const page = await context.newPage();
    page.on('console', (msg) => { if (msg.type() === 'error') errors.push(`${tag} console: ${msg.text()}`); });
    page.on('pageerror', (err) => errors.push(`${tag} pageerror: ${String(err)}`));
    await page.route(THREE_URL, (route) => route.fulfill({ path: cached }));
    return page;
  }

  // --- menu ---------------------------------------------------------------
  const context = await browser.newContext({ viewport: { width: 1280, height: 720 }, timezoneId: 'Asia/Bangkok' });
  const page = await newPage(context, 'menu');
  await page.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page.waitForFunction(() => window.__abyss, null, { timeout: 30000 });
  await page.waitForTimeout(1500);
  const menuText = await page.evaluate(() => document.body.innerText);
  check('menu shows the game title', /NEON\s*ABYSS/i.test(menuText));
  check('menu has one clear primary Play action', await page.evaluate(() => {
    const b = document.getElementById('btn-play');
    return b && !b.classList.contains('hidden') && b.textContent.includes('Play');
  }));
  check('no version text on the player-facing menu', !/v0\.1\.0|0\.1\.0/.test(menuText), menuText.slice(0, 200));
  check('no engine text on the player-facing menu', !/three\.js|canvas 2d|webgl/i.test(menuText));
  check('menu lists 3 floors', await page.evaluate(() => window.__abyss.floors.length === 3));
  const demo1 = await page.evaluate(() => window.__abyss.info());
  check('live demo delver exists behind the menu', demo1.phase === 'menu' && demo1.x !== null, JSON.stringify(demo1));
  await page.waitForTimeout(4000);
  const demo2 = await page.evaluate(() => window.__abyss.info());
  check('live demo plays behind the menu (delver moves / demo steps)',
    demo1.x !== demo2.x || demo1.y !== demo2.y || demo1.demoStep !== demo2.demoStep,
    `(${demo1.x},${demo1.y},step ${demo1.demoStep}) -> (${demo2.x},${demo2.y},step ${demo2.demoStep})`);
  await page.screenshot({ timeout: 120000, path: path.join(SHOTS_DIR, 'menu-1280x720.png') });
  console.log('render-check: menu shot captured');

  // --- floor select ---------------------------------------------------------
  await page.click('#btn-floors');
  await page.waitForFunction(() => !document.getElementById('floors').classList.contains('hidden'), null, { timeout: 5000 });
  check('floor select shows 3 floor cards', await page.evaluate(() => document.querySelectorAll('#floor-grid .track-card').length === 3));
  check('floor 1 unlocked, floors 2-3 locked on a fresh save', await page.evaluate(() => {
    const cards = [...document.querySelectorAll('#floor-grid .track-card')];
    return !cards[0].disabled && cards.slice(1).every((c) => c.disabled);
  }));
  check('locked cards show no rank badge', await page.evaluate(() => {
    const cards = [...document.querySelectorAll('#floor-grid .track-card')];
    return cards.slice(1).every((c) => !c.querySelector('.tc-rank') && c.textContent.includes('Locked'));
  }));
  await page.screenshot({ timeout: 120000, path: path.join(SHOTS_DIR, 'floors-1280x720.png') });
  await page.click('#btn-floors-back');
  await page.waitForFunction(() => window.__abyss.state.phase === 'menu', null, { timeout: 5000 });

  // --- play: screen-space step + turn advance + enemy response + autopilot --
  await page.click('#btn-play');
  await page.waitForFunction(() => window.__abyss.state.phase === 'playing', null, { timeout: 5000 });
  check('Play starts floor 1', await page.evaluate(() => window.__abyss.state.floorId === 1));
  check('HUD is visible while playing', await page.evaluate(() => !document.getElementById('hud').classList.contains('hidden')));
  const audio = await page.evaluate(() => window.__abyss.audio());
  check('music loop runs after Play (audio live, scheduler on)', audio.hasAudio && audio.musicOn && audio.musicPlaying, JSON.stringify(audio));
  await page.waitForTimeout(700); // ready beat
  const before = await page.evaluate(() => window.__abyss.info());
  await page.evaluate(() => window.__abyss.step('E'));
  await page.waitForFunction(() => window.__abyss.info().turns === 1, null, { timeout: 5000 });
  await page.waitForTimeout(500);
  const after = await page.evaluate(() => window.__abyss.info());
  check('screen space: stepping moves the delver ON SCREEN',
    Math.hypot(after.delverScreen.x - before.delverScreen.x, after.delverScreen.y - before.delverScreen.y) > 20,
    `(${before.delverScreen.x.toFixed(0)},${before.delverScreen.y.toFixed(0)}) -> (${after.delverScreen.x.toFixed(0)},${after.delverScreen.y.toFixed(0)})`);
  check('the turn advanced and the chaser responded (moved toward the delver)',
    after.turns === 1 && (after.enemies[0].x !== before.enemies[0].x || after.enemies[0].y !== before.enemies[0].y),
    `chaser (${before.enemies[0].x},${before.enemies[0].y}) -> (${after.enemies[0].x},${after.enemies[0].y})`);
  check('HUD turn counter follows the step', await page.evaluate(() =>
    document.getElementById('hud-turns').textContent.includes('Turn 1')));
  check('HUD names HP, shards and key state', await page.evaluate(() =>
    document.getElementById('hud-hp-left').textContent.includes('6/6') &&
    document.getElementById('hud-shards').textContent.includes('Shards 0/1') &&
    document.getElementById('hud-key').textContent.includes('Key')));
  check('step bundle fired (step counter)', await page.evaluate(() => window.__abyss.feel().fxCounts.step >= 1));
  check('HP bar is full at 6/6', await page.evaluate(() => {
    const w = parseFloat(document.getElementById('hud-hp-fill').style.width);
    return w > 99;
  }), await page.evaluate(() => document.getElementById('hud-hp-fill').style.width));
  // Restart fresh for the autopilot clear.
  await page.evaluate(() => window.__abyss.startFloor(1));
  await page.evaluate(() => window.__abyss.autopilot(true));
  await page.screenshot({ timeout: 120000, path: path.join(SHOTS_DIR, 'gameplay-1280x720.png') });
  console.log('render-check: gameplay shot captured');
  await page.waitForFunction(() => window.__abyss.feel().fxCounts.shard >= 1, null, { timeout: 60000 });
  const fxShard = await page.evaluate(() => window.__abyss.feel());
  check('shard bundle fired (shard counter, sparks alive)', fxShard.fxCounts.shard >= 1 && fxShard.particlesAlive > 0, JSON.stringify(fxShard.fxCounts));
  check('music lift rises with shards collected', await page.evaluate(() => window.__abyss.audio().lift >= 2));
  await page.waitForFunction(() => window.__abyss.state.phase === 'complete', null, { timeout: 120000 });
  const final = await page.evaluate(() => window.__abyss.state.run);
  check('autopilot (solver bot) clears floor 1 in the real browser', final.phase === 'won' && final.floor.id === 1, JSON.stringify({ phase: final.phase, turns: final.turns }));
  check('complete screen shows the score', await page.evaluate(() => /Score \d/.test(document.getElementById('complete-score').textContent)));
  check('complete screen names the score parts', await page.evaluate(() =>
    /Clear 1000 \+ Shards \d+ \+ HP kept \d+ \+ Efficiency \d+ = \d+/.test(document.getElementById('complete-parts').textContent)),
    await page.evaluate(() => document.getElementById('complete-parts').textContent));
  check('complete screen shows the clear rank badge', await page.evaluate(() =>
    /^RANK [SAB]$/.test(document.getElementById('complete-rank').textContent.trim())));
  check('solve bundle fired (won counter)', await page.evaluate(() => window.__abyss.feel().fxCounts.won >= 1));
  check('best score is saved after the clear', await page.evaluate(() => {
    const s = window.__abyss.save;
    return s.best && s.best[1] && s.best[1].score > 0;
  }));
  check('clearing floor 1 unlocks floor 2', await page.evaluate(() => window.__abyss.save.unlocked >= 2));
  check('rank is saved per floor (best.rank set)', await page.evaluate(() =>
    ['S', 'A', 'B'].includes(window.__abyss.save.best[1].rank)));
  check('rank badge is not clipped under the Next button', await page.evaluate(() => {
    const r = document.getElementById('complete-rank').getBoundingClientRect();
    const b = document.getElementById('btn-next').getBoundingClientRect();
    return r.height > 0 && r.bottom <= b.top + 1;
  }));
  await page.keyboard.press('r');
  await page.waitForFunction(() => window.__abyss.state.phase === 'playing' && window.__abyss.info().turns === 0, null, { timeout: 5000 });
  check('R restarts the floor from the complete screen', true);
  await page.evaluate(() => window.__abyss.quitToMenu());
  await page.waitForFunction(() => window.__abyss.state.phase === 'menu', null, { timeout: 5000 });
  await page.waitForTimeout(2500);
  const feelRest = await page.evaluate(() => window.__abyss.feel());
  check('feel state returns to rest (trauma 0, timeScale 1, flash 0)',
    feelRest.trauma === 0 && feelRest.timeScale === 1 && feelRest.flashT === 0,
    JSON.stringify(feelRest));
  check('floor card shows the saved rank badge', await page.evaluate(() => {
    const card = document.querySelector('#floor-select .track-card');
    const badge = card && card.querySelector('.tc-rank');
    return badge && /^RANK [SAB]$/.test(badge.textContent.trim()) && /rank-[SAB]/.test(badge.className);
  }));
  check('menu line carries the rank tally', await page.evaluate(() =>
    /Ranks S×\d+ A×\d+ B×\d+/.test(document.getElementById('menu-best').textContent)),
    await page.evaluate(() => document.getElementById('menu-best').textContent));
  await context.close();

  // --- pause + wall/locked-exit denied cues + queue-full -------------------
  const context2 = await browser.newContext({ viewport: { width: 1280, height: 720 }, timezoneId: 'Asia/Bangkok' });
  const page2 = await newPage(context2, 'pause');
  await page2.goto(`http://127.0.0.1:${port}/?floor=1`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page2.waitForFunction(() => window.__abyss, null, { timeout: 30000 });
  await page2.waitForFunction(() => window.__abyss.state.phase === 'playing', null, { timeout: 5000 });
  check('?floor=1 jumps straight into floor 1', await page2.evaluate(() => window.__abyss.state.floorId === 1));
  await page2.evaluate(() => window.__abyss.pause());
  await page2.waitForFunction(() => window.__abyss.state.phase === 'paused', null, { timeout: 5000 });
  check('pause shows the pause screen with Resume focused', await page2.evaluate(() => document.activeElement && document.activeElement.id === 'btn-resume'));
  await page2.keyboard.press('Enter');
  await page2.waitForFunction(() => window.__abyss.state.phase === 'playing', null, { timeout: 5000 });
  check('Enter resumes the run', true);
  // Wall denied cue: floor 1 wall at (5,2); stand at (4,2) via steps
  // E,E,E,S then step E into the wall.
  await page2.waitForTimeout(700);
  await page2.evaluate(() => { const A = window.__abyss; A.step('E'); A.step('E'); A.step('E'); A.step('S'); });
  await page2.waitForFunction(() => window.__abyss.info().turns === 4, null, { timeout: 15000 });
  await page2.waitForTimeout(500);
  await page2.evaluate(() => window.__abyss.step('E'));
  await page2.waitForFunction(() => window.__abyss.info().lastDenied === 'wall', null, { timeout: 10000 });
  check('wall step is denied by name and spends no turn', await page2.evaluate(() =>
    window.__abyss.info().turns === 4 && document.getElementById('hud-toast').textContent.includes('Wall')));
  check('wall bundle fired (wall counter, not generic denied)', await page2.evaluate(() => window.__abyss.feel().fxCounts.wall >= 1));
  // Locked-exit denied cue: fresh floor 1, walk to north of the
  // exit (4,5): E,E,S,S,S,E reaches (4,4) in 6 turns (probe-verified
  // against the sim — the southern route gets body-blocked by the
  // chaser), then S onto the locked exit.
  await page2.evaluate(() => window.__abyss.startFloor(1));
  await page2.waitForTimeout(700);
  await page2.evaluate(() => { const A = window.__abyss; for (const d of ['E', 'E', 'S', 'S', 'S', 'E']) A.step(d); });
  await page2.waitForFunction(() => window.__abyss.info().turns === 6, null, { timeout: 20000 });
  await page2.waitForTimeout(500);
  await page2.evaluate(() => window.__abyss.step('S'));
  await page2.waitForFunction(() => window.__abyss.info().lastDenied === 'exitlocked', null, { timeout: 10000 });
  check('locked-exit step names what is missing (key + shards)', await page2.evaluate(() => {
    const t = document.getElementById('hud-toast').textContent;
    return t.includes('Exit locked') && t.includes('key') && t.includes('shard');
  }), await page2.evaluate(() => document.getElementById('hud-toast').textContent));
  check('locked-exit step spends no turn', await page2.evaluate(() => window.__abyss.info().turns === 6));
  check('exitlocked bundle fired (exitlocked counter)', await page2.evaluate(() => window.__abyss.feel().fxCounts.exitlocked >= 1));
  // Queue-full: 8 steps fired in one batch overflow the cap-6 queue.
  await page2.evaluate(() => window.__abyss.startFloor(1));
  await page2.waitForTimeout(700);
  await page2.evaluate(() => { const A = window.__abyss; for (let i = 0; i < 8; i++) A.step('E'); });
  check('queue-full drop names the reason (toast, never silence)', await page2.evaluate(() =>
    window.__abyss.info().lastDenied === 'queuefull' &&
    document.getElementById('hud-toast').textContent.includes('Too fast')));
  check('queue-full bundle fired (queuefull counter)', await page2.evaluate(() => window.__abyss.feel().fxCounts.queuefull >= 1));
  await context2.close();

  // --- ?floor=3 playtest path ----------------------------------------------
  const context3 = await browser.newContext({ viewport: { width: 1280, height: 720 }, timezoneId: 'Asia/Bangkok' });
  const page3 = await newPage(context3, 'floor3');
  await page3.goto(`http://127.0.0.1:${port}/?floor=3`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await page3.waitForFunction(() => window.__abyss, null, { timeout: 30000 });
  await page3.waitForFunction(() => window.__abyss.state.phase === 'playing', null, { timeout: 5000 });
  check('?floor=3 jumps straight into floor 3', await page3.evaluate(() => window.__abyss.state.floorId === 3));
  const c3 = await page3.evaluate(() => window.__abyss.info());
  check('floor 3 has 3 shards and 3 enemies', c3.shardsTotal === 3 && c3.enemiesAlive === 3, JSON.stringify({ s: c3.shardsTotal, e: c3.enemiesAlive }));
  await page3.evaluate(() => window.__abyss.autopilot(true));
  await page3.waitForFunction(() => window.__abyss.state.phase === 'complete', null, { timeout: 240000 });
  check('autopilot clears floor 3 (all shards + key + exit)', await page3.evaluate(() => window.__abyss.state.run.phase === 'won'));
  check('last-floor complete screen hides Next, titles All Floors Clear', await page3.evaluate(() =>
    document.getElementById('btn-next').classList.contains('hidden') &&
    document.getElementById('complete-title').textContent === 'All Floors Clear'));
  await page3.screenshot({ timeout: 120000, path: path.join(SHOTS_DIR, 'floor3-1280x720.png') });
  console.log('render-check: floor 3 shot captured');
  await context3.close();

  // --- toggles + FPS guard ---------------------------------------------------
  const contextG = await browser.newContext({ viewport: { width: 1280, height: 720 }, timezoneId: 'Asia/Bangkok' });
  const pageG = await newPage(contextG, 'fps-guard');
  await pageG.goto(`http://127.0.0.1:${port}/`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await pageG.waitForFunction(() => window.__abyss, null, { timeout: 30000 });
  await pageG.evaluate(() => window.__abyss.setFlash(false));
  check('flash toggle turns flashing off (persisted)', await pageG.evaluate(() => window.__abyss.feel().flashEnabled === false && window.__abyss.save.settings.flash === false));
  await pageG.evaluate(() => window.__abyss.setFlash(true));
  await pageG.evaluate(() => window.__abyss.setMusic(false));
  check('music toggle stops the loop', await pageG.evaluate(() => window.__abyss.audio().musicPlaying === false));
  await pageG.evaluate(() => window.__abyss.setMusic(true));
  await pageG.evaluate(() => window.__abyss.setShake(0));
  check('shake slider at 0 gates the shake (amplitude 0)', await pageG.evaluate(() => {
    const f = window.__abyss.feel();
    return f.shakeSetting === 0 && f.shakeAmp === 0;
  }));
  await pageG.evaluate(() => window.__abyss.setShake(1));
  check('shake slider restores to 100%', await pageG.evaluate(() => window.__abyss.feel().shakeSetting === 1));
  await pageG.evaluate(() => window.__abyss.setTextSize('large'));
  check('large text applies the text-large body class and persists',
    await pageG.evaluate(() => document.body.classList.contains('text-large') && window.__abyss.save.settings.textSize === 'large'));
  await pageG.evaluate(() => window.__abyss.setContrast(true));
  check('high contrast applies the high-contrast body class and persists',
    await pageG.evaluate(() => document.body.classList.contains('high-contrast') && window.__abyss.save.settings.contrast === true));
  await pageG.evaluate(() => { window.__abyss.setTextSize('normal'); window.__abyss.setContrast(false); });
  check('accessibility toggles switch back off',
    await pageG.evaluate(() => !document.body.classList.contains('text-large') && !document.body.classList.contains('high-contrast')));
  // HUD shows current state only: after a restart the readouts are
  // back to the fresh floor state, never a stale value.
  await pageG.evaluate(() => window.__abyss.startFloor(1));
  check('HUD resets on restart (no stale max)',
    await pageG.evaluate(() => document.getElementById('hud-hp-left').textContent.includes('6/6') &&
      document.getElementById('hud-shards').textContent.includes('Shards 0/1') &&
      document.getElementById('hud-turns').textContent.includes('Turn 0')));
  await pageG.waitForTimeout(1200);
  check('perf readout names fps and render scale',
    await pageG.evaluate(() => /\d+ fps · render scale [\d.]+x/.test(document.getElementById('perf-line').textContent)),
    await pageG.evaluate(() => document.getElementById('perf-line').textContent));
  check('fps hook reports the guard state',
    await pageG.evaluate(() => { const f = window.__abyss.fps(); return typeof f.fps === 'number' && f.dprCap === 2 && f.guardActive === false; }));
  const backingBefore = await pageG.evaluate(() => {
    Object.defineProperty(window, 'devicePixelRatio', { value: 2, configurable: true });
    window.dispatchEvent(new Event('resize'));
    return document.querySelector('#game-container canvas').width;
  });
  check('high-DPI backing store starts at 2x', backingBefore === 2560, `canvas width=${backingBefore}`);
  await pageG.evaluate(() => { window.__abyss.triggerFpsGuard(); window.__abyss.triggerFpsGuard(); });
  check('FPS guard drops the DPR cap to 1', await pageG.evaluate(() => window.__abyss.dprCap === 1));
  const backingAfter = await pageG.evaluate(() => document.querySelector('#game-container canvas').width);
  check('canvas backing store shrinks to 1x after the guard', backingAfter === 1280, `canvas width=${backingAfter}`);
  check('fps hook names the active FPS guard', await pageG.evaluate(() => window.__abyss.fps().guardActive === true));
  await contextG.close();

  // --- portrait framing --------------------------------------------------------
  const contextP = await browser.newContext({ viewport: { width: 540, height: 1170 }, timezoneId: 'Asia/Bangkok' });
  const pageP = await newPage(contextP, 'portrait');
  await pageP.goto(`http://127.0.0.1:${port}/?floor=1`, { waitUntil: 'domcontentloaded', timeout: 30000 });
  await pageP.waitForFunction(() => window.__abyss && window.__abyss.state.phase === 'playing', null, { timeout: 30000 });
  check('portrait HUD is visible (no clipped HUD)',
    await pageP.evaluate(() => {
      const hud = document.getElementById('hud');
      const r = hud.getBoundingClientRect();
      return !hud.classList.contains('hidden') && r.width > 0 && r.top >= 0;
    }));
  await pageP.screenshot({ timeout: 120000, path: path.join(SHOTS_DIR, 'portrait-gameplay.png') });
  console.log('render-check: portrait shot captured');
  await contextP.close();

  if (errors.length > 0) {
    console.error('render-check: console/page errors:');
    for (const e of errors) console.error('  ' + e);
    failures.push(`${errors.length} console/page error(s)`);
  }
} catch (err) {
  console.error('render-check: FAIL —', err.message);
  failures.push(err.message);
} finally {
  if (browser) await browser.close().catch(() => {});
  server.close();
}

if (failures.length > 0) { console.error(`render-check: ${failures.length} failure(s)`); process.exit(1); }
console.log(`render-check: PASS — shots in ${SHOTS_DIR} — INSPECT BY EYE (menu, floors, gameplay, floor 3, portrait)`);
