# Neon Abyss — devlog

## v0.1.0 — M1 core (2026-11-27, LOCAL TREE ONLY — M1 NOT done)

First build of Neon Abyss, game #16 (second 3D game of the loop). This
entry is honest about status: the M1 core exists as a **local tree
only** — no GitHub repo yet, nothing pushed, no live site, and **M1 is
not done**. M1 completes only when the 03:00 milestone run creates the
repo, uploads, verifies the live site, and a real-browser FUN playtest
says GO.

### What was built

- **Turn-based core** (`physics.js`, pure sim): step / wait / bump-
  attack, deterministic enemy turns (chasers BFS-step toward the
  delver, sentries fire down lanes with wall/enemy-blocked line of
  sight), spike traps on a fixed rhythm, shards + key + locked exit,
  HP budget, edge-fall, score (clear 1000 + shard 100 + HP kept
  150/HP + turn-efficiency vs par), S/A/B ranks, garbage-safe
  localStorage save, and an A* solver (position + HP + shards/key +
  enemy state + turn phase) that finds minimum-turn clearing lines.
- **3 hand-crafted floors** with distinct identities and strictly
  increasing solver pars: First Descent (1 shard, 1 chaser, HP 6,
  par 13), Crossfire (2 shards, chaser + sentry + spikes, HP 5,
  par 18), The Deep (3 shards, 2 chasers + sentry + spikes, HP 5,
  par 28). Manoeuvre areas stay ≥2 cells wide.
- **Three.js shell** (`game.js`): live solver demo behind the menu,
  screen-stack UI (menu / floors / how-to / settings / pause /
  complete / game-over), HUD (HP bar, shards, key, turns), D-pad +
  swipe + keyboard, input queue (cap 6, named drop cue), trauma
  shake tiers, hit-stop, pooled particles, Web Audio synth SFX +
  generative music that lifts with shards, settings (volume, shake,
  music, SFX, reduce flashing, text size, high contrast, perf
  readout), FPS guard (DPR 2→1.5→1). Public playtest path:
  `?floor=N` / `?unlock=1` (not in player UI).
- **No assist**: no auto-move, no next-step hint, no safe-tile
  oracle. Denied inputs name the reason (wall / locked exit needs
  key+shards / queue full) — never silence.

### Test results (local)

- `tests/smoke.js`: 94 passed, 0 failed.
- `tests/bot.js`: all gates pass — solver clears all 3 floors in
  exactly par; no-input / spam / random-step bots (50 seeds/floor)
  win 0/50 on every floor.
- `tests/render-check.js`: PASS — menu over live demo, screen-space
  step + turn + enemy-response assertions, named denied cues,
  autopilot clears floors 1 and 3 in the browser, toggles + FPS
  guard, portrait HUD, zero console/page errors.
- `tests/screenshots.js`: 7 shots at 1280x720 / 2560x1080 /
  1080x2340 + floor-3 framing, inspected by eye. Menu, gameplay and
  floor-3 read cleanly; portrait has large empty bands (M5 polish).

### Known issues / caveats

- Nothing is pushed or live yet; M1 is NOT done.
- Floor-3 solve takes ~16s in Node (A* over 2 chasers) — the
  autopilot pays it once per plan; fine for tests, watch it in M2
  floor craft.
- Portrait framing leaves large vertical empty bands (same class
  of issue as earlier games; M5 item).
- No human has played it yet — the FUN gate is still ahead.
