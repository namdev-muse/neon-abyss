# Neon Abyss

A 3D neon **turn-based dungeon crawler** built with Three.js. Step one cell at a time across floating voxel floors where **every step is a turn** — chasers advance, sentries fire down their lanes, and spike traps pulse on a fixed rhythm. Collect every shard, take the key, and reach the exit portal alive. HP is the budget: waste turns in the open and the floor kills you.

**Play it live:** https://namdev-muse.github.io/neon-abyss/

![Menu](docs/screenshots/menu-1280x720.png)
![Gameplay](docs/screenshots/gameplay-1280x720.png)

## How to play

- **Step** one cell at a time. Every step (or wait) is a turn: after you act, every enemy acts too.
- **Chasers** (magenta) step toward you each turn and strike when adjacent. **Sentries** (violet) fire down their lane if you stand in it. **Spikes** arm on a fixed rhythm — standing on an armed spike at turn end costs HP.
- **Bump an enemy** (step into its cell) to strike it. Chasers take two hits, sentries one. Waiting a turn is a real move — sometimes the safest one.
- Collect **every shard** and take the **key**, then step onto the **lime exit portal**. The exit stays locked until you hold the key and every shard. Walls block steps (no turn spent); stepping off the edge drops you.
- **HP is the budget.** Score = clear 1000 + shards 100 each + HP kept 150/HP + turn-efficiency bonus vs par. Each clear earns a rank: **S** (in par turns), **A** (within par + 4), **B** (cleared). Best score + rank are saved per floor; clearing a floor unlocks the next.
- There is no auto-move, no next-step hint, and no safe-tile oracle. Enemy lanes and trap states show the floor as it IS — positioning against their rhythm is the skill.

## Controls

| Input | Action |
|---|---|
| Arrow keys / WASD | Step |
| Space / `.` | Wait a turn |
| On-screen D-pad / swipe | Step (centre button waits) |
| `R` | Restart floor |
| `P` | Pause |
| `M` | Mute |
| `Esc` | Close panel / pause |
| `Enter` | Confirm on menus |

## Floors

| # | Floor | Shards | Enemies | HP | Par (turns) |
|---|---|---|---|---|---|
| 1 | First Descent | 1 | 1 chaser | 6 | 13 |
| 2 | Crossfire | 2 | 1 chaser, 1 sentry, spikes | 5 | 18 |
| 3 | The Deep | 3 | 2 chasers, 1 sentry, spikes | 5 | 28 |
| 4 | Switchbacks | 2 | 2 chasers | 5 | 33 |
| 5 | Twin Lanes | 3 | 1 chaser, 2 sentries | 5 | 37 |
| 6 | The Pack | 4 | 2 chasers, 1 sentry, spikes | 5 | 41 |
| 7 | Spike Garden | 4 | 2 chasers, 1 sentry, spikes | 5 | 45 |
| 8 | The Crossing | 3 | 1 chaser, 3 sentries | 5 | 49 |
| 9 | The Vault | 4 | 1 chaser, 3 sentries | 5 | 51 |
| 10 | Four Corners | 4 | 1 chaser, 2 sentries | 5 | 54 |
| 11 | Glass Jaw | 4 | 1 chaser, 2 sentries | 4 | 60 |
| 12 | Abyssal Crown | 5 | 1 chaser, 2 sentries | 6 | 63 |

Pars are the solver's minimum-turn lines (A* over position + HP + shards/key + enemy state + turn phase), verified by `tests/bot.js`. Solver difficulty strictly increases across the twelve floors.

## Tech

- **Three.js 0.160.0** via import map (pinned CDN module), no build step — static files on GitHub Pages.
- `physics.js` — pure simulation core (no DOM, no Three.js): grid, turn engine, deterministic enemy turns, trap rhythm, score/ranks, save, A* solver.
- `game.js` — Three.js shell: live solver demo behind the menu, screen-stack UI, trauma screen shake, hit-stop, pooled particles, Web Audio synth SFX + generative music, FPS guard (DPR 2→1.5→1).
- Saves to `localStorage` with garbage-safe parsing.

## Tests

```sh
npm test            # smoke + bot (pure sim gates)
npm run render-check  # headless browser: menu/demo/HUD/denied cues/autopilot clears/toggles/FPS guard
npm run screenshots   # size sweep at 1280x720 / 2560x1080 / 1080x2340 — inspect by eye
npm run serve         # local dev server on port 8943
```

Anti-slop gates (`tests/bot.js`): the solver bot clears all 12 floors through the public `stepPlayer` hook in exactly par turns; no-input, spam-one-action and random-step bots (50 seeds/floor) never win.

## Version

v0.2.0 — M2 floor craft: 12 hand-crafted floors (local tree; see `docs/DEVLOG.md`).

## License

MIT — see `LICENSE`.
