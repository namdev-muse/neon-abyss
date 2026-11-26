// Neon Abyss v0.2.0 — pure simulation core (no DOM, no Three.js).
//
// A 3D neon turn-based dungeon crawler: step one cell at a time
// across floating voxel floors where every step is a turn — chasers
// advance, sentries fire down their lanes, spike traps pulse on a
// fixed rhythm. Bump an enemy to strike it; it strikes back on its
// turn if adjacent. Collect every shard, take the key, then step
// onto the exit portal to descend. HP is the budget — waste turns
// in the open and the floor kills you. Walls block steps (denied,
// no turn spent); stepping off the platform edge drops the delver
// and fails the floor.
//
// Enemy positions, sentry lanes and trap states are live feedback
// of the player's own last action, never a prediction oracle: they
// show the floor as it IS, not what to do next. There is no
// auto-move, no next-step hint, no safe-tile oracle.
//
// Coordinates: grid cells (x east, y south, matching screen rows
// when viewed from the south). Directions: 'E' | 'W' | 'N' | 'S'.
// A player action is a direction (step or bump) or 'WAIT'.
//
// Deterministic: floors are hand-built from fixed grids; enemy
// turns run in a fixed order with fixed tie-breaks; the solver
// (A* over position + HP + shards/key + enemy state + turn phase)
// gives identical results for identical inputs.

export const VERSION = '0.2.0';

export const DIRS = {
  E: { x: 1, y: 0 },
  W: { x: -1, y: 0 },
  N: { x: 0, y: -1 },
  S: { x: 0, y: 1 },
};
export const DIR_LIST = ['E', 'W', 'N', 'S'];
export const ACTIONS = ['E', 'W', 'N', 'S', 'WAIT'];
// Deterministic tie-break order for enemy movement.
const ENEMY_ORDER = ['N', 'E', 'S', 'W'];

export const COLOURS = {
  delver: '#22e6ff',
  chaser: '#ff2e9e',
  sentry: '#9d4dff',
  gold: '#ffdf2e',
  exit: '#7dff4d',
  spike: '#ff5200',
  floor: '#1b1b3a',
  wall: '#2a2a55',
};

export const ENEMY_STATS = {
  chaser: { hp: 2, name: 'Chaser' },
  sentry: { hp: 1, name: 'Sentry' },
};

// ---------------------------------------------------------------- helpers
export function clamp(v, lo, hi) { return v < lo ? lo : v > hi ? hi : v; }
export function mulberry32(seed) {
  let a = seed >>> 0;
  return function () {
    a |= 0; a = (a + 0x6D2B79F5) | 0;
    let t = Math.imul(a ^ (a >>> 15), 1 | a);
    t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t;
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}
export function cellKey(x, y) { return x + ',' + y; }
function manhattan(ax, ay, bx, by) { return Math.abs(ax - bx) + Math.abs(ay - by); }

// ---------------------------------------------------------------- floors
// Grid legend: '#' wall (blocks), '.' floor, ' ' void (no platform —
// stepping there drops the delver), 'S' start, 'X' exit, '*' shard,
// 'K' key, 'C' chaser spawn, 'T' sentry spawn, '^' spike trap.
// Sentries face a fixed direction from def.sentries (same order as
// the 'T' cells are scanned). Spike traps are armed when
// turn % trapPeriod === trapPhase (turn counting from 1 after the
// player's first action resolves). parTurns is the solver's minimum
// (verified by tests/bot.js).
function parseFloor(def) {
  const rows = def.grid.length;
  const cols = Math.max(...def.grid.map((r) => r.length));
  const floor = new Set();
  const walls = new Set();
  const shards = [];
  const traps = [];
  const spawns = [];
  let start = null;
  let exit = null;
  let key = null;
  for (let y = 0; y < rows; y++) {
    const row = def.grid[y];
    for (let x = 0; x < cols; x++) {
      const ch = row[x] || ' ';
      if (ch === ' ') continue;
      floor.add(cellKey(x, y));
      if (ch === '#') walls.add(cellKey(x, y));
      else if (ch === 'S') start = { x, y };
      else if (ch === 'X') exit = { x, y };
      else if (ch === '*') shards.push({ x, y, index: shards.length });
      else if (ch === 'K') key = { x, y };
      else if (ch === 'C') spawns.push({ x, y, type: 'chaser' });
      else if (ch === 'T') spawns.push({ x, y, type: 'sentry' });
      else if (ch === '^') traps.push({ x, y });
    }
  }
  const sentryDirs = def.sentries || [];
  let sIdx = 0;
  for (const s of spawns) {
    if (s.type === 'sentry') {
      s.dir = sentryDirs[sIdx] || 'S';
      sIdx++;
    }
  }
  return { ...def, cols, rows, floor, walls, shards, traps, spawns, start, exit, key };
}

export const FLOORS = [
  parseFloor({
    id: 1,
    name: 'First Descent',
    hint: 'Grab the shard and the key, then reach the exit. The chaser hunts you every turn — bump it twice to fell it, or keep your distance.',
    accent: '#22e6ff',
    startHp: 6,
    trapPeriod: 3, trapPhase: 0,
    grid: [
      '..........',
      '.S..*..K..',
      '.....##...',
      '..C.......',
      '.....##...',
      '....X.....',
    ],
    parTurns: 13,
  }),
  parseFloor({
    id: 2,
    name: 'Crossfire',
    hint: 'The sentry fires down its lane every turn you stand in it. Spikes arm on a rhythm — cross them on the safe beat.',
    accent: '#ff2e9e',
    sentries: ['S'],
    startHp: 5,
    trapPeriod: 3, trapPhase: 1,
    grid: [
      '..............',
      '.S......T.....',
      '......##......',
      '..*...^^...K..',
      '......##......',
      '....C.....*...',
      '..........X...',
    ],
    parTurns: 18,
  }),
  parseFloor({
    id: 3,
    name: 'The Deep',
    hint: 'Two chasers, a sentry and live spikes. Every turn in the open costs blood — plan the whole route.',
    accent: '#ffdf2e',
    sentries: ['W'],
    startHp: 5,
    trapPeriod: 2, trapPhase: 0,
    grid: [
      '.............',
      '.S...##..*...',
      '.....##......',
      '..*..^^...C..',
      '....##.......',
      '.C......T.K..',
      '...*..##.....',
      '.........X...',
    ],
    parTurns: 28,
  }),
  parseFloor({
    id: 4,
    name: 'Switchbacks',
    hint: 'The walls fold the floor into switchbacks. A chaser guards each fold — use the bends to break its line.',
    accent: '#4dffc3',
    startHp: 5,
    trapPeriod: 3, trapPhase: 0,
    grid: [
      '..............',
      '.S....##..*...',
      '......##......',
      '..*...##...C..',
      '......##......',
      '.C....##..K...',
      '.X............',
    ],
    parTurns: 33,
  }),
  parseFloor({
    id: 5,
    name: 'Twin Lanes',
    hint: 'Two sentries sweep opposite lanes. Cross between their beats, and do not linger where the lanes overlap.',
    accent: '#ff4d6d',
    sentries: ['S', 'N'],
    startHp: 5,
    trapPeriod: 3, trapPhase: 2,
    grid: [
      '...............',
      '.S....T.....*..',
      '......##.......',
      '..*...##.......',
      '......##....K..',
      '....C.##.......',
      '......##....T..',
      '.X.....*.......',
    ],
    parTurns: 37,
  }),
  parseFloor({
    id: 6,
    name: 'The Pack',
    hint: 'The pack hunts in pairs now, over live spikes. Keep moving — a cornered delver is a dead one.',
    accent: '#b6ff4d',
    sentries: ['N'],
    startHp: 5,
    trapPeriod: 2, trapPhase: 1,
    grid: [
      '.X.............',
      '.S..*..##....*.',
      '.....##..^^....',
      '.C...##....C...',
      '.....##...^^...',
      '..*..##........',
      '.....##..T...K.',
      '.......*.......',
    ],
    parTurns: 41,
  }),
  parseFloor({
    id: 7,
    name: 'Spike Garden',
    hint: 'Spikes bloom across the whole floor on a fast rhythm. Read the beat before every step.',
    accent: '#ff9e2e',
    sentries: ['W'],
    startHp: 5,
    trapPeriod: 2, trapPhase: 0,
    grid: [
      '...............',
      '.S..^^......*..',
      '....^^..##.....',
      '..*.....##..C*.',
      '....^^..##..###',
      '.C..^^........*',
      '....^^..##..###',
      '......T....K...',
      '.X.............',
    ],
    parTurns: 45,
  }),
  parseFloor({
    id: 8,
    name: 'The Crossing',
    hint: 'Sentry lanes cross the chaser grounds. Every route trades one threat for another — pick your poison.',
    accent: '#4dd8ff',
    sentries: ['E', 'E', 'E'],
    startHp: 5,
    trapPeriod: 3, trapPhase: 1,
    grid: [
      '................',
      '.S....T.......*.',
      '................',
      '############....',
      '.*...........K..',
      'T...............',
      '....############',
      '.C..........*...',
      '.....T........X.',
    ],
    parTurns: 49,
  }),
  parseFloor({
    id: 9,
    name: 'The Vault',
    hint: 'The key sits deep in the vault wing, behind sentry lanes. Plan the full loop before you step.',
    accent: '#ffd24d',
    sentries: ['S', 'N', 'N'],
    startHp: 5,
    trapPeriod: 3, trapPhase: 0,
    grid: [
      '................',
      '.S....##T....*..',
      '......##..####..',
      '..C...##..#..K..',
      '......##..#....',
      '......##..####..',
      '......##.*......',
      '.*....##..####..',
      '......##..#..*..',
      '.X.....T.....T..',
    ],
    parTurns: 51,
  }),
  parseFloor({
    id: 10,
    name: 'Four Corners',
    hint: 'The floor folds into vertical shafts. A shard waits at the far end of every shaft.',
    accent: '#c44dff',
    sentries: ['S', 'N'],
    startHp: 5,
    trapPeriod: 2, trapPhase: 1,
    grid: [
      '....#.......#...',
      '.S..#.*.....#.*T',
      '....#...#...#...',
      '....#...#...#...',
      '....#...#...#...',
      '....#...#...#...',
      '....#...#...#...',
      '....#...#...#..X',
      '.*......#.C.....',
      '.T......#.*...K.',
    ],
    parTurns: 54,
  }),
  parseFloor({
    id: 11,
    name: 'Glass Jaw',
    hint: 'Four hit points and no slack. One wasted turn in the open ends the descent.',
    accent: '#ff4dd8',
    sentries: ['W', 'W'],
    startHp: 4,
    trapPeriod: 2, trapPhase: 0,
    grid: [
      '................',
      '.S...........*T.',
      '................',
      '############....',
      '.*.....C.....K..',
      '................',
      '....############',
      '.*............*.',
      '................',
      '...X.T..........',
    ],
    parTurns: 60,
  }),
  parseFloor({
    id: 12,
    name: 'Abyssal Crown',
    hint: 'Five shards across four bands. The crown floor takes everything you have learned.',
    accent: '#4dff88',
    sentries: ['W', 'N'],
    startHp: 6,
    trapPeriod: 2, trapPhase: 1,
    grid: [
      '................',
      '.S...........*..',
      '................',
      '############....',
      '.*.....C.....K..',
      '..............T.',
      '....############',
      '.*............*.',
      '................',
      '############....',
      'X...........T.*.',
    ],
    parTurns: 63,
  }),
];

export function floorById(id) {
  return FLOORS.find((f) => f.id === id) || null;
}

export function isFloor(floor, x, y) {
  return floor.floor.has(cellKey(x, y));
}
export function isWall(floor, x, y) {
  return floor.walls.has(cellKey(x, y));
}
export function shardAt(floor, x, y) {
  return floor.shards.find((s) => s.x === x && s.y === y) || null;
}
export function trapAt(floor, x, y) {
  return floor.traps.find((t) => t.x === x && t.y === y) || null;
}
// A trap is armed at the END of turns where turn % period === phase
// (turn is the 1-based count of resolved player actions).
export function trapArmed(floor, turn) {
  return turn % floor.trapPeriod === floor.trapPhase;
}

// ---------------------------------------------------------------- run
export function createRun(floor) {
  return {
    floor,
    x: floor.start.x,
    y: floor.start.y,
    hp: floor.startHp,
    maxHp: floor.startHp,
    shards: floor.shards.map(() => false),
    hasKey: false,
    enemies: floor.spawns.map((s, i) => ({
      id: i,
      type: s.type,
      x: s.x,
      y: s.y,
      hp: ENEMY_STATS[s.type].hp,
      dir: s.dir || null,
      alive: true,
    })),
    turns: 0,
    time: 0,
    phase: 'playing', // 'playing' | 'won' | 'lost'
    loseReason: null, // 'fell' | 'hp'
    score: 0,
    scoreParts: null,
    lastEvent: null, // { type, ... } for the game layer's feedback
    lastStep: null, // { action, fromX, fromY, toX, toY } for animation
    lastEnemyMoves: [], // [{ id, fromX, fromY, toX, toY, struck, fired }]
    lastDamage: null, // { source, hpLeft } for feedback naming
  };
}

export function startRun(floorId) {
  const floor = floorById(floorId);
  return floor ? createRun(floor) : null;
}

export function shardsGot(run) {
  return run.shards.filter(Boolean).length;
}
export function allShards(run) {
  return run.shards.every(Boolean);
}
export function exitOpen(run) {
  return run.hasKey && allShards(run);
}
export function enemyAt(run, x, y) {
  return run.enemies.find((e) => e.alive && e.x === x && e.y === y) || null;
}

// Score: clear 1000 + shard 100 each + HP kept 150/HP +
// turn-efficiency bonus vs par.
export function computeScore(run) {
  const clear = 1000;
  const shardPts = shardsGot(run) * 100;
  const hpPts = Math.max(0, run.hp) * 150;
  const efficiency = Math.max(0, (run.floor.parTurns * 3 - run.turns)) * 10;
  return { clear, shards: shardPts, hp: hpPts, efficiency, total: clear + shardPts + hpPts + efficiency };
}

// BFS distance field from the player over floor cells (walls and
// living enemies block; the player's own cell is distance 0).
// Array-backed for solver speed.
function distanceField(run) {
  const floor = run.floor;
  const cols = floor.cols;
  const dist = new Int32Array(cols * floor.rows).fill(-1);
  const queue = [run.y * cols + run.x];
  dist[run.y * cols + run.x] = 0;
  let head = 0;
  while (head < queue.length) {
    const cur = queue[head++];
    const cx = cur % cols;
    const cy = (cur / cols) | 0;
    const d0 = dist[cur];
    for (const dir of ENEMY_ORDER) {
      const d = DIRS[dir];
      const nx = cx + d.x;
      const ny = cy + d.y;
      if (nx < 0 || ny < 0 || nx >= cols || ny >= floor.rows) continue;
      const ni = ny * cols + nx;
      if (dist[ni] !== -1) continue;
      if (!isFloor(floor, nx, ny) || isWall(floor, nx, ny)) continue;
      if (enemyAt(run, nx, ny)) continue;
      dist[ni] = d0 + 1;
      queue.push(ni);
    }
  }
  return dist;
}
function distAt(dist, floor, x, y) {
  if (x < 0 || y < 0 || x >= floor.cols || y >= floor.rows) return -1;
  return dist[y * floor.cols + x];
}

// Does a sentry have line of sight to the player? Scan its facing
// direction; walls and other living enemies block the shot.
export function sentryHasShot(run, sentry) {
  if (!sentry.alive || sentry.type !== 'sentry' || !sentry.dir) return false;
  const d = DIRS[sentry.dir];
  let x = sentry.x;
  let y = sentry.y;
  for (let i = 0; i < 64; i++) {
    x += d.x;
    y += d.y;
    if (!isFloor(run.floor, x, y) || isWall(run.floor, x, y)) return false;
    if (x === run.x && y === run.y) return true;
    if (enemyAt(run, x, y)) return false;
  }
  return false;
}

// One enemy's turn. Mutates run; records animation + damage info.
function enemyTurn(run, enemy) {
  const rec = { id: enemy.id, fromX: enemy.x, fromY: enemy.y, toX: enemy.x, toY: enemy.y, struck: false, fired: false };
  if (enemy.type === 'chaser') {
    if (manhattan(enemy.x, enemy.y, run.x, run.y) === 1) {
      run.hp -= 1;
      rec.struck = true;
      run.lastDamage = { source: 'Chaser', hpLeft: run.hp };
    } else {
      const dist = distanceField(run);
      let best = null;
      let bestD = Infinity;
      for (const dir of ENEMY_ORDER) {
        const d = DIRS[dir];
        const nx = enemy.x + d.x;
        const ny = enemy.y + d.y;
        if (!isFloor(run.floor, nx, ny) || isWall(run.floor, nx, ny)) continue;
        if (nx === run.x && ny === run.y) continue;
        if (enemyAt(run, nx, ny)) continue;
        const dd = distAt(dist, run.floor, nx, ny);
        if (dd === -1) continue;
        if (dd < bestD) { bestD = dd; best = { x: nx, y: ny }; }
      }
      if (best) {
        enemy.x = best.x;
        enemy.y = best.y;
        rec.toX = best.x;
        rec.toY = best.y;
      }
    }
  } else if (enemy.type === 'sentry') {
    if (sentryHasShot(run, enemy)) {
      run.hp -= 1;
      rec.fired = true;
      run.lastDamage = { source: 'Sentry', hpLeft: run.hp };
    }
  }
  run.lastEnemyMoves.push(rec);
}

// Take one player action: a direction ('E'|'W'|'N'|'S') or 'WAIT'.
// Returns an outcome string:
//   'moved' | 'bumped' | 'waited' | 'won' | 'fell' | 'hp' |
//   'wall' | 'exitlocked' | 'over'
// Wall steps and locked-exit steps are denied (no turn spent) and
// named via run.lastEvent so the game layer can fire the denied
// cue — never silence (Tide lesson).
export function stepPlayer(run, action) {
  if (run.phase !== 'playing') return 'over';
  const floor = run.floor;
  run.lastEnemyMoves = [];
  run.lastDamage = null;
  let outcome = 'moved';

  if (action === 'WAIT') {
    outcome = 'waited';
    run.lastStep = { action, fromX: run.x, fromY: run.y, toX: run.x, toY: run.y };
    run.lastEvent = { type: 'waited' };
  } else {
    const d = DIRS[action];
    if (!d) return 'over';
    const nx = run.x + d.x;
    const ny = run.y + d.y;
    if (isWall(floor, nx, ny)) {
      run.lastEvent = { type: 'wall', dir: action };
      return 'wall';
    }
    const target = enemyAt(run, nx, ny);
    if (target) {
      // Bump attack: strike the enemy, the delver stays put.
      target.hp -= 1;
      const killed = target.hp <= 0;
      if (killed) target.alive = false;
      run.lastStep = { action, fromX: run.x, fromY: run.y, toX: run.x, toY: run.y };
      run.lastEvent = {
        type: killed ? 'kill' : 'bump',
        enemyId: target.id, enemyType: target.type, enemyHpLeft: Math.max(0, target.hp),
      };
      outcome = 'bumped';
    } else {
      const fromX = run.x;
      const fromY = run.y;
      run.x = nx;
      run.y = ny;
      run.lastStep = { action, fromX, fromY, toX: nx, toY: ny };
      if (!isFloor(floor, nx, ny)) {
        run.turns += 1;
        run.phase = 'lost';
        run.loseReason = 'fell';
        run.lastEvent = { type: 'fell', dir: action };
        return 'fell';
      }
      if (nx === floor.exit.x && ny === floor.exit.y && !exitOpen(run)) {
        // Locked exit: denied, no turn spent, delver stays put.
        run.x = fromX;
        run.y = fromY;
        run.lastStep = { action, fromX, fromY, toX: fromX, toY: fromY };
        run.lastEvent = {
          type: 'exitlocked',
          needsKey: !run.hasKey,
          shardsLeft: floor.shards.length - shardsGot(run),
        };
        return 'exitlocked';
      }
      // Pickups on the landing cell.
      const shard = shardAt(floor, nx, ny);
      if (shard && !run.shards[shard.index]) {
        run.shards[shard.index] = true;
        run.lastEvent = { type: 'shard', index: shard.index, got: shardsGot(run), total: floor.shards.length };
      } else if (floor.key && nx === floor.key.x && ny === floor.key.y && !run.hasKey) {
        run.hasKey = true;
        run.lastEvent = { type: 'key' };
      } else {
        run.lastEvent = { type: 'moved', dir: action };
      }
      // Win check happens before the enemy turn: stepping onto the
      // open exit descends immediately.
      if (nx === floor.exit.x && ny === floor.exit.y && exitOpen(run)) {
        run.turns += 1;
        run.phase = 'won';
        run.scoreParts = computeScore(run);
        run.score = run.scoreParts.total;
        run.lastEvent = { type: 'won' };
        return 'won';
      }
    }
  }

  // The player's action resolved: one turn passes, enemies act in
  // fixed spawn order, then armed spikes bite.
  run.turns += 1;
  for (const enemy of run.enemies) {
    if (!enemy.alive) continue;
    enemyTurn(run, enemy);
    if (run.hp <= 0) break;
  }
  if (run.hp > 0 && trapAt(floor, run.x, run.y) && trapArmed(floor, run.turns)) {
    run.hp -= 1;
    run.lastDamage = { source: 'Spikes', hpLeft: run.hp };
    run.lastEvent = { type: 'trap', hpLeft: run.hp };
  }
  if (run.hp <= 0) {
    run.phase = 'lost';
    run.loseReason = 'hp';
    run.lastEvent = { type: 'hp', source: run.lastDamage ? run.lastDamage.source : 'the deep' };
    return 'hp';
  }
  // Surface enemy damage by name when it happened (Talon lesson:
  // feedback names what hit you and the HP left) — unless a pickup
  // event already owns this turn's headline.
  if (run.lastDamage && run.lastEvent && run.lastEvent.type === 'moved') {
    run.lastEvent = { type: 'hit', source: run.lastDamage.source, hpLeft: run.hp };
  }
  return outcome;
}

export function rankFor(result) {
  // S: cleared in par turns. A: within par + 4. B: cleared.
  if (!result || !result.won) return null;
  const par = result.parTurns !== undefined ? result.parTurns : (result.floor ? result.floor.parTurns : result.par);
  if (typeof par !== 'number') return 'B';
  if (result.turns <= par) return 'S';
  if (result.turns <= par + 4) return 'A';
  return 'B';
}

// ---------------------------------------------------------------- solver
// A* over (player x/y/hp, shard mask, key, enemy x/y/hp/alive,
// turn phase). The heuristic is the Manhattan distance to the
// nearest remaining objective (uncollected shard / key) plus that
// objective's distance to the exit — admissible (enemies and walls
// only ever add turns), so the first solution found is a minimum-
// turn line. Returns { turns, path } with path a list of actions,
// or null if unsolvable.
function stateKey(run) {
  const mask = run.shards.map((s) => (s ? '1' : '0')).join('');
  const es = run.enemies.map((e) => (e.alive ? e.x + ',' + e.y + ',' + e.hp : 'x')).join(';');
  return run.x + ',' + run.y + '|' + run.hp + '|' + mask + '|' + (run.hasKey ? 1 : 0) + '|' + es + '|' + (run.turns % run.floor.trapPeriod);
}
function heuristic(run) {
  const floor = run.floor;
  const objectives = [];
  floor.shards.forEach((s, i) => { if (!run.shards[i]) objectives.push(s); });
  if (!run.hasKey && floor.key) objectives.push(floor.key);
  if (objectives.length === 0) return manhattan(run.x, run.y, floor.exit.x, floor.exit.y);
  let best = Infinity;
  for (const o of objectives) {
    const h = manhattan(run.x, run.y, o.x, o.y) + manhattan(o.x, o.y, floor.exit.x, floor.exit.y);
    if (h < best) best = h;
  }
  return best;
}
function cloneRun(run) {
  return {
    floor: run.floor,
    x: run.x, y: run.y, hp: run.hp, maxHp: run.maxHp,
    shards: [...run.shards],
    hasKey: run.hasKey,
    enemies: run.enemies.map((e) => ({ id: e.id, type: e.type, x: e.x, y: e.y, hp: e.hp, dir: e.dir, alive: e.alive })),
    turns: run.turns, time: run.time,
    phase: run.phase, loseReason: run.loseReason,
    score: run.score, scoreParts: run.scoreParts,
    lastEvent: null, lastStep: null, lastEnemyMoves: [], lastDamage: null,
  };
}

export function solveFromRun(startRun) {
  const start = cloneRun(startRun);
  start.phase = 'playing';
  // Binary heap keyed on f.
  const heap = [];
  const push = (node) => {
    heap.push(node);
    let i = heap.length - 1;
    while (i > 0) {
      const p = (i - 1) >> 1;
      if (heap[p].f <= heap[i].f) break;
      [heap[p], heap[i]] = [heap[i], heap[p]];
      i = p;
    }
  };
  const pop = () => {
    const top = heap[0];
    const last = heap.pop();
    if (heap.length > 0) {
      heap[0] = last;
      let i = 0;
      for (;;) {
        const l = 2 * i + 1;
        const r = l + 1;
        let m = i;
        if (l < heap.length && heap[l].f < heap[m].f) m = l;
        if (r < heap.length && heap[r].f < heap[m].f) m = r;
        if (m === i) break;
        [heap[m], heap[i]] = [heap[i], heap[m]];
        i = m;
      }
    }
    return top;
  };
  push({ run: start, g: 0, f: heuristic(start), path: [] });
  const bestG = new Map([[stateKey(start), 0]]);
  let nodes = 0;
  const maxNodes = 600000;
  while (heap.length > 0) {
    const cur = pop();
    if (++nodes > maxNodes) return null;
    if (cur.g > (bestG.get(stateKey(cur.run)) ?? Infinity)) continue;
    for (const action of ACTIONS) {
      const next = cloneRun(cur.run);
      const out = stepPlayer(next, action);
      if (out === 'wall' || out === 'exitlocked' || out === 'over') continue;
      const path = [...cur.path, action];
      if (out === 'won') return { turns: path.length, path };
      if (next.phase !== 'playing') continue;
      const k = stateKey(next);
      const g = path.length;
      if (g >= (bestG.get(k) ?? Infinity)) continue;
      bestG.set(k, g);
      push({ run: next, g, f: g + heuristic(next), path });
    }
  }
  return null;
}

export function solve(floor) {
  return solveFromRun(createRun(floor));
}

// ---------------------------------------------------------------- save
export const RANK_ORDER = { B: 1, A: 2, S: 3 };
export function defaultSave() {
  return {
    version: 1,
    best: {}, // floorId -> { score, turns, hp, won, rank? }
    unlocked: 1, // highest floor id unlocked
    settings: {
      muted: false, volume: 60, shake: 100, music: true, sfx: true,
      flash: true, textSize: 'normal', contrast: false,
    },
  };
}
export function serializeSave(save) { return JSON.stringify(save); }
export function parseSave(raw) {
  try {
    const s = JSON.parse(raw);
    if (!s || typeof s !== 'object') return defaultSave();
    const d = defaultSave();
    const best = {};
    for (const [id, entry] of Object.entries(s.best || {})) {
      if (!entry || typeof entry !== 'object') continue;
      const kept = { ...entry };
      if (kept.rank !== undefined && !['S', 'A', 'B'].includes(kept.rank)) delete kept.rank;
      best[id] = kept;
    }
    return {
      version: 1,
      best,
      unlocked: Number.isInteger(s.unlocked) ? clamp(s.unlocked, 1, FLOORS.length) : 1,
      settings: { ...d.settings, ...(s.settings || {}) },
    };
  } catch {
    return defaultSave();
  }
}
export function recordBest(save, floorId, result) {
  if (!result.won) return save;
  const prev = save.best[floorId];
  const better = !prev || result.score > prev.score;
  let rank = prev ? prev.rank : undefined;
  const r = rankFor(result);
  if (r && (!rank || RANK_ORDER[r] > RANK_ORDER[rank])) rank = r;
  if (better) {
    save.best[floorId] = { score: result.score, turns: result.turns, hp: result.hp, won: true };
  }
  if (rank && save.best[floorId]) save.best[floorId].rank = rank;
  if (floorId < FLOORS.length && save.unlocked < floorId + 1) save.unlocked = floorId + 1;
  return save;
}
export function isFloorUnlocked(save, floorId) {
  return floorId <= save.unlocked;
}

// ---------------------------------------------------------------- feedback
// Game-feel tiers (same shape as the other games): every event fires
// a bundle of layered responses within ~100ms. Denied events each
// get their own voice so the player can tell a wall from a locked
// exit by ear and eye, not only by toast (Tide lesson).
export const FEEDBACK = {
  step: { trauma: 0.1, hitStop: 0, sfx: 'step', flash: 0, particles: 5 },
  bump: { trauma: 0.3, hitStop: 0.05, sfx: 'bump', flash: 0.06, particles: 16 },
  kill: { trauma: 0.45, hitStop: 0.06, sfx: 'kill', flash: 0.1, particles: 30 },
  hit: { trauma: 0.35, hitStop: 0.05, sfx: 'hit', flash: 0.1, particles: 18 },
  shard: { trauma: 0.35, hitStop: 0.05, sfx: 'shard', flash: 0.08, particles: 24 },
  key: { trauma: 0.4, hitStop: 0.05, sfx: 'key', flash: 0.08, particles: 26 },
  trap: { trauma: 0.4, hitStop: 0.05, sfx: 'trap', flash: 0.1, particles: 20 },
  wall: { trauma: 0.18, hitStop: 0, sfx: 'wall', flash: 0, particles: 6 },
  exitlocked: { trauma: 0.12, hitStop: 0, sfx: 'exitlocked', flash: 0, particles: 8 },
  fell: { trauma: 0.8, hitStop: 0.12, sfx: 'fall', flash: 0.18, particles: 30 },
  hp: { trauma: 0.7, hitStop: 0.12, sfx: 'fail', flash: 0.16, particles: 24 },
  won: { trauma: 0.85, hitStop: 0.13, sfx: 'solve', flash: 0.2, particles: 60 },
  denied: { trauma: 0.08, hitStop: 0, sfx: 'denied', flash: 0, particles: 0 },
  queuefull: { trauma: 0.08, hitStop: 0, sfx: 'denied', flash: 0, particles: 0 },
};
export const FEEDBACK_TIERS = {
  small: { trauma: [0.1, 0.2], hitStop: 0 },
  medium: { trauma: [0.3, 0.5], hitStop: [0.04, 0.06] },
  large: { trauma: [0.7, 1.0], hitStop: [0.1, 0.15] },
};
export const FEEDBACK_LAYERS = ['sound', 'particles', 'shake', 'flash', 'number-pop'];
