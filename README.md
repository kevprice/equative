# Equative

A Wordle-style equation game for one or two players.

Every equation fills a row of boxes (9 by default, 5–12 allowed) with `0-9 + − × ÷ ^ =`, e.g. `90+9^0=91`.
Each guess lights up per box:

- **Green**: right symbol, right box
- **Yellow**: the symbol is in the equation, but in another box
- **Red**: the symbol is not in the equation (or not that many times)

## Modes

- **Two players**: one player creates a room (choosing the number of boxes) and shares the 4-letter code or link.
  Both lock in a secret equation, then each round both guess at the same time. Guesses are revealed together, and
  each player sees the other's guesses and colours. First to all-green wins; both in the same round is a draw.
- **Solo**: puzzles from the bank in `data/bank.json` (30 per box count). The server keeps the answer and counts
  guesses, and each puzzle has a leaderboard ranked by fewest guesses, then fastest time.

## Rules for a valid equation

- Exactly one `=`, and at least one of `+ − × ÷ ^`
- Both sides equal, using normal order of operations: `^` first (right to left), then `× ÷`, then `+ −`
- Exact arithmetic: `1/2*4=2` is fine; dividing by zero and `0^0` are not
- No leading zeros on multi-digit numbers (`07`), no unary minus (`-3+5=2`)

Guesses only need to fill every box; they don't have to be valid equations.

## Running it

```powershell
npm install
npm start
```

Then open http://localhost:3000. Set `PORT` to change the port. Leaderboards are saved to `data/leaderboard.json`
(or `LEADERBOARD_FILE` if set). Needs Node 24.

```powershell
npm test
```

```powershell
npm run generate-bank
```

`generate-bank` rebuilds the puzzle bank (seeded, so it is reproducible). Regenerating changes the puzzles behind
existing leaderboard IDs, so clear `data/leaderboard.json` if you do.

## Deploying to Railway

Railway detects the Node app and runs `npm start` on the `PORT` it provides. In the service settings:

1. **Add a volume** (any mount path, e.g. `/data`). Leaderboards are saved there automatically through
   `RAILWAY_VOLUME_MOUNT_PATH`; without a volume they are wiped on every deploy.
2. **Set the healthcheck path** to `/api/health`.
3. **Keep one replica.** Two-player rooms live in the server's memory, and Railway doesn't allow replicas with a volume anyway.

A redeploy ends any two-player games in progress; players see "The server is restarting" and return to the home screen.
Leaderboard entries are written to disk as they're submitted, so none are lost.

### Limits and fair play

- Per IP: 60 solo games started and 20 rooms created per 10 minutes. Per connection: 120 messages a minute.
  Server-wide caps of 20,000 solo games and 2,000 rooms. All in `server/limits.js`.
- Only the first game in which a browser sees a puzzle's answer (by solving it or giving up) can go on that puzzle's
  leaderboard; later games are marked "practice". This is tracked in memory by a random ID kept in the browser, so it
  resets when the server restarts and can be dodged by clearing browser data. Stopping that fully would need accounts.

## Layout

- `shared/engine.js`: equation validation, scoring, keypad colours (used by both server and browser)
- `shared/generator.js`: random equation generator for the bank and the "Random" button
- `server/`: HTTP + WebSocket server (`rooms.js` two-player, `solo.js` solo games, `store.js` bank and leaderboards, `limits.js` rate limits)
- `public/`: the browser app (no build step)
