# Equative

A Wordle-style equation game: a daily puzzle, a solo puzzle bank, head-to-head games, and puzzles set by players.

Every equation fills a row of boxes (5–12) with `0-9 + − × ÷ ^ =`, e.g. `90+9^0=91`. Each guess lights up per box:

- **Green**: right symbol, right box
- **Yellow**: the symbol is in the equation, but in another box
- **Red**: the symbol is not in the equation (or not that many times)

## Pages

- **Daily** (`/`, the homepage): one 9-box puzzle a day, the same for everyone, changing at midnight UTC. Players get a
  leaderboard for the day, a shareable result grid, and streak stats kept in their browser. The 1,000 daily puzzles are
  in `data/daily.json`; their order is shuffled using `DAILY_SECRET` (see below).
- **Solo puzzles** (`/solo`): 30 puzzles for every size except 9 boxes, which is kept for the daily. Each has a
  leaderboard ranked by fewest guesses, then fastest time.
- **Head to head** (`/head-to-head`): one player creates a room (choosing the number of boxes) and shares the code or
  link. Both lock in a secret equation, then each round both guess at the same time. Guesses are revealed together,
  and each player sees the other's guesses and colours. First to all-green wins; both in the same round is a draw.
- **Puzzle setting** (`/set`): anyone can publish a puzzle of any size and share its link (`/p/<code>`). Each puzzle
  has its own leaderboard. The page lists the newest puzzles and the hardest of each size, where difficulty is the
  average number of guesses players needed (giving up counts as 12, or the guesses made plus one if that's more).
  Only each player's first game counts, the setter's own games never do, and a puzzle needs 3 players to be ranked.

In every one-player game the server keeps the answer and counts the guesses. A refresh or a second tab resumes the
same game rather than starting a fresh one.

## Rules for a valid equation

- Exactly one `=`, and at least one of `+ − × ÷ ^`
- Both sides equal, using normal order of operations: `^` first (right to left), then `× ÷`, then `+ −`
- Exact arithmetic: `1/2*4=2` is fine; dividing by zero and `0^0` are not
- No leading zeros on multi-digit numbers (`07`), no unary minus (`-3+5=2`)

Guesses have to follow these rules too. An invalid guess is rejected with the reason and doesn't count as a turn.

## Running it

```powershell
npm install
npm start
```

Then open http://localhost:3000. Needs Node 24. Set `PORT` to change the port.

```powershell
npm test
```

```powershell
npm run generate-bank
```

`generate-bank` rebuilds `data/bank.json` and `data/daily.json` (seeded, so it is reproducible). Regenerating changes
the puzzles behind existing IDs, so clear saved leaderboards if you do.

## Settings

| Variable | What it does |
| --- | --- |
| `DAILY_SECRET` | Shuffles the order of the daily puzzles. **Set this in production** to any long random string, or anyone reading the repo can work out upcoming answers. Changing it changes every day's puzzle, including today's. |
| `DATA_DIR` | Where leaderboards and player-set puzzles are saved. Defaults to the Railway volume, or `data/` locally. |
| `PORT` | Port to listen on (Railway sets this). |

Daily #1 is 15 December 2026; change `FIRST_DAY` in `server/daily.js` to number from your launch date instead.

## Deploying to Railway

Railway detects the Node app and runs `npm start` on the `PORT` it provides. In the service settings:

1. **Add a volume** (any mount path, e.g. `/data`). Leaderboards and player-set puzzles are saved there automatically
   through `RAILWAY_VOLUME_MOUNT_PATH`; without a volume they are wiped on every deploy.
2. **Set `DAILY_SECRET`** as a service variable.
3. **Set the healthcheck path** to `/api/health`.
4. **Keep one replica.** Two-player rooms live in the server's memory, and Railway doesn't allow replicas with a volume anyway.

A redeploy ends any two-player games in progress; players see "The server is restarting" and return to the
Head to head page. One-player games in progress are also lost (players start that puzzle again). Leaderboard entries
and player-set puzzles are written to disk as they happen, so none are lost.

### Limits and fair play

- Per IP, per 10 minutes: 60 one-player games started, 20 rooms created and 10 puzzles published. Per connection:
  120 messages a minute. Server-wide caps of 20,000 one-player games, 2,000 rooms and 50,000 player-set puzzles.
  All in `server/limits.js`.
- Only the first game in which a browser sees a puzzle's answer (by solving it or giving up) can go on that puzzle's
  leaderboard; later games are marked "practice". This is tracked in memory by a random ID kept in the browser, so it
  resets when the server restarts and can be dodged by clearing browser data. Stopping that fully would need accounts.

## Layout

- `shared/engine.js`: equation validation, scoring, keypad colours (used by both server and browser)
- `shared/generator.js`: random equation generator for the puzzle lists and the "Random" buttons
- `server/`: HTTP + WebSocket server
  - `solo.js` one-player games (daily, solo bank, player-set), `daily.js` daily puzzle, `custom.js` player-set puzzles
  - `rooms.js` head-to-head, `store.js` puzzle bank and leaderboards, `limits.js` rate limits
- `public/`: the browser app (no build step)
