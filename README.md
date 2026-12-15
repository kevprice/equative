# Equation Traffic Lights

A Wordle-style equation game (inspired by the "equation traffic lights" game from *The Devil's Plan* season 3).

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

Then open http://localhost:3000. Set `PORT` to change the port. Leaderboards are saved to `data/leaderboard.json`.

```powershell
npm test
```

```powershell
npm run generate-bank
```

`generate-bank` rebuilds the puzzle bank (seeded, so it is reproducible). Regenerating changes the puzzles behind
existing leaderboard IDs, so clear `data/leaderboard.json` if you do.

## Layout

- `shared/engine.js`: equation validation, scoring, keypad colours (used by both server and browser)
- `shared/generator.js`: random equation generator for the bank and the "Random" button
- `server/`: HTTP + WebSocket server (`rooms.js` two-player, `solo.js` solo games, `store.js` bank and leaderboards)
- `public/`: the browser app (no build step)
