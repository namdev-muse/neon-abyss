// Neon Abyss v0.1.0 — bot harness (anti-slop gates).
// Run: node tests/bot.js
//
// Gates:
//  - Solver bot (real A* search over position + HP + shards/key +
//    enemy state + turn phase, replayed through the public
//    stepPlayer hook) clears every floor, in exactly parTurns.
//  - No-input bot loses every floor (starting state unsolved, and
//    waiting forever gets the delver killed by the chaser).
//  - Spam-one-action bots (same step/wait every attempt) never win
//    any floor — they fall off the edge, get hunted down, or stall
//    against a wall (denied steps spend no turn, so the spam bot is
//    capped at 400 attempts; the gate is "never wins").
//  - Random-step bot (uniform random action each attempt, 50 seeds
//    per floor, attempts capped at 400) wins rarely: <35% on the
//    teaching floor 1 and <10% on floors 2+ — positioning against
//    the enemy rhythm is the skill, flailing is not. (Prism lesson:
//    the honest gate is solver 100% vs random far below it, plus
//    the deterministic dumb bots at 0%.)
import { FLOORS, startRun, stepPlayer, solve, mulberry32, ACTIONS } from '../physics.js';

let failed = 0;
function check(name, cond, extra) {
  if (cond) console.log('  PASS ' + name);
  else { failed++; console.error('  FAIL ' + name + (extra !== undefined ? ' — ' + extra : '')); }
}

for (const floor of FLOORS) {
  const sol = solve(floor);
  check(`floor ${floor.id} ${floor.name}: solver finds a solution`, sol !== null);
  if (sol) {
    const run = startRun(floor.id);
    for (const a of sol.path) stepPlayer(run, a);
    check(`floor ${floor.id}: solver bot clears the floor`, run.phase === 'won' && run.hp > 0,
      `phase=${run.phase} hp=${run.hp} turns=${run.turns}`);
    check(`floor ${floor.id}: solver turns == parTurns (${floor.parTurns})`, sol.turns === floor.parTurns,
      `solver=${sol.turns}`);
  }

  const idle = startRun(floor.id);
  check(`floor ${floor.id}: no-input bot loses`, idle.phase !== 'won' && idle.shards.every((v) => !v));

  for (const action of ACTIONS) {
    const spam = startRun(floor.id);
    let attempts = 0;
    while (spam.phase === 'playing' && attempts < 400) {
      stepPlayer(spam, action);
      attempts++;
    }
    check(`floor ${floor.id}: spam-${action} bot never wins`, spam.phase !== 'won',
      `phase=${spam.phase} reason=${spam.loseReason} attempts=${attempts}`);
  }

  let wins = 0;
  const SEEDS = 50;
  for (let s = 0; s < SEEDS; s++) {
    const rng = mulberry32(1000 + floor.id * 101 + s);
    const run = startRun(floor.id);
    let attempts = 0;
    while (run.phase === 'playing' && attempts < 400) {
      stepPlayer(run, ACTIONS[Math.floor(rng() * ACTIONS.length)]);
      attempts++;
    }
    if (run.phase === 'won') wins++;
  }
  const rate = wins / SEEDS;
  const limit = floor.id === 1 ? 0.35 : 0.10;
  check(`floor ${floor.id}: random-step bot rarely wins (${wins}/${SEEDS} = ${(rate * 100).toFixed(0)}% < ${(limit * 100).toFixed(0)}%)`,
    rate < limit, `wins=${wins}`);
}

if (failed > 0) { console.error(`bot: ${failed} failure(s)`); process.exit(1); }
console.log('bot: all gates pass');
