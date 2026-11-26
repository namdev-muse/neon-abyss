// Neon Abyss v0.2.0 — smoke tests for the pure sim (physics.js).
// Run: node tests/smoke.js
import {
  VERSION, FLOORS, floorById, createRun, startRun, stepPlayer, solve,
  rankFor, shardsGot, allShards, exitOpen, enemyAt, isFloor, isWall,
  shardAt, trapAt, trapArmed, sentryHasShot, computeScore,
  defaultSave, serializeSave, parseSave, recordBest, isFloorUnlocked,
  FEEDBACK, FEEDBACK_TIERS, FEEDBACK_LAYERS, ENEMY_STATS,
} from '../physics.js';

let passed = 0;
let failed = 0;
function check(name, cond, extra) {
  if (cond) { passed++; console.log('  PASS ' + name); }
  else { failed++; console.error('  FAIL ' + name + (extra !== undefined ? ' — ' + extra : '')); }
}

console.log('smoke: Neon Abyss ' + VERSION);
check('VERSION is 0.2.0', VERSION === '0.2.0');
check('enemy stats defined (chaser 2 HP, sentry 1 HP)', ENEMY_STATS.chaser.hp === 2 && ENEMY_STATS.sentry.hp === 1);

// --- floor data sanity --------------------------------------------------------
check('12 floors defined', FLOORS.length === 12);
check('solver pars strictly increasing (difficulty curve)',
  FLOORS.every((f, i) => i === 0 || f.parTurns > FLOORS[i - 1].parTurns),
  FLOORS.map((f) => f.parTurns).join(','));
for (const f of FLOORS) {
  check(`floor ${f.id} ${f.name}: start, exit and key on floor`,
    isFloor(f, f.start.x, f.start.y) && isFloor(f, f.exit.x, f.exit.y) && f.key && isFloor(f, f.key.x, f.key.y));
  check(`floor ${f.id}: start is not the exit`, !(f.start.x === f.exit.x && f.start.y === f.exit.y));
  const cells = new Set();
  let overlap = false;
  const mark = (x, y) => { const k = x + ',' + y; if (cells.has(k)) overlap = true; cells.add(k); };
  mark(f.start.x, f.start.y);
  mark(f.exit.x, f.exit.y);
  mark(f.key.x, f.key.y);
  for (const s of f.shards) { mark(s.x, s.y); if (!isFloor(f, s.x, s.y) || isWall(f, s.x, s.y)) overlap = true; }
  for (const s of f.spawns) { mark(s.x, s.y); if (!isFloor(f, s.x, s.y) || isWall(f, s.x, s.y)) overlap = true; }
  for (const t of f.traps) { if (!isFloor(f, t.x, t.y) || isWall(f, t.x, t.y)) overlap = true; }
  check(`floor ${f.id}: no overlapping start/exit/key/shard/spawn cells`, !overlap);
  const run = createRun(f);
  check(`floor ${f.id}: starting state is NOT solved (no-input loses)`,
    run.phase === 'playing' && !exitOpen(run) && !(run.x === f.exit.x && run.y === f.exit.y));
  const sol = solve(f);
  check(`floor ${f.id}: solver finds a solution`, sol !== null);
  if (sol) {
    check(`floor ${f.id}: solver turns match parTurns`, sol.turns === f.parTurns, `solver=${sol.turns} par=${f.parTurns}`);
  }
}
check('floor 1 teaches with one shard and one chaser',
  FLOORS[0].shards.length === 1 && FLOORS[0].spawns.length === 1 && FLOORS[0].spawns[0].type === 'chaser');
check('floor 1 has generous HP (6)', FLOORS[0].startHp === 6);
check('floor 2 adds a sentry and spikes',
  FLOORS[1].spawns.some((s) => s.type === 'sentry') && FLOORS[1].traps.length >= 2);
check('floor 3 has two chasers, a sentry and spikes',
  FLOORS[2].spawns.filter((s) => s.type === 'chaser').length === 2 &&
  FLOORS[2].spawns.some((s) => s.type === 'sentry') && FLOORS[2].traps.length >= 2);
check('floorById finds floor 2', floorById(2) && floorById(2).id === 2);
check('floorById returns null for a bad id', floorById(99) === null);

// --- turn mechanics -----------------------------------------------------------
{
  const run = startRun(1);
  check('startRun(1) creates a playing run at full HP', run && run.phase === 'playing' && run.turns === 0 && run.hp === 6);
  const out = stepPlayer(run, 'E');
  check('step E moves the delver and spends a turn', out === 'moved' && run.turns === 1 && run.x === FLOORS[0].start.x + 1);
  check('enemy responded to the turn (chaser moved or struck)',
    run.lastEnemyMoves.length === 1 && (run.lastEnemyMoves[0].toX !== run.lastEnemyMoves[0].fromX || run.lastEnemyMoves[0].toY !== run.lastEnemyMoves[0].fromY || run.lastEnemyMoves[0].struck));
}
{
  // WAIT spends a turn and enemies still act.
  const run = startRun(1);
  const out = stepPlayer(run, 'WAIT');
  check('WAIT spends a turn without moving', out === 'waited' && run.turns === 1 && run.x === FLOORS[0].start.x);
}
{
  // Shard pickup names the count.
  const run = startRun(1);
  stepPlayer(run, 'E'); stepPlayer(run, 'E'); stepPlayer(run, 'E');
  check('stepping on the shard collects it and names the count',
    shardsGot(run) === 1 && run.lastEvent.type === 'shard' && run.lastEvent.got === 1 && run.lastEvent.total === 1,
    JSON.stringify(run.lastEvent));
}
{
  // Key pickup + exit opens only with key AND all shards.
  const run = startRun(1);
  check('exit starts locked', !exitOpen(run));
  run.shards[0] = true;
  check('exit stays locked without the key', !exitOpen(run));
  run.hasKey = true;
  check('exit opens with key + all shards', exitOpen(run) && allShards(run));
}
{
  // Locked exit: denied by name, no turn spent, delver stays put.
  const run = startRun(1);
  const f = FLOORS[0];
  run.x = f.exit.x; run.y = f.exit.y + 1; // stand south of the exit
  const before = run.turns;
  const out = stepPlayer(run, 'N');
  check('stepping onto the locked exit is denied without spending a turn',
    out === 'exitlocked' && run.turns === before && run.y === f.exit.y + 1 &&
    run.lastEvent.type === 'exitlocked' && run.lastEvent.needsKey === true && run.lastEvent.shardsLeft === 1,
    `out=${out} event=${JSON.stringify(run.lastEvent)}`);
}
{
  // Wall blocks: no turn spent, named wall event.
  const run = startRun(1);
  const f = FLOORS[0];
  // Floor 1 has a wall at (5,2); stand west of it and step east.
  run.x = 4; run.y = 2;
  const before = run.turns;
  const out = stepPlayer(run, 'E');
  check('stepping into a wall is denied without spending a turn',
    out === 'wall' && run.turns === before && run.x === 4 && run.lastEvent.type === 'wall',
    `out=${out} x=${run.x}`);
}
{
  // Edge fall fails the floor.
  const run = startRun(1);
  run.x = 0; run.y = 1; // west edge of floor 1
  const out = stepPlayer(run, 'W');
  check('stepping off the edge fails the floor', out === 'fell' && run.phase === 'lost' && run.loseReason === 'fell');
  check('actions after the run ends are ignored', stepPlayer(run, 'E') === 'over');
}
{
  // Bump attack: strike the chaser, delver stays, turn spent; two
  // bumps kill a 2-HP chaser.
  const run = startRun(1);
  const chaser = run.enemies[0];
  run.x = chaser.x - 1; run.y = chaser.y;
  const out1 = stepPlayer(run, 'E');
  check('bump strikes the chaser (HP 2 -> 1), delver stays, turn spent',
    out1 === 'bumped' && chaser.hp === 1 && run.x === chaser.x - 1 && run.turns === 1 &&
    run.lastEvent.type === 'bump' && run.lastEvent.enemyType === 'chaser' && run.lastEvent.enemyHpLeft === 1,
    JSON.stringify(run.lastEvent));
  // The chaser strikes back while adjacent.
  check('adjacent chaser strikes back on its turn (delver HP 6 -> 5)', run.hp === 5, `hp=${run.hp}`);
  const out2 = stepPlayer(run, 'E');
  check('second bump kills the chaser', out2 === 'bumped' && !chaser.alive && run.lastEvent.type === 'kill');
  check('dead enemy no longer occupies its cell', enemyAt(run, chaser.x, chaser.y) === null);
}
{
  // Sentry fires down its lane when the player stands in it.
  const run = startRun(2);
  const sentry = run.enemies.find((e) => e.type === 'sentry');
  check('sentry faces south on floor 2', sentry.dir === 'S');
  run.x = sentry.x; run.y = sentry.y + 2; // two cells down the lane (open floor)
  check('sentry has the shot when the delver stands in the lane', sentryHasShot(run, sentry) === true);
  const hpBefore = run.hp;
  stepPlayer(run, 'WAIT');
  check('sentry shot costs 1 HP and names the source',
    run.hp === hpBefore - 1 && run.lastDamage && run.lastDamage.source === 'Sentry',
    `hp=${run.hp} dmg=${JSON.stringify(run.lastDamage)}`);
  // A wall between sentry and player blocks the shot: park the
  // sentry at (6,1) with the player at (6,3) — (6,2) is a wall.
  const run2 = startRun(2);
  const s2 = run2.enemies.find((e) => e.type === 'sentry');
  s2.x = 6; s2.y = 1;
  run2.x = 6; run2.y = 3;
  check('wall blocks the sentry lane', sentryHasShot(run2, s2) === false, `player=(${run2.x},${run2.y})`);
}
{
  // Spike rhythm: armed on the floor's phase; standing on an armed
  // spike at turn end costs HP and names the source.
  const f2 = FLOORS[1];
  check('trap rhythm: floor 2 arms on turns 1,4,7 (period 3, phase 1)',
    trapArmed(f2, 1) && !trapArmed(f2, 2) && !trapArmed(f2, 3) && trapArmed(f2, 4));
  const run = startRun(2);
  const trap = f2.traps[0];
  run.x = trap.x; run.y = trap.y;
  const hpBefore = run.hp;
  stepPlayer(run, 'WAIT'); // turn 1: armed
  check('standing on an armed spike costs 1 HP and names Spikes',
    run.hp === hpBefore - 1 && run.lastDamage && run.lastDamage.source === 'Spikes',
    `hp=${run.hp} dmg=${JSON.stringify(run.lastDamage)}`);
  const run2 = startRun(2);
  run2.x = trap.x; run2.y = trap.y;
  run2.turns = 1; // next WAIT resolves turn 2: safe beat
  const hp2 = run2.hp;
  stepPlayer(run2, 'WAIT');
  check('standing on a safe spike costs nothing', run2.hp === hp2, `hp=${run2.hp}`);
}
{
  // HP 0 loses the floor.
  const run = startRun(1);
  run.hp = 1;
  const chaser = run.enemies[0];
  run.x = chaser.x - 1; run.y = chaser.y;
  stepPlayer(run, 'WAIT'); // adjacent chaser strikes for the kill
  check('HP 0 loses the floor with reason hp', run.phase === 'lost' && run.loseReason === 'hp');
}
{
  // Full solution replay through the public hook (all 12 floors).
  for (const f of FLOORS) {
    const run = startRun(f.id);
    const sol = solve(f);
    for (const a of sol.path) stepPlayer(run, a);
    check(`replaying the solver path wins floor ${f.id}`, run.phase === 'won', `phase=${run.phase} hp=${run.hp}`);
    check(`floor ${f.id}: won run has a positive score`, run.score > 1000, `score=${run.score}`);
    check(`floor ${f.id}: score parts add up`,
      run.scoreParts && run.scoreParts.clear + run.scoreParts.shards + run.scoreParts.hp + run.scoreParts.efficiency === run.score);
    check(`floor ${f.id}: computeScore matches the banked score`, computeScore(run).total === run.score);
    check(`floor ${f.id}: optimal play ranks S`,
      rankFor({ won: true, turns: run.turns, parTurns: f.parTurns }) === 'S');
  }
}
{
  // Score parts: clear 1000 + shard 100 each + HP kept 150/HP.
  const run = startRun(1);
  const parts = computeScore(run);
  check('score parts: clear 1000, shards 0 at start, HP 6x150',
    parts.clear === 1000 && parts.shards === 0 && parts.hp === 900, JSON.stringify(parts));
}
{
  // Ranks.
  check('rank S at par', rankFor({ won: true, turns: 13, parTurns: 13 }) === 'S');
  check('rank A at par+4', rankFor({ won: true, turns: 17, parTurns: 13 }) === 'A');
  check('rank B beyond par+4', rankFor({ won: true, turns: 20, parTurns: 13 }) === 'B');
  check('no rank when not won', rankFor({ won: false, turns: 13, parTurns: 13 }) === null);
}
{
  // Lookup helpers.
  const f1 = FLOORS[0];
  check('shardAt finds the floor-1 shard', shardAt(f1, 4, 1) !== null);
  check('shardAt returns null on a plain cell', shardAt(f1, 0, 0) === null);
  check('trapAt finds a floor-2 spike', trapAt(FLOORS[1], FLOORS[1].traps[0].x, FLOORS[1].traps[0].y) !== null);
  check('void cell is not floor', !isFloor(f1, -1, 0) && !isFloor(f1, 99, 99));
}

// --- save ---------------------------------------------------------------------
{
  const save = defaultSave();
  check('default save unlocks floor 1 only', save.unlocked === 1 && isFloorUnlocked(save, 1) && !isFloorUnlocked(save, 2));
  recordBest(save, 1, { won: true, score: 3000, turns: 13, hp: 6, parTurns: 13 });
  check('recordBest banks the best score', save.best[1] && save.best[1].score === 3000);
  check('recordBest banks the S rank', save.best[1].rank === 'S');
  check('clearing floor 1 unlocks floor 2', save.unlocked === 2 && isFloorUnlocked(save, 2));
  recordBest(save, 1, { won: true, score: 2000, turns: 20, hp: 3, parTurns: 13 });
  check('a worse score does not overwrite the best', save.best[1].score === 3000);
  check('a worse rank does not overwrite the best rank', save.best[1].rank === 'S');
  const round = parseSave(serializeSave(save));
  check('save round-trips through JSON', round.best[1].score === 3000 && round.unlocked === 2);
  check('parseSave survives garbage', parseSave('not json').unlocked === 1);
  check('parseSave clamps unlocked to the floor count', parseSave(JSON.stringify({ unlocked: 99 })).unlocked === FLOORS.length);
}

// --- feedback table -------------------------------------------------------------
check('feedback table covers step/bump/kill/hit/shard/key/trap/wall/exitlocked/fell/hp/won',
  ['step', 'bump', 'kill', 'hit', 'shard', 'key', 'trap', 'wall', 'exitlocked', 'fell', 'hp', 'won'].every((k) => FEEDBACK[k]));
check('solve fires a large-tier bundle', FEEDBACK.won.trauma >= FEEDBACK_TIERS.large.trauma[0] && FEEDBACK.won.hitStop >= 0.1);
check('shard pickup fires a medium-tier bundle', FEEDBACK.shard.trauma >= FEEDBACK_TIERS.medium.trauma[0] && FEEDBACK.shard.hitStop >= 0.04);
check('feedback layers named', FEEDBACK_LAYERS.includes('sound') && FEEDBACK_LAYERS.includes('shake'));
check('denied events have distinct voices (wall/exitlocked)',
  FEEDBACK.wall.sfx !== FEEDBACK.exitlocked.sfx && FEEDBACK.wall.sfx !== 'denied' && FEEDBACK.exitlocked.sfx !== 'denied');
check('every feedback tier carries sound + trauma',
  Object.values(FEEDBACK).every((t) => t.sfx && t.trauma > 0));
check('queue-full has its own tier (never a silent drop)', !!FEEDBACK.queuefull && FEEDBACK.queuefull.sfx === 'denied');
check('step is a small-tier bundle (trauma in small band, no hit-stop)',
  FEEDBACK.step.trauma >= FEEDBACK_TIERS.small.trauma[0] && FEEDBACK.step.trauma <= FEEDBACK_TIERS.small.trauma[1] && FEEDBACK.step.hitStop === 0);
check('fell and hp-loss are large-tier bundles',
  FEEDBACK.fell.trauma >= FEEDBACK_TIERS.large.trauma[0] && FEEDBACK.hp.hitStop >= 0.1);

console.log(`smoke: ${passed} passed, ${failed} failed`);
if (failed > 0) process.exit(1);
console.log('smoke: PASS');
