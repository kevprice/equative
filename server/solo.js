// Solo games. The answer stays on the server until the puzzle is solved or abandoned,
// and the server counts the guesses, so leaderboard scores can be trusted.
import { randomUUID } from 'node:crypto';
import { scoreGuess, validateGuess, isSolved } from '../shared/engine.js';
import { getPuzzle, puzzlesForSlots, addEntry, getLeaderboard, cleanName } from './store.js';

const sessions = new Map();
const TTL = 24 * 60 * 60 * 1000;

setInterval(() => {
  const cutoff = Date.now() - TTL;
  for (const [id, s] of sessions) if (s.lastSeen < cutoff) sessions.delete(id);
}, 60 * 60 * 1000).unref();

class HttpError extends Error {
  constructor(status, message) { super(message); this.status = status; }
}
export { HttpError };

function session(id) {
  const s = sessions.get(id);
  if (!s) throw new HttpError(404, 'That game has expired. Start the puzzle again.');
  s.lastSeen = Date.now();
  return s;
}

export function start({ puzzleId, slots }) {
  let puzzle = puzzleId ? getPuzzle(puzzleId) : null;
  if (!puzzle && slots) {
    const list = puzzlesForSlots(Number(slots));
    puzzle = list[Math.floor(Math.random() * list.length)];
  }
  if (!puzzle) throw new HttpError(404, 'Unknown puzzle');
  const id = randomUUID();
  sessions.set(id, {
    id, puzzle, history: [], startedAt: Date.now(), lastSeen: Date.now(),
    solved: false, finished: false, submitted: false,
  });
  return { sessionId: id, puzzleId: puzzle.id, number: puzzle.number, slots: puzzle.slots };
}

export function guess({ sessionId, guess }) {
  const s = session(sessionId);
  if (s.finished) throw new HttpError(409, 'This game is over');
  const check = validateGuess(guess, s.puzzle.slots);
  if (!check.ok) throw new HttpError(400, check.error);
  const feedback = scoreGuess(s.puzzle.equation, guess);
  s.history.push({ guess, feedback });
  const solved = isSolved(feedback);
  if (solved) { s.solved = true; s.finished = true; s.ms = Date.now() - s.startedAt; }
  return {
    feedback, solved, guesses: s.history.length,
    ...(solved ? { answer: s.puzzle.equation, ms: s.ms, leaderboard: getLeaderboard(s.puzzle.id) } : {}),
  };
}

export function giveUp({ sessionId }) {
  const s = session(sessionId);
  s.finished = true;
  return { answer: s.puzzle.equation, leaderboard: getLeaderboard(s.puzzle.id) };
}

export function submit({ sessionId, name }) {
  const s = session(sessionId);
  if (!s.solved) throw new HttpError(409, 'Solve the puzzle first');
  if (s.submitted) throw new HttpError(409, 'Score already submitted');
  s.submitted = true;
  const rank = addEntry(s.puzzle.id, {
    name: cleanName(name), guesses: s.history.length, ms: s.ms, at: new Date().toISOString(),
  });
  return { rank, leaderboard: getLeaderboard(s.puzzle.id) };
}
