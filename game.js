// Neon Abyss v0.1.0 — Three.js renderer + menus + game feel.
// The simulation lives in physics.js (pure, no DOM); this file owns
// the 3D scene, the screen stack, input, Web Audio SFX/music and
// the feel tiers. Grid (x east, y south) maps to world (x east,
// z south); the camera sits south-above the floor so the delver,
// enemies, traps and pickups — the whole game — stay readable.
// Fully turn-based: nothing moves until the player steps.
import * as THREE from 'three';
import {
  VERSION, FLOORS, floorById, COLOURS, DIRS, DIR_LIST, ACTIONS,
  isFloor, isWall, trapArmed, sentryHasShot,
  createRun, startRun, stepPlayer, solve, solveFromRun,
  shardsGot, allShards, exitOpen, rankFor,
  defaultSave, serializeSave, parseSave, recordBest,
  isFloorUnlocked, FEEDBACK,
} from './physics.js';

const SAVE_KEY = 'neon-abyss-save-v1';
const $ = (id) => document.getElementById(id);
const clamp = (v, lo, hi) => (v < lo ? lo : v > hi ? hi : v);

// ---------------------------------------------------------------- save
let save = defaultSave();
try {
  const raw = localStorage.getItem(SAVE_KEY);
  if (raw) save = parseSave(raw);
} catch { /* storage unavailable — play without saving */ }
function persistSave() {
  try { localStorage.setItem(SAVE_KEY, serializeSave(save)); } catch { /* ignore */ }
}
const params = new URLSearchParams(location.search);
if (params.get('unlock') === '1') {
  save.unlocked = FLOORS.length;
  persistSave();
}
const settings = save.settings;

// ---------------------------------------------------------------- state
const state = {
  phase: 'menu', // 'menu' | 'playing' | 'paused' | 'complete' | 'gameover'
  floorId: 1,
  run: null,
  demoRun: createRun(FLOORS[0]),
  demoPath: solve(FLOORS[0]).path,
  demoStep: 0,
  demoTimer: 0,
  autopilot: false,
  autoTimer: 0,
  autoPlan: null,
  trauma: 0,
  hitStopT: 0,
  slowMoT: 0,
  timeScale: 1,
  flashT: 0,
  readyT: 0,
  endTimer: null,
  lastDenied: null,
  lastEvent: null,
  fxCounts: { step: 0, bump: 0, kill: 0, hit: 0, shard: 0, key: 0, trap: 0, wall: 0, exitlocked: 0, fell: 0, hp: 0, won: 0, denied: 0, queuefull: 0 },
  muted: !!settings.muted,
};
let stepQueue = [];
let stepAnim = null; // { t, dur, outcome, action, isDemo, delverFrom, delverTo, enemyMoves }
let fallAnim = null; // { t, dur, dir }
let bumpAnim = null; // wall bump — { t, dur, dir } nudge toward the wall and back
let dprCap = 2;
let particleScale = 1;
let fpsEma = 60;
let fpsLowT = 0;
let lastPerfNow = 0;

// ---------------------------------------------------------------- audio
let audioCtx = null;
let masterGain = null;
let musicOn = settings.music !== false;
let sfxOn = settings.sfx !== false;
let musicPlaying = false;
let nextNoteTime = 0;
let musicStep = 0;
function ensureAudio() {
  if (audioCtx) { if (audioCtx.state === 'suspended') audioCtx.resume().catch(() => {}); return; }
  try {
    audioCtx = new (window.AudioContext || window.webkitAudioContext)();
    masterGain = audioCtx.createGain();
    masterGain.gain.value = (settings.volume ?? 60) / 100;
    masterGain.connect(audioCtx.destination);
  } catch { audioCtx = null; }
}
function tone(freq, dur, type = 'sine', gain = 0.2, slideTo = null, delay = 0) {
  if (!audioCtx || !masterGain) return;
  const t0 = audioCtx.currentTime + delay;
  const osc = audioCtx.createOscillator();
  const g = audioCtx.createGain();
  osc.type = type;
  osc.frequency.setValueAtTime(freq, t0);
  if (slideTo) osc.frequency.exponentialRampToValueAtTime(Math.max(20, slideTo), t0 + dur);
  g.gain.setValueAtTime(gain, t0);
  g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
  osc.connect(g); g.connect(masterGain);
  osc.start(t0); osc.stop(t0 + dur + 0.02);
}
function playSfx(name) {
  if (!audioCtx || state.muted || !sfxOn) return;
  switch (name) {
    case 'step': tone(180, 0.07, 'sine', 0.18, 120); break;
    case 'bump': tone(150, 0.1, 'square', 0.18, 90); tone(300, 0.06, 'triangle', 0.1); break;
    case 'kill': tone(240, 0.16, 'sawtooth', 0.16, 60); tone(520, 0.12, 'sine', 0.12, null, 0.05); break;
    case 'hit': tone(320, 0.14, 'sawtooth', 0.14, 140); break;
    case 'shard': tone(880, 0.16, 'sine', 0.2); tone(1174, 0.2, 'sine', 0.16, null, 0.06); break;
    case 'key': tone(659, 0.14, 'triangle', 0.2); tone(988, 0.22, 'triangle', 0.18, null, 0.08); break;
    case 'trap': tone(200, 0.12, 'square', 0.16, 80); tone(1400, 0.05, 'sine', 0.06); break;
    // One voice per denied event — a wall thunks low, a locked exit
    // clangs. The player learns the mistake by ear before the toast
    // finishes reading.
    case 'wall': tone(90, 0.1, 'sine', 0.3, 55); tone(220, 0.05, 'square', 0.06); break;
    case 'exitlocked': tone(520, 0.12, 'triangle', 0.16, 390); tone(780, 0.1, 'sine', 0.08, null, 0.03); break;
    case 'denied': tone(160, 0.14, 'square', 0.12, 110); break;
    case 'fall': tone(520, 0.55, 'sine', 0.22, 60); break;
    case 'fail': tone(220, 0.3, 'triangle', 0.2, 110); tone(165, 0.4, 'triangle', 0.18, 82, 0.12); break;
    case 'solve': [523, 659, 784, 1046].forEach((f, i) => tone(f, 0.3, 'sine', 0.2, null, i * 0.09)); break;
    case 'hover': tone(900, 0.04, 'sine', 0.05); break;
    case 'click': tone(600, 0.07, 'triangle', 0.12, 400); break;
    default: break;
  }
}
const SCALE = [0, 3, 5, 7, 10, 12, 15];
function musicLift() {
  const run = state.phase === 'menu' ? state.demoRun : state.run;
  return 1 + (run ? shardsGot(run) : 0);
}
function scheduleMusic() {
  if (!audioCtx || !musicPlaying || state.muted || !musicOn) return;
  const lift = musicLift();
  while (nextNoteTime < audioCtx.currentTime + 0.25) {
    const beat = 60 / 100;
    const step = musicStep % 16;
    const root = 98; // G2 — deep and slow, dungeon pulse
    if (step % 4 === 0) {
      const t0 = nextNoteTime;
      const osc = audioCtx.createOscillator(); const g = audioCtx.createGain();
      osc.type = 'triangle'; osc.frequency.value = root;
      g.gain.setValueAtTime(0.10, t0); g.gain.exponentialRampToValueAtTime(0.0001, t0 + beat * 1.8);
      osc.connect(g); g.connect(masterGain); osc.start(t0); osc.stop(t0 + beat * 2);
    }
    // A soft pad chord fades in once two shards are banked (lift >= 3
    // means 2+ collected — lift is 1 + shard count), so progress is
    // audible as harmony, not only as a denser arp.
    if (lift >= 3 && step % 8 === 0) {
      for (const semis of [0, 3, 7]) {
        const t0 = nextNoteTime;
        const osc = audioCtx.createOscillator(); const g = audioCtx.createGain();
        osc.type = 'sine'; osc.frequency.value = root * 2 * Math.pow(2, semis / 12);
        g.gain.setValueAtTime(0.028, t0); g.gain.exponentialRampToValueAtTime(0.0001, t0 + beat * 3.6);
        osc.connect(g); g.connect(masterGain); osc.start(t0); osc.stop(t0 + beat * 4);
      }
    }
    const density = step % Math.max(1, 5 - lift) === 0;
    if (density) {
      const semis = SCALE[(musicStep * 3 + lift) % SCALE.length] + (lift >= 3 ? 12 : 0);
      const t0 = nextNoteTime;
      const osc = audioCtx.createOscillator(); const g = audioCtx.createGain();
      osc.type = 'sine'; osc.frequency.value = root * 4 * Math.pow(2, semis / 12);
      g.gain.setValueAtTime(0.06, t0); g.gain.exponentialRampToValueAtTime(0.0001, t0 + beat * 0.9);
      osc.connect(g); g.connect(masterGain); osc.start(t0); osc.stop(t0 + beat);
    }
    nextNoteTime += beat / 2;
    musicStep++;
  }
}
function startMusic() {
  ensureAudio();
  if (!audioCtx) return;
  if (!musicPlaying) { musicPlaying = true; nextNoteTime = audioCtx.currentTime + 0.1; }
}
function stopMusic() { musicPlaying = false; }
function audioInfo() {
  return {
    hasAudio: !!audioCtx,
    musicOn,
    musicPlaying: musicPlaying && musicOn && !state.muted,
    sfxOn,
    muted: state.muted,
    lift: musicLift(),
    step: musicStep,
  };
}

// ---------------------------------------------------------------- three setup
let renderer = null;
let scene = null;
let camera = null;
let webglOK = true;
let floorGroup = null;
let delverMesh = null;
let delverLight = null;
let enemyMeshes = new Map(); // enemy id -> group
let shardMeshes = [];
let keyMesh = null;
let exitVisual = null;
let trapMeshes = [];
let laneMeshes = [];
let currentFloor = FLOORS[0];
const cameraTarget = new THREE.Vector3();
const cameraPos = new THREE.Vector3();
let menuOrbitT = 0;

try {
  renderer = new THREE.WebGLRenderer({ antialias: true, powerPreference: 'high-performance' });
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, dprCap));
  renderer.setSize(window.innerWidth, window.innerHeight);
  renderer.outputColorSpace = THREE.SRGBColorSpace;
  $('game-container').appendChild(renderer.domElement);
  scene = new THREE.Scene();
  scene.background = new THREE.Color('#070718');
  scene.fog = new THREE.Fog('#070718', 18, 46);
  camera = new THREE.PerspectiveCamera(50, window.innerWidth / window.innerHeight, 0.1, 120);
  const hemi = new THREE.HemisphereLight(0x8fb8ff, 0x1a1030, 0.9);
  scene.add(hemi);
  const dir = new THREE.DirectionalLight(0xffffff, 1.1);
  dir.position.set(6, 12, 4);
  scene.add(dir);
  // Starfield backdrop so the void reads as deep space, not black.
  const starGeo = new THREE.BufferGeometry();
  const starPos = [];
  for (let i = 0; i < 500; i++) {
    starPos.push((Math.random() - 0.5) * 90, Math.random() * 30 - 6, (Math.random() - 0.5) * 90);
  }
  starGeo.setAttribute('position', new THREE.Float32BufferAttribute(starPos, 3));
  const stars = new THREE.Points(starGeo, new THREE.PointsMaterial({ color: 0x6f8fd8, size: 0.14 }));
  scene.add(stars);
} catch {
  webglOK = false;
}

// ---------------------------------------------------------------- particles (pooled)
const PARTICLE_MAX = 420;
let particleGeo = null;
let particlePoints = null;
const particles = [];
function initParticles() {
  if (!scene) return;
  particleGeo = new THREE.BufferGeometry();
  const pos = new Float32Array(PARTICLE_MAX * 3);
  const col = new Float32Array(PARTICLE_MAX * 3);
  for (let i = 0; i < PARTICLE_MAX; i++) {
    particles.push({ alive: false, x: 0, y: -99, z: 0, vx: 0, vy: 0, vz: 0, life: 0, maxLife: 1 });
    pos[i * 3 + 1] = -99;
  }
  particleGeo.setAttribute('position', new THREE.BufferAttribute(pos, 3));
  particleGeo.setAttribute('color', new THREE.BufferAttribute(col, 3));
  const mat = new THREE.PointsMaterial({ size: 0.16, vertexColors: true, transparent: true, opacity: 0.95 });
  particlePoints = new THREE.Points(particleGeo, mat);
  particlePoints.frustumCulled = false;
  scene.add(particlePoints);
}
function spawnParticles(x, y, z, hex, n, spread = 1.6, up = 2.4) {
  if (!particleGeo) return;
  const c = new THREE.Color(hex);
  const pos = particleGeo.attributes.position.array;
  const col = particleGeo.attributes.color.array;
  let spawned = 0;
  const want = Math.max(1, Math.round(n * particleScale));
  for (let i = 0; i < PARTICLE_MAX && spawned < want; i++) {
    const p = particles[i];
    if (p.alive) continue;
    p.alive = true;
    p.x = x; p.y = y; p.z = z;
    p.vx = (Math.random() - 0.5) * spread;
    p.vy = Math.random() * up;
    p.vz = (Math.random() - 0.5) * spread;
    p.maxLife = 0.5 + Math.random() * 0.6;
    p.life = p.maxLife;
    pos[i * 3] = x; pos[i * 3 + 1] = y; pos[i * 3 + 2] = z;
    col[i * 3] = c.r; col[i * 3 + 1] = c.g; col[i * 3 + 2] = c.b;
    spawned++;
  }
  particleGeo.attributes.position.needsUpdate = true;
  particleGeo.attributes.color.needsUpdate = true;
}
function updateParticles(dt) {
  if (!particleGeo) return;
  const pos = particleGeo.attributes.position.array;
  let any = false;
  for (let i = 0; i < PARTICLE_MAX; i++) {
    const p = particles[i];
    if (!p.alive) continue;
    any = true;
    p.life -= dt;
    if (p.life <= 0) { p.alive = false; pos[i * 3 + 1] = -99; continue; }
    p.vy -= 5.5 * dt;
    p.x += p.vx * dt; p.y += p.vy * dt; p.z += p.vz * dt;
    pos[i * 3] = p.x; pos[i * 3 + 1] = p.y; pos[i * 3 + 2] = p.z;
  }
  if (any) particleGeo.attributes.position.needsUpdate = true;
}
function particlesAlive() {
  let n = 0;
  for (const p of particles) if (p.alive) n++;
  return n;
}

// ---------------------------------------------------------------- feel helpers
function addTrauma(amount) { state.trauma = clamp(state.trauma + amount, 0, 1); }
function hitStop(dur) {
  if (dur <= 0) return;
  state.hitStopT = Math.max(state.hitStopT, dur);
}
function flashScreen(strength) {
  if (settings.flash === false) return;
  state.flashT = Math.max(state.flashT, strength);
  $('hit-flash').style.opacity = String(state.flashT);
}
function scorePop(text, screenX, screenY) {
  const el = document.createElement('div');
  el.className = 'pop';
  el.textContent = text;
  el.style.left = screenX + 'px';
  el.style.top = screenY + 'px';
  $('pops').appendChild(el);
  setTimeout(() => el.remove(), 1250);
}
let toastTimer = null;
function toast(msg, seconds = 2.2) {
  const el = $('hud-toast');
  el.textContent = msg;
  el.classList.add('show');
  $('sr-status').textContent = msg;
  if (toastTimer) clearTimeout(toastTimer);
  toastTimer = setTimeout(hideToast, seconds * 1000);
}
function hideToast() {
  $('hud-toast').classList.remove('show');
  $('hud-toast').textContent = '';
  $('sr-status').textContent = '';
  if (toastTimer) { clearTimeout(toastTimer); toastTimer = null; }
}
function feedback(event, worldPos = null, popText = null) {
  const tier = FEEDBACK[event];
  if (!tier) return;
  state.fxCounts[event] = (state.fxCounts[event] || 0) + 1;
  playSfx(tier.sfx);
  addTrauma(tier.trauma);
  hitStop(tier.hitStop);
  if (tier.flash > 0) flashScreen(tier.flash);
  if (worldPos && tier.particles > 0) {
    spawnParticles(worldPos.x, worldPos.y, worldPos.z, worldPos.hex || '#ffffff', tier.particles);
  }
  if (worldPos && popText) {
    const s = worldToScreen(worldPos.x, worldPos.y, worldPos.z);
    if (s) scorePop(popText, s.x, s.y);
  }
}

// ---------------------------------------------------------------- scene build
function cellToWorld(floor, x, y) {
  return { x: x - (floor.cols - 1) / 2, z: y - (floor.rows - 1) / 2 };
}
function disposeGroup(group) {
  group.traverse((obj) => {
    if (obj.geometry) obj.geometry.dispose();
    if (obj.material) {
      if (Array.isArray(obj.material)) obj.material.forEach((m) => m.dispose());
      else obj.material.dispose();
    }
  });
}
const GEO = {
  tile: null, wall: null, delverBody: null, delverCore: null,
  chaser: null, sentryBase: null, sentryBarrel: null,
  shard: null, keyRing: null, exitRing: null, spike: null,
};
function initGeo() {
  GEO.tile = new THREE.BoxGeometry(0.96, 0.3, 0.96);
  GEO.wall = new THREE.BoxGeometry(0.96, 1.1, 0.96);
  GEO.delverBody = new THREE.BoxGeometry(0.55, 0.7, 0.55);
  GEO.delverCore = new THREE.SphereGeometry(0.16, 12, 10);
  GEO.chaser = new THREE.IcosahedronGeometry(0.38, 0);
  GEO.sentryBase = new THREE.CylinderGeometry(0.3, 0.38, 0.6, 8);
  GEO.sentryBarrel = new THREE.BoxGeometry(0.16, 0.16, 0.55);
  GEO.shard = new THREE.OctahedronGeometry(0.24, 0);
  GEO.keyRing = new THREE.TorusGeometry(0.2, 0.07, 8, 18);
  GEO.exitRing = new THREE.TorusGeometry(0.42, 0.08, 10, 28);
  GEO.spike = new THREE.ConeGeometry(0.14, 0.5, 6);
}
function mat(hex, emissiveIntensity = 0.55, extra = {}) {
  const c = new THREE.Color(hex);
  return new THREE.MeshStandardMaterial({
    color: c, emissive: c, emissiveIntensity,
    roughness: 0.35, metalness: 0.1, ...extra,
  });
}

function buildFloorScene(floor) {
  if (!scene) return;
  if (floorGroup) { scene.remove(floorGroup); disposeGroup(floorGroup); }
  floorGroup = new THREE.Group();
  enemyMeshes = new Map();
  shardMeshes = [];
  trapMeshes = [];
  laneMeshes = [];
  keyMesh = null;
  exitVisual = null;
  currentFloor = floor;

  const tileMatA = mat('#23234d', 0.22);
  const tileMatB = mat('#1b1b3d', 0.22);
  const wallMat = mat('#3a3a72', 0.3);
  for (let y = 0; y < floor.rows; y++) {
    for (let x = 0; x < floor.cols; x++) {
      if (!isFloor(floor, x, y)) continue;
      const w = cellToWorld(floor, x, y);
      const tile = new THREE.Mesh(GEO.tile, (x + y) % 2 === 0 ? tileMatA : tileMatB);
      tile.position.set(w.x, -0.15, w.z);
      floorGroup.add(tile);
      if (isWall(floor, x, y)) {
        const wall = new THREE.Mesh(GEO.wall, wallMat);
        wall.position.set(w.x, 0.55, w.z);
        floorGroup.add(wall);
      }
    }
  }
  // Spike traps: 3 cones per cell, raised when armed for the next
  // turn end, sunk when safe — the rhythm is visible state.
  const spikeMat = mat(COLOURS.spike, 0.7);
  for (const t of floor.traps) {
    const w = cellToWorld(floor, t.x, t.y);
    const g = new THREE.Group();
    for (const [ox, oz] of [[-0.22, -0.22], [0.22, -0.22], [0, 0.24]]) {
      const cone = new THREE.Mesh(GEO.spike, spikeMat);
      cone.position.set(ox, 0.1, oz);
      g.add(cone);
    }
    g.position.set(w.x, 0, w.z);
    floorGroup.add(g);
    trapMeshes.push({ group: g, x: t.x, y: t.y });
  }
  // Shards: spinning gold octahedra.
  const shardMat = mat(COLOURS.gold, 0.9);
  for (const s of floor.shards) {
    const w = cellToWorld(floor, s.x, s.y);
    const m = new THREE.Mesh(GEO.shard, shardMat);
    m.position.set(w.x, 0.55, w.z);
    floorGroup.add(m);
    shardMeshes.push({ mesh: m, index: s.index });
  }
  // Key: gold ring.
  if (floor.key) {
    const w = cellToWorld(floor, floor.key.x, floor.key.y);
    keyMesh = new THREE.Mesh(GEO.keyRing, mat(COLOURS.gold, 1.0));
    keyMesh.position.set(w.x, 0.55, w.z);
    floorGroup.add(keyMesh);
  }
  // Exit portal: lime ring lying on the tile + glow disc. Dim
  // violet while locked, bright lime when open.
  {
    const w = cellToWorld(floor, floor.exit.x, floor.exit.y);
    const g = new THREE.Group();
    const ring = new THREE.Mesh(GEO.exitRing, mat(COLOURS.exit, 0.9));
    ring.rotation.x = Math.PI / 2;
    ring.position.y = 0.12;
    g.add(ring);
    const disc = new THREE.Mesh(
      new THREE.CircleGeometry(0.4, 24),
      new THREE.MeshBasicMaterial({ color: COLOURS.exit, transparent: true, opacity: 0.35 }),
    );
    disc.rotation.x = -Math.PI / 2;
    disc.position.y = 0.03;
    g.add(disc);
    g.position.set(w.x, 0, w.z);
    floorGroup.add(g);
    exitVisual = { group: g, ring, disc };
  }
  // Delver: cyan body + glowing core + point light.
  {
    delverMesh = new THREE.Group();
    const body = new THREE.Mesh(GEO.delverBody, mat(COLOURS.delver, 0.6));
    body.position.y = 0.38;
    delverMesh.add(body);
    const core = new THREE.Mesh(GEO.delverCore, mat('#eaffff', 1.2));
    core.position.set(0, 0.52, 0.3);
    delverMesh.add(core);
    delverLight = new THREE.PointLight(COLOURS.delver, 6, 5);
    delverLight.position.y = 1.6;
    delverMesh.add(delverLight);
    floorGroup.add(delverMesh);
  }
  // Enemies.
  for (const spawn of floor.spawns) {
    const g = new THREE.Group();
    if (spawn.type === 'chaser') {
      const m = new THREE.Mesh(GEO.chaser, mat(COLOURS.chaser, 0.75));
      m.position.y = 0.42;
      g.add(m);
      const eye = new THREE.Mesh(GEO.delverCore, mat('#ffe6f4', 1.2));
      eye.scale.setScalar(0.7);
      eye.position.set(0, 0.5, 0.3);
      g.add(eye);
    } else {
      const base = new THREE.Mesh(GEO.sentryBase, mat(COLOURS.sentry, 0.7));
      base.position.y = 0.3;
      g.add(base);
      const barrel = new THREE.Mesh(GEO.sentryBarrel, mat('#c9a6ff', 0.9));
      const d = DIRS[spawn.dir || 'S'];
      barrel.position.set(d.x * 0.28, 0.62, d.y * 0.28);
      barrel.rotation.y = Math.atan2(d.x, d.y);
      g.add(barrel);
      const eye = new THREE.Mesh(GEO.delverCore, mat('#f0e6ff', 1.2));
      eye.scale.setScalar(0.6);
      eye.position.set(d.x * 0.3, 0.72, d.y * 0.3);
      g.add(eye);
    }
    floorGroup.add(g);
    enemyMeshes.set(spawn, g);
  }
  scene.add(floorGroup);
}

// Sentry lane: a translucent violet sheet from the sentry along its
// facing direction until a wall or the edge. Current state only —
// it shows where the lane IS, never where to step.
function buildLanes(floor) {
  for (const lane of laneMeshes) {
    floorGroup.remove(lane);
    lane.geometry.dispose();
    lane.material.dispose();
  }
  laneMeshes = [];
  if (!floorGroup) return;
  for (const spawn of floor.spawns) {
    if (spawn.type !== 'sentry') continue;
    const d = DIRS[spawn.dir || 'S'];
    let x = spawn.x;
    let y = spawn.y;
    const cells = [];
    for (let i = 0; i < 64; i++) {
      x += d.x; y += d.y;
      if (!isFloor(floor, x, y) || isWall(floor, x, y)) break;
      cells.push({ x, y });
    }
    if (cells.length === 0) continue;
    const first = cellToWorld(floor, cells[0].x, cells[0].y);
    const last = cellToWorld(floor, cells[cells.length - 1].x, cells[cells.length - 1].y);
    const len = cells.length;
    const geo = new THREE.PlaneGeometry(d.x !== 0 ? len : 0.7, d.y !== 0 ? len : 0.7);
    const mesh = new THREE.Mesh(geo, new THREE.MeshBasicMaterial({
      color: COLOURS.sentry, transparent: true, opacity: 0.16, depthWrite: false,
    }));
    mesh.rotation.x = -Math.PI / 2;
    mesh.position.set((first.x + last.x) / 2, 0.06, (first.z + last.z) / 2);
    floorGroup.add(mesh);
    laneMeshes.push(mesh);
  }
}

function placeDelver(run, snap = false) {
  if (!delverMesh || !run) return;
  const w = cellToWorld(currentFloor, run.x, run.y);
  delverMesh.position.set(w.x, 0, w.z);
  delverMesh.rotation.set(0, 0, 0);
  delverMesh.scale.set(1, 1, 1);
  if (snap) delverMesh.visible = true;
}
function placeEnemies(run) {
  if (!run) return;
  for (const e of run.enemies) {
    const spawn = currentFloor.spawns[e.id];
    const g = enemyMeshes.get(spawn);
    if (!g) continue;
    const w = cellToWorld(currentFloor, e.x, e.y);
    g.position.set(w.x, 0, w.z);
    g.visible = e.alive;
  }
}
function syncVisuals(run, t) {
  if (!run) return;
  for (const sm of shardMeshes) {
    sm.mesh.visible = !run.shards[sm.index];
    sm.mesh.rotation.y = t * 2.2;
    sm.mesh.position.y = 0.55 + Math.sin(t * 3 + sm.index) * 0.07;
  }
  if (keyMesh) {
    keyMesh.visible = !run.hasKey;
    keyMesh.rotation.y = t * 1.8;
    keyMesh.position.y = 0.55 + Math.sin(t * 2.6) * 0.07;
  }
  if (exitVisual) {
    const open = exitOpen(run);
    exitVisual.ring.material.emissiveIntensity = open ? 1.4 : 0.25;
    exitVisual.ring.material.color.set(open ? COLOURS.exit : '#5a4a8a');
    exitVisual.ring.material.emissive.set(open ? COLOURS.exit : '#5a4a8a');
    exitVisual.disc.material.opacity = open ? 0.5 : 0.1;
    exitVisual.ring.rotation.z = t * (open ? 1.6 : 0.3);
  }
  // Spikes: raised when armed for the upcoming turn end.
  const armed = trapArmed(run.floor, run.turns + 1);
  for (const tm of trapMeshes) {
    const targetY = armed ? 0.28 : 0.02;
    tm.group.position.y += (targetY - tm.group.position.y) * 0.25;
    tm.group.children.forEach((c) => {
      c.material.emissiveIntensity = armed ? 1.1 : 0.4;
    });
  }
  for (const lane of laneMeshes) {
    lane.material.opacity = 0.12 + Math.sin(t * 2.4) * 0.04;
  }
}

// ---------------------------------------------------------------- stepping
function queueStep(action) {
  if (state.phase !== 'playing' || !state.run) return false;
  // A full queue must never swallow an input silently (Tide lesson):
  // cap is 6 and a drop fires the named denied cue.
  if (stepQueue.length >= 6) {
    state.lastDenied = 'queuefull';
    feedback('queuefull');
    toast('Too fast — let the turn resolve first');
    return false;
  }
  stepQueue.push(action);
  return true;
}

function doStep(run, action, isDemo = false) {
  const outcome = stepPlayer(run, action);
  const ev = run.lastEvent;
  if (outcome === 'wall' || outcome === 'exitlocked') {
    if (!isDemo) {
      state.lastDenied = ev && ev.type ? ev.type : outcome;
      const cw = cellToWorld(currentFloor, run.x, run.y);
      const cpos = { x: cw.x, y: 1.0, z: cw.z, hex: COLOURS.delver };
      if (outcome === 'wall') {
        feedback('wall', cpos, 'Wall!');
        bumpAnim = { t: 0, dur: 0.35, dir: action };
        toast('Wall — can\'t step that way');
      } else {
        const needs = [];
        if (ev.needsKey) needs.push('the key');
        if (ev.shardsLeft > 0) needs.push(ev.shardsLeft + ' more shard' + (ev.shardsLeft > 1 ? 's' : ''));
        feedback('exitlocked', { ...cpos, hex: COLOURS.gold }, 'Locked');
        toast('Exit locked — needs ' + needs.join(' and '), 3);
      }
      updateHUD();
    }
    return outcome;
  }
  // Animate the delver + enemies toward their new cells.
  const ls = run.lastStep;
  const fromW = cellToWorld(currentFloor, ls.fromX, ls.fromY);
  const toW = cellToWorld(currentFloor, ls.toX, ls.toY);
  stepAnim = {
    t: 0, dur: 0.3,
    delverFrom: new THREE.Vector3(fromW.x, 0, fromW.z),
    delverTo: new THREE.Vector3(toW.x, 0, toW.z),
    enemyMoves: run.lastEnemyMoves.map((m) => {
      const fw = cellToWorld(currentFloor, m.fromX, m.fromY);
      const tw = cellToWorld(currentFloor, m.toX, m.toY);
      return { id: m.id, from: new THREE.Vector3(fw.x, 0, fw.z), to: new THREE.Vector3(tw.x, 0, tw.z), struck: m.struck, fired: m.fired };
    }),
    outcome, action, isDemo,
  };
  if (!isDemo) {
    feedback('step', { x: fromW.x, y: 0.2, z: fromW.z, hex: COLOURS.delver });
    landStep(run, outcome, ev);
  }
  return outcome;
}

// Fire the named feedback for the resolved turn (Talon lesson:
// feedback always names what happened — which enemy, HP left,
// shards/key state — or the player cannot learn the core).
function landStep(run, outcome, ev) {
  const w = cellToWorld(currentFloor, run.x, run.y);
  const pos = { x: w.x, y: 1.15, z: w.z, hex: COLOURS.delver };
  if (outcome === 'fell') {
    feedback('fell', pos, 'OFF THE EDGE!');
    fallAnim = { t: 0, dur: 0.65, dir: run.lastStep ? run.lastStep.action : 'S' };
    toast('Off the edge!');
    state.endTimer = 0.85;
    return;
  }
  if (ev) {
    if (ev.type === 'shard') {
      feedback('shard', { ...pos, hex: COLOURS.gold }, `Shard ${ev.got}/${ev.total}`);
      toast(`Shard collected (${ev.got}/${ev.total})`);
    } else if (ev.type === 'key') {
      feedback('key', { ...pos, hex: COLOURS.gold }, 'KEY!');
      toast(allShards(run) ? 'Key taken — the exit is open!' : 'Key taken — the exit also needs every shard');
    } else if (ev.type === 'bump') {
      const name = ev.enemyType === 'chaser' ? 'Chaser' : 'Sentry';
      feedback('bump', { ...pos, hex: ev.enemyType === 'chaser' ? COLOURS.chaser : COLOURS.sentry }, `${name} hit!`);
      toast(`${name} struck (${ev.enemyHpLeft} HP left)`);
    } else if (ev.type === 'kill') {
      const name = ev.enemyType === 'chaser' ? 'Chaser' : 'Sentry';
      feedback('kill', { ...pos, hex: ev.enemyType === 'chaser' ? COLOURS.chaser : COLOURS.sentry }, `${name} down!`);
      toast(`${name} destroyed!`);
    } else if (ev.type === 'trap') {
      feedback('trap', { ...pos, hex: COLOURS.spike }, 'SPIKES!');
      toast(`Spikes! HP ${ev.hpLeft}/${run.maxHp}`);
    } else if (ev.type === 'hit') {
      feedback('hit', { ...pos, hex: '#ff5470' }, `${ev.source} hit!`);
      toast(`${ev.source} hit! HP ${ev.hpLeft}/${run.maxHp}`);
    }
  }
  if (outcome === 'won') {
    feedback('won', { ...pos, hex: COLOURS.gold }, 'CLEAR!');
    state.slowMoT = 0.9;
    state.endTimer = 0.9;
  } else if (outcome === 'hp') {
    feedback('hp', { ...pos, hex: '#ff5470' }, 'DOWN!');
    toast(`Down — felled by ${ev && ev.source ? ev.source : 'the deep'}`);
    state.endTimer = 0.8;
  }
  updateHUD();
}

// ---------------------------------------------------------------- screens
const SCREEN_IDS = ['menu', 'floors', 'howto', 'settings', 'pause', 'complete', 'gameover'];
let screenStack = ['menu'];
function showOnly(id) {
  for (const s of SCREEN_IDS) $(s).classList.toggle('hidden', s !== id);
}
function focusFirst(id) {
  const el = $(id).querySelector('.btn.primary, .btn, input, select');
  if (el) el.focus();
}
function pushScreen(id) {
  screenStack.push(id);
  showOnly(id);
  focusFirst(id);
}
function popScreen() {
  screenStack.pop();
  const top = screenStack[screenStack.length - 1] || 'menu';
  showOnly(top);
  focusFirst(top);
}
function hoverFeedback(el) {
  el.addEventListener('mouseenter', () => playSfx('hover'));
  el.addEventListener('click', () => playSfx('click'));
}
function fmtTime(t) {
  const m = Math.floor(t / 60);
  const s = t - m * 60;
  return m + ':' + s.toFixed(1).padStart(4, '0');
}
function buildFloorCards(container, onPick) {
  container.innerHTML = '';
  for (const floor of FLOORS) {
    const unlocked = isFloorUnlocked(save, floor.id);
    const best = save.best[floor.id];
    const card = document.createElement('button');
    card.type = 'button';
    card.className = 'track-card' + (floor.id === state.floorId ? ' selected' : '');
    card.disabled = !unlocked;
    // A rank badge must never sit above "Locked" (Tumble M5 lesson):
    // a banked best means the floor WAS cleared.
    const rank = best && best.rank ? `<span class="tc-rank rank-${best.rank}">RANK ${best.rank}</span>` : '';
    const chasers = floor.spawns.filter((s) => s.type === 'chaser').length;
    const sentries = floor.spawns.filter((s) => s.type === 'sentry').length;
    const foes = [chasers ? chasers + ' chaser' + (chasers > 1 ? 's' : '') : '', sentries ? sentries + ' sentry' : '', floor.traps.length ? 'spikes' : ''].filter(Boolean).join(' · ');
    card.innerHTML = `<span class="tc-name">${floor.id}. ${floor.name}${rank}</span>` +
      `<span class="tc-meta">${floor.shards.length} shard${floor.shards.length > 1 ? 's' : ''} · ${foes} · HP ${floor.startHp} · par ${floor.parTurns}</span>` +
      `<span class="tc-best">${best ? 'Best ' + best.score : (unlocked ? 'Not cleared yet' : 'Locked — clear the previous floor')}</span>`;
    card.addEventListener('click', () => onPick(floor.id));
    hoverFeedback(card);
    container.appendChild(card);
  }
}
function updateMenuText() {
  const cleared = Object.keys(save.best).filter((id) => save.best[id] && save.best[id].won).length;
  const tally = { S: 0, A: 0, B: 0 };
  for (const id of Object.keys(save.best)) {
    const r = save.best[id] && save.best[id].rank;
    if (r && tally[r] !== undefined) tally[r] += 1;
  }
  const ranks = (tally.S + tally.A + tally.B) > 0 ? ` · Ranks S×${tally.S} A×${tally.A} B×${tally.B}` : '';
  $('menu-best').textContent = cleared > 0 ? `Cleared ${cleared}/${FLOORS.length} floors${ranks}` : '';
  const floor = floorById(state.floorId);
  $('floor-hint').textContent = floor ? `Selected: ${floor.name} — ${floor.hint}` : '';
}
function updateMuteButtons() {
  const label = state.muted ? 'Sound: Off' : 'Sound: On';
  $('btn-mute-menu').textContent = label;
  $('btn-mute-hud').textContent = label;
  $('btn-mute-pause').textContent = label;
}
function toggleMute() {
  state.muted = !state.muted;
  settings.muted = state.muted;
  persistSave();
  updateMuteButtons();
  if (!state.muted) { ensureAudio(); startMusic(); }
}
function showMenu() {
  state.phase = 'menu';
  state.autopilot = false;
  state.autoPlan = null;
  stepQueue = [];
  stepAnim = null;
  fallAnim = null;
  bumpAnim = null;
  state.endTimer = null;
  hideToast();
  $('pops').innerHTML = '';
  $('hud').classList.add('hidden');
  $('touch-controls').classList.add('hidden');
  buildFloorScene(FLOORS[0]);
  buildLanes(FLOORS[0]);
  state.demoRun = createRun(FLOORS[0]);
  state.demoPath = solve(FLOORS[0]).path;
  state.demoStep = 0;
  state.demoTimer = 0;
  placeDelver(state.demoRun, true);
  placeEnemies(state.demoRun);
  buildFloorCards($('floor-select'), (id) => { state.floorId = id; updateMenuText(); buildFloorCards($('floor-select'), (i2) => { state.floorId = i2; updateMenuText(); }); });
  updateMenuText();
  screenStack = ['menu'];
  showOnly('menu');
  focusFirst('menu');
}
function beginRun(run) {
  state.run = run;
  state.phase = 'playing';
  state.autopilot = false;
  state.autoPlan = null;
  stepQueue = [];
  stepAnim = null;
  fallAnim = null;
  bumpAnim = null;
  state.endTimer = null;
  state.lastDenied = null;
  state.readyT = 0.5;
  hideToast();
  $('pops').innerHTML = '';
  buildFloorScene(run.floor);
  buildLanes(run.floor);
  placeDelver(run, true);
  placeEnemies(run);
  for (const s of SCREEN_IDS) $(s).classList.add('hidden');
  screenStack = [];
  $('hud').classList.remove('hidden');
  $('touch-controls').classList.remove('hidden');
  updateHUD();
  ensureAudio();
  startMusic();
}
function startFloor(id, unlockedOverride = false) {
  const floor = floorById(id);
  if (!floor) return;
  if (!unlockedOverride && !isFloorUnlocked(save, id)) return;
  state.floorId = id;
  beginRun(startRun(id));
}
function restartFloor() {
  if (state.run) beginRun(startRun(state.run.floor.id));
}
function endRun() {
  const run = state.run;
  if (!run) return;
  const floor = run.floor;
  if (run.phase === 'won') {
    state.phase = 'complete';
    recordBest(save, floor.id, { won: true, score: run.score, turns: run.turns, hp: run.hp, parTurns: floor.parTurns });
    persistSave();
    const best = save.best[floor.id];
    $('complete-title').textContent = floor.id === FLOORS.length ? 'All Floors Clear' : 'Floor Cleared';
    $('complete-score').textContent = 'Score ' + run.score;
    const p = run.scoreParts;
    $('complete-parts').textContent = `Clear ${p.clear} + Shards ${p.shards} + HP kept ${p.hp} + Efficiency ${p.efficiency} = ${p.total}`;
    $('complete-detail').textContent = `${floor.name} cleared in ${run.turns} turns (par ${floor.parTurns}) with ${run.hp}/${run.maxHp} HP left.`;
    $('complete-best').textContent = best ? `Best ${best.score}` : '';
    const rank = rankFor({ won: true, turns: run.turns, parTurns: floor.parTurns });
    const rankEl = $('complete-rank');
    rankEl.textContent = 'RANK ' + rank;
    rankEl.className = 'complete-best complete-rank-badge rank-' + rank;
    $('btn-next').classList.toggle('hidden', floor.id >= FLOORS.length);
    $('btn-next').textContent = 'Next Floor';
    $('hud').classList.add('hidden');
    $('touch-controls').classList.add('hidden');
    screenStack = ['complete'];
    showOnly('complete');
    focusFirst('complete');
  } else {
    state.phase = 'gameover';
    const best = save.best[floor.id];
    $('gameover-title').textContent = 'Floor Failed';
    $('gameover-detail').textContent = run.loseReason === 'fell'
      ? `The delver fell off ${floor.name} on turn ${run.turns}. Shards ${shardsGot(run)}/${floor.shards.length}, key ${run.hasKey ? 'held' : 'not taken'}.`
      : `The delver went down on ${floor.name} on turn ${run.turns}, felled by ${run.lastEvent && run.lastEvent.source ? run.lastEvent.source : 'the deep'}. Shards ${shardsGot(run)}/${floor.shards.length}, key ${run.hasKey ? 'held' : 'not taken'}.`;
    $('gameover-best').textContent = best ? `Best ${best.score}` : 'Not cleared yet';
    $('hud').classList.add('hidden');
    $('touch-controls').classList.add('hidden');
    screenStack = ['gameover'];
    showOnly('gameover');
    focusFirst('gameover');
  }
}
function quitToMenu() {
  showMenu();
}
function pauseGame() {
  if (state.phase !== 'playing') return;
  state.phase = 'paused';
  screenStack = ['pause'];
  showOnly('pause');
  focusFirst('pause');
}
function resumeGame() {
  if (state.phase !== 'paused') return;
  state.phase = 'playing';
  for (const s of SCREEN_IDS) $(s).classList.add('hidden');
  screenStack = [];
}
function togglePause() {
  if (state.phase === 'playing') pauseGame();
  else if (state.phase === 'paused') resumeGame();
}
function updateHUD() {
  const run = state.run;
  if (!run) return;
  const floor = run.floor;
  $('hud-floor').textContent = `Floor ${floor.id} — ${floor.name}`;
  $('hud-time').textContent = fmtTime(run.time);
  const best = save.best[floor.id];
  $('hud-best').textContent = best ? 'Best ' + best.score : 'Best —';
  const hpFrac = run.maxHp > 0 ? run.hp / run.maxHp : 0;
  const fill = $('hud-hp-fill');
  fill.style.width = (hpFrac * 100).toFixed(0) + '%';
  fill.classList.toggle('warn', hpFrac <= 0.5 && run.hp > 2);
  fill.classList.toggle('low', run.hp <= 2);
  const hpLeft = $('hud-hp-left');
  hpLeft.textContent = `${run.hp}/${run.maxHp}`;
  hpLeft.classList.toggle('low', run.hp <= 2);
  $('hud-shards').textContent = `Shards ${shardsGot(run)}/${floor.shards.length}`;
  $('hud-key').textContent = run.hasKey ? 'Key ✓' : 'Key —';
  $('hud-turns').textContent = `Turn ${run.turns}`;
}

// ---------------------------------------------------------------- settings
function applySettings() {
  $('volume-range').value = settings.volume ?? 60;
  $('volume-value').textContent = (settings.volume ?? 60) + '%';
  $('shake-range').value = settings.shake ?? 100;
  $('shake-value').textContent = (settings.shake ?? 100) + '%';
  $('shake-range-pause').value = settings.shake ?? 100;
  $('shake-value-pause').textContent = (settings.shake ?? 100) + '%';
  $('music-toggle').checked = settings.music !== false;
  $('sfx-toggle').checked = settings.sfx !== false;
  $('reduce-flashing').checked = settings.flash === false;
  $('text-size-select').value = settings.textSize || 'normal';
  $('high-contrast-toggle').checked = !!settings.contrast;
  document.body.classList.toggle('text-large', settings.textSize === 'large');
  document.body.classList.toggle('text-xlarge', settings.textSize === 'xlarge');
  document.body.classList.toggle('high-contrast', !!settings.contrast);
  musicOn = settings.music !== false;
  sfxOn = settings.sfx !== false;
  if (masterGain) masterGain.gain.value = (settings.volume ?? 60) / 100;
}
function setShake(pct) {
  settings.shake = clamp(Math.round(pct), 0, 100);
  persistSave();
  applySettings();
}
function setFlash(on) {
  settings.flash = !!on;
  persistSave();
  applySettings();
}
function setMusic(on) {
  settings.music = !!on;
  musicOn = !!on;
  persistSave();
  applySettings();
  if (on) startMusic();
}
function setSfx(on) {
  settings.sfx = !!on;
  sfxOn = !!on;
  persistSave();
  applySettings();
}
function setTextSize(v) {
  settings.textSize = v;
  persistSave();
  applySettings();
}
function setContrast(on) {
  settings.contrast = !!on;
  persistSave();
  applySettings();
}

// ---------------------------------------------------------------- input
const KEY_DIRS = {
  ArrowUp: 'N', ArrowDown: 'S', ArrowLeft: 'W', ArrowRight: 'E',
  w: 'N', s: 'S', a: 'W', d: 'E', W: 'N', S: 'S', A: 'W', D: 'E',
};
window.addEventListener('keydown', (e) => {
  const dir = KEY_DIRS[e.key];
  if (state.phase === 'playing') {
    if (dir) { e.preventDefault(); queueStep(dir); return; }
    if (e.key === ' ' || e.key === '.') { e.preventDefault(); queueStep('WAIT'); return; }
    if (e.key === 'r' || e.key === 'R') { restartFloor(); return; }
    if (e.key === 'p' || e.key === 'P') { pauseGame(); return; }
    if (e.key === 'm' || e.key === 'M') { toggleMute(); return; }
    if (e.key === 'Escape') { pauseGame(); return; }
  } else if (state.phase === 'paused') {
    if (e.key === 'p' || e.key === 'P' || e.key === 'Escape') { resumeGame(); return; }
    if (e.key === 'r' || e.key === 'R') { restartFloor(); return; }
    if (e.key === 'm' || e.key === 'M') { toggleMute(); return; }
  } else if (state.phase === 'complete' || state.phase === 'gameover') {
    if (e.key === 'r' || e.key === 'R') { restartFloor(); return; }
  } else {
    if (e.key === 'Escape' && screenStack.length > 1) { popScreen(); return; }
    if (e.key === 'm' || e.key === 'M') { toggleMute(); return; }
  }
});
function bindDpad(id, action) {
  const el = $(id);
  el.addEventListener('click', () => {
    el.classList.add('flash');
    setTimeout(() => el.classList.remove('flash'), 120);
    queueStep(action);
  });
  hoverFeedback(el);
}
bindDpad('btn-step-n', 'N');
bindDpad('btn-step-s', 'S');
bindDpad('btn-step-w', 'W');
bindDpad('btn-step-e', 'E');
bindDpad('btn-wait', 'WAIT');
// Swipe to step.
let swipeStart = null;
window.addEventListener('pointerdown', (e) => { swipeStart = { x: e.clientX, y: e.clientY }; });
window.addEventListener('pointerup', (e) => {
  if (!swipeStart || state.phase !== 'playing') { swipeStart = null; return; }
  const dx = e.clientX - swipeStart.x;
  const dy = e.clientY - swipeStart.y;
  swipeStart = null;
  if (Math.hypot(dx, dy) < 32) return;
  queueStep(Math.abs(dx) > Math.abs(dy) ? (dx > 0 ? 'E' : 'W') : (dy > 0 ? 'S' : 'N'));
});

// ---------------------------------------------------------------- menu wiring
for (const id of ['btn-play', 'btn-floors', 'btn-howto', 'btn-settings', 'btn-mute-menu',
  'btn-floors-back', 'btn-howto-close', 'btn-settings-close', 'btn-next', 'btn-replay',
  'btn-menu-complete', 'btn-retry', 'btn-menu-over', 'btn-resume', 'btn-restart', 'btn-quit',
  'btn-mute-pause', 'btn-mute-hud', 'btn-pause']) {
  hoverFeedback($(id));
}
$('btn-play').addEventListener('click', () => startFloor(state.floorId));
$('btn-floors').addEventListener('click', () => {
  buildFloorCards($('floor-grid'), (id) => startFloor(id));
  const floor = floorById(state.floorId);
  $('floors-hint').textContent = floor ? `Selected: ${floor.name} — ${floor.hint}` : '';
  pushScreen('floors');
});
$('btn-floors-back').addEventListener('click', () => popScreen());
$('btn-howto').addEventListener('click', () => pushScreen('howto'));
$('btn-howto-close').addEventListener('click', () => popScreen());
$('btn-settings').addEventListener('click', () => pushScreen('settings'));
$('btn-settings-close').addEventListener('click', () => popScreen());
$('btn-mute-menu').addEventListener('click', toggleMute);
$('btn-mute-hud').addEventListener('click', toggleMute);
$('btn-mute-pause').addEventListener('click', toggleMute);
$('btn-pause').addEventListener('click', pauseGame);
$('btn-resume').addEventListener('click', resumeGame);
$('btn-restart').addEventListener('click', restartFloor);
$('btn-quit').addEventListener('click', quitToMenu);
$('btn-next').addEventListener('click', () => {
  if (state.run && state.run.floor.id < FLOORS.length) startFloor(state.run.floor.id + 1, true);
});
$('btn-replay').addEventListener('click', restartFloor);
$('btn-menu-complete').addEventListener('click', quitToMenu);
$('btn-retry').addEventListener('click', restartFloor);
$('btn-menu-over').addEventListener('click', quitToMenu);
$('volume-range').addEventListener('input', (e) => {
  settings.volume = Number(e.target.value);
  persistSave();
  applySettings();
});
$('shake-range').addEventListener('input', (e) => setShake(Number(e.target.value)));
$('shake-range-pause').addEventListener('input', (e) => setShake(Number(e.target.value)));
$('music-toggle').addEventListener('change', (e) => setMusic(e.target.checked));
$('sfx-toggle').addEventListener('change', (e) => setSfx(e.target.checked));
$('reduce-flashing').addEventListener('change', (e) => setFlash(!e.target.checked));
$('text-size-select').addEventListener('change', (e) => setTextSize(e.target.value));
$('high-contrast-toggle').addEventListener('change', (e) => setContrast(e.target.checked));

// ---------------------------------------------------------------- camera + screen space
function worldToScreen(x, y, z) {
  if (!camera || !renderer) return null;
  const v = new THREE.Vector3(x, y, z).project(camera);
  return { x: (v.x * 0.5 + 0.5) * window.innerWidth, y: (-v.y * 0.5 + 0.5) * window.innerHeight };
}
function frameCamera(dt, run, orbiting) {
  if (!camera) return;
  const floor = currentFloor;
  const span = Math.max(floor.cols, floor.rows);
  const aspect = window.innerWidth / window.innerHeight;
  const dist = span * (aspect < 1 ? 2.3 : 1.0) + (aspect < 1 ? 3.2 : 2.4);
  // Fog must scale with the camera distance (Tumble eye-check catch).
  if (scene && scene.fog) { scene.fog.near = dist * 0.9; scene.fog.far = dist * 2.4; }
  let tx = 0; let tz = 0;
  if (run) {
    const w = cellToWorld(floor, run.x, run.y);
    const follow = aspect < 1 ? 0.15 : 0.35;
    tx = w.x * follow; tz = w.z * follow;
  }
  // Menu: shift the view left so the demo floor reads on the right
  // of the left-anchored menu panel (the menu IS the game).
  if (orbiting && aspect >= 1) tx -= span * 0.34;
  cameraTarget.lerp(new THREE.Vector3(tx, 0, tz), 1 - Math.pow(0.001, dt));
  let px = cameraTarget.x;
  let pz = cameraTarget.z + dist * 0.82;
  if (orbiting) {
    menuOrbitT += dt * 0.12;
    px = cameraTarget.x + Math.sin(menuOrbitT) * dist * 0.35;
    pz = cameraTarget.z + Math.cos(menuOrbitT) * dist * 0.82;
  }
  cameraPos.lerp(new THREE.Vector3(px, dist * 0.95, pz), 1 - Math.pow(0.001, dt));
  camera.position.copy(cameraPos);
  // Trauma shake on a visual-only offset (never the sim).
  const shakeAmp = (state.trauma * state.trauma) * 0.35 * ((settings.shake ?? 100) / 100);
  if (shakeAmp > 0.0005) {
    camera.position.x += (Math.random() - 0.5) * shakeAmp;
    camera.position.y += (Math.random() - 0.5) * shakeAmp;
  }
  camera.lookAt(cameraTarget.x, 0.1, cameraTarget.z);
}

// ---------------------------------------------------------------- fps guard
function stepFpsGuard() {
  if (dprCap > 1.5) dprCap = 1.5;
  else if (dprCap > 1) dprCap = 1;
  else return dprCap;
  particleScale = dprCap === 1.5 ? 0.6 : 0.35;
  if (renderer) {
    renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, dprCap));
    renderer.setSize(window.innerWidth, window.innerHeight);
  }
  return dprCap;
}
function fpsInfo() {
  return {
    fps: Math.round(fpsEma),
    dprCap,
    pixelRatio: renderer ? +renderer.getPixelRatio().toFixed(2) : 0,
    particleScale,
    guardActive: dprCap < 2,
  };
}

// ---------------------------------------------------------------- main loop
let lastNow = performance.now();
function frame(now) {
  requestAnimationFrame(frame);
  if (!renderer || !scene || !camera) return;
  let dt = Math.min(0.05, (now - lastNow) / 1000);
  lastNow = now;
  if (dt > 0) fpsEma = fpsEma * 0.95 + (1 / dt) * 0.05;
  if (fpsEma < 40) { fpsLowT += dt; if (fpsLowT > 2.5) { stepFpsGuard(); fpsLowT = 0; } }
  else fpsLowT = 0;
  // Time scale: hit-stop owns the freeze, slow-mo after it.
  if (state.hitStopT > 0) {
    state.hitStopT -= dt;
    state.timeScale = state.hitStopT > 0 ? 0 : (state.slowMoT > 0 ? 0.35 : 1);
  } else if (state.slowMoT > 0) {
    state.slowMoT -= dt;
    state.timeScale = state.slowMoT > 0 ? 0.35 : 1;
  } else state.timeScale = 1;
  const sdt = dt * state.timeScale;
  state.trauma = Math.max(0, state.trauma - dt * 1.6);
  if (state.flashT > 0) {
    state.flashT = Math.max(0, state.flashT - dt * 2.2);
    $('hit-flash').style.opacity = String(state.flashT);
  }
  scheduleMusic();
  const t = now / 1000;

  if (state.phase === 'menu') {
    // Live demo: the solver plays floor 1 behind the menu.
    state.demoTimer += sdt;
    if (!stepAnim && state.demoTimer > 0.55) {
      state.demoTimer = 0;
      if (state.demoStep >= state.demoPath.length || state.demoRun.phase !== 'playing') {
        state.demoRun = createRun(FLOORS[0]);
        state.demoPath = solve(FLOORS[0]).path;
        state.demoStep = 0;
        placeDelver(state.demoRun, true);
        placeEnemies(state.demoRun);
      } else {
        doStep(state.demoRun, state.demoPath[state.demoStep++], true);
      }
    }
    syncVisuals(state.demoRun, t);
    frameCamera(dt, state.demoRun, true);
  } else if (state.phase === 'playing' && state.run) {
    const run = state.run;
    run.time += sdt;
    if (state.readyT > 0) state.readyT -= sdt;
    if (state.autopilot && !stepAnim && !fallAnim && run.phase === 'playing') {
      state.autoTimer += sdt;
      if (state.autoTimer > 0.42) {
        state.autoTimer = 0;
        if (!state.autoPlan || state.autoPlan.length === 0) {
          const sol = solveFromRun(run);
          state.autoPlan = sol ? [...sol.path] : [];
        }
        if (state.autoPlan.length > 0) queueStep(state.autoPlan.shift());
      }
    }
    if (!stepAnim && !fallAnim && state.readyT <= 0 && stepQueue.length > 0 && run.phase === 'playing') {
      doStep(run, stepQueue.shift());
    }
    if (state.endTimer !== null) {
      state.endTimer -= dt;
      if (state.endTimer <= 0) { state.endTimer = null; endRun(); }
    }
    syncVisuals(run, t);
    frameCamera(dt, run, false);
    updateHUD();
  } else {
    const run = state.run || state.demoRun;
    if (run) syncVisuals(run, t);
    frameCamera(dt, run, false);
  }

  // Step animation: delver + enemies glide to their new cells.
  if (stepAnim) {
    stepAnim.t += sdt;
    const k = clamp(stepAnim.t / stepAnim.dur, 0, 1);
    const ease = 1 - Math.pow(1 - k, 3);
    if (delverMesh) {
      delverMesh.position.lerpVectors(stepAnim.delverFrom, stepAnim.delverTo, ease);
      delverMesh.position.y = Math.sin(k * Math.PI) * 0.12;
    }
    const run = stepAnim.isDemo ? state.demoRun : state.run;
    if (run) {
      for (const m of stepAnim.enemyMoves) {
        const spawn = currentFloor.spawns[m.id];
        const g = enemyMeshes.get(spawn);
        if (g) g.position.lerpVectors(m.from, m.to, ease);
      }
    }
    if (k >= 1) {
      if (delverMesh) { delverMesh.position.copy(stepAnim.delverTo); delverMesh.position.y = 0; }
      if (run) placeEnemies(run);
      stepAnim = null;
    }
  }
  // Wall bump: lean toward the wall, spring back. Visual only; the
  // sim never moved (wall steps spend no turn).
  if (bumpAnim && delverMesh && !stepAnim) {
    bumpAnim.t += sdt;
    const k = clamp(bumpAnim.t / bumpAnim.dur, 0, 1);
    const d = DIRS[bumpAnim.dir];
    const run2 = state.run;
    if (run2 && d) {
      const w2 = cellToWorld(currentFloor, run2.x, run2.y);
      const s = Math.sin(k * Math.PI);
      delverMesh.position.set(w2.x + d.x * s * 0.22, 0, w2.z + d.y * s * 0.22);
    }
    if (k >= 1) {
      bumpAnim = null;
      if (run2) placeDelver(run2);
    }
  }
  // Fall animation.
  if (fallAnim && delverMesh) {
    fallAnim.t += sdt;
    const k = clamp(fallAnim.t / fallAnim.dur, 0, 1);
    const d = DIRS[fallAnim.dir] || { x: 0, y: 1 };
    delverMesh.position.y = -k * k * 4.5;
    delverMesh.position.x += d.x * sdt * 1.2;
    delverMesh.position.z += d.y * sdt * 1.2;
    delverMesh.rotation.x += sdt * 3;
    delverMesh.rotation.z += sdt * 2.2;
    if (k >= 1) fallAnim = null;
  }
  updateParticles(sdt);

  if (now - lastPerfNow > 500) {
    lastPerfNow = now;
    const f = fpsInfo();
    $('perf-line').textContent = `Performance: ${f.fps} fps · render scale ${f.pixelRatio}x${f.guardActive ? ' · FPS guard active' : ''}`;
  }
  renderer.render(scene, camera);
}

// ---------------------------------------------------------------- resize / context
window.addEventListener('resize', () => {
  if (!renderer || !camera) return;
  camera.aspect = window.innerWidth / window.innerHeight;
  camera.updateProjectionMatrix();
  renderer.setPixelRatio(Math.min(window.devicePixelRatio || 1, dprCap));
  renderer.setSize(window.innerWidth, window.innerHeight);
});
window.addEventListener('webglcontextlost', (e) => {
  e.preventDefault();
  if (state.phase === 'playing') pauseGame();
});
window.addEventListener('webglcontextrestored', () => { /* renderer recovers on next frame */ });

// ---------------------------------------------------------------- test hooks
function info() {
  const run = state.phase === 'menu' ? state.demoRun : state.run;
  const floor = run ? run.floor : currentFloor;
  const w = run ? cellToWorld(floor, run.x, run.y) : { x: 0, z: 0 };
  return {
    phase: state.phase,
    version: VERSION,
    floorId: state.floorId,
    x: run ? run.x : null,
    y: run ? run.y : null,
    hp: run ? run.hp : 0,
    maxHp: run ? run.maxHp : 0,
    shardsGot: run ? shardsGot(run) : 0,
    shardsTotal: floor.shards.length,
    hasKey: run ? run.hasKey : false,
    exitOpen: run ? exitOpen(run) : false,
    turns: run ? run.turns : 0,
    parTurns: floor.parTurns,
    enemiesAlive: run ? run.enemies.filter((e) => e.alive).length : 0,
    enemies: run ? run.enemies.map((e) => ({ id: e.id, type: e.type, x: e.x, y: e.y, hp: e.hp, alive: e.alive })) : [],
    score: run ? run.score : 0,
    time: run ? +run.time.toFixed(2) : 0,
    runPhase: run ? run.phase : null,
    loseReason: run ? run.loseReason : null,
    lastDenied: state.lastDenied,
    lastEvent: run ? run.lastEvent : null,
    screen: worldToScreen(w.x, 0.4, w.z),
    delverScreen: delverMesh ? worldToScreen(delverMesh.position.x, delverMesh.position.y + 0.4, delverMesh.position.z) : null,
    autopilot: state.autopilot,
    unlocked: save.unlocked,
    demoStep: state.demoStep,
    trauma: +state.trauma.toFixed(3),
    timeScale: state.timeScale,
    fps: Math.round(fpsEma),
    fpsGuard: fpsInfo(),
  };
}
function feelInfo() {
  const shakeSetting = (settings.shake ?? 100) / 100;
  return {
    trauma: +state.trauma.toFixed(3),
    shakeSetting,
    shakeAmp: +(state.trauma * state.trauma * 0.35 * shakeSetting).toFixed(4),
    timeScale: state.timeScale,
    flashT: +state.flashT.toFixed(3),
    flashEnabled: settings.flash !== false,
    particlesAlive: particlesAlive(),
    bumpActive: !!bumpAnim,
    fxCounts: { ...state.fxCounts },
  };
}
window.__abyss = {
  version: VERSION,
  get run() { return state.run; },
  get demoRun() { return state.demoRun; },
  get phase() { return state.phase; },
  get state() { return state; },
  get save() { return save; },
  floors: FLOORS,
  info,
  feel: feelInfo,
  audio: audioInfo,
  fps: fpsInfo,
  startFloor: (id) => startFloor(id, true),
  step: (action) => queueStep(action),
  autopilot(on) { state.autopilot = !!on; state.autoTimer = 0; state.autoPlan = null; },
  pause: pauseGame,
  resume: resumeGame,
  quitToMenu,
  setMuted(m) { if (!!m !== state.muted) toggleMute(); },
  setShake(p) { setShake(p * 100); },
  setFlash,
  setMusic,
  setSfx,
  setTextSize,
  setContrast,
  triggerFpsGuard() { stepFpsGuard(); return dprCap; },
  get dprCap() { return dprCap; },
  worldToScreen,
};

// ---------------------------------------------------------------- boot
initGeo();
initParticles();
applySettings();
updateMuteButtons();
if (!webglOK || !renderer) {
  $('webgl-error').classList.remove('hidden');
  showMenu();
} else {
  showMenu();
  const floorParam = Number(params.get('floor'));
  if (floorParam >= 1 && floorParam <= FLOORS.length) {
    startFloor(floorParam, true);
  }
  requestAnimationFrame(frame);
}
