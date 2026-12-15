// Solo games. The answer stays on the server until the puzzle is solved or abandoned,
// and the server counts the guesses, so leaderboard scores can be trusted.
import { randomUUID } from 'node:crypto';
import { scoreGuess, validateGuess, isSolved } from '../shared/engine.js';
import { getPuzzle, puzzlesForSlots, addEntry, getLeaderboard, cleanName } from './store.js';
import { allow, LIMITS } from './limits.js';

const sessions = new Map();
const TTL = 24 * 60 * 60 * 1000;

// Who has already seen which answer: "player|puzzle" -> { sessionId, at }.
// Only the first game in which a player sees a puzzle's answer (by solving it or
// giving up) can go on the leaderboard. Otherwise you could give up in one tab to
// learn the answer and then enter it as your first guess in another.
const revealed = new Map();
const REVEAL_TTL = 30 * 24 * 60 * 60 * 1000;

setInterval(() => {
  const cutoff = Date.now() - TTL;
  for (const [id, s] of sessions) if (s.lastSeen < cutoff) sessions.delete(id);
  const revealCutoff = Date.now() - REVEAL_TTL;
  for (const [k, r] of revealed) if (r.at < revealCutoff) revealed.delete(k);
}, 60 * 60 * 1000).unref();

const revealKey = (s) => `${s.player}|${s.puzzle.id}`;
function markRevealed(s) {
  if (!revealed.has(revealKey(s))) revealed.set(revealKey(s), { sessionId: s.id, at: Date.now() });
}
const canRank = (s) => {
  const r = revealed.get(revealKey(s));
  return !r || r.sessionId === s.id;
};
const cleanPlayerId = (id) => (typeof id === 'string' && /^[\w-]{8,64}$/.test(id) ? id : null);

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

export function start({ puzzleId, slots, playerId }, { ip = 'unknown' } = {}) {
  if (!allow('solo:' + ip, LIMITS.soloStarts.limit, LIMITS.soloStarts.windowMs)) {
    throw new HttpError(429, 'Too many games started. Try again in a few minutes.');
  }
  if (sessions.size >= LIMITS.maxSoloSessions) throw new HttpError(503, 'The server is busy. Try again soon.');
  let puzzle = puzzleId ? getPuzzle(puzzleId) : null;
  if (!puzzle && slots) {
    const list = puzzlesForSlots(Number(slots));
    puzzle = list[Math.floor(Math.random() * list.length)];
  }
  if (!puzzle) throw new HttpError(404, 'Unknown puzzle');
  const id = randomUUID();
  // The browser sends a random ID it keeps in local storage; fall back to the IP.
  const player = cleanPlayerId(playerId) ?? 'ip:' + ip;
  const s = {
    id, puzzle, player, history: [], startedAt: Date.now(), lastSeen: Date.now(),
    solved: false, finished: false, submitted: false,
  };
  sessions.set(id, s);
  return { sessionId: id, puzzleId: puzzle.id, number: puzzle.number, slots: puzzle.slots, ranked: canRank(s) };
}

export function guess({ sessionId, guess }) {
  const s = session(sessionId);
  if (s.finished) throw new HttpError(409, 'This game is over');
  const check = validateGuess(guess, s.puzzle.slots);
  if (!check.ok) throw new HttpError(400, check.error);
  const feedback = scoreGuess(s.puzzle.equation, guess);
  s.history.push({ guess, feedback });
  const solved = isSolved(feedback);
  if (solved) { s.solved = true; s.finished = true; s.ms = Date.now() - s.startedAt; markRevealed(s); }
  return {
    feedback, solved, guesses: s.history.length,
    ...(solved ? { answer: s.puzzle.equation, ms: s.ms, ranked: canRank(s), leaderboard: getLeaderboard(s.puzzle.id) } : {}),
  };
}

export function giveUp({ sessionId }) {
  const s = session(sessionId);
  s.finished = true;
  markRevealed(s);
  return { answer: s.puzzle.equation, leaderboard: getLeaderboard(s.puzzle.id) };
}

export function submit({ sessionId, name }) {
  const s = session(sessionId);
  if (!s.solved) throw new HttpError(409, 'Solve the puzzle first');
  if (s.submitted) throw new HttpError(409, 'Score already submitted');
  if (!canRank(s)) throw new HttpError(409, "You'd already seen this answer, so this game can't go on the leaderboard");
  s.submitted = true;
  const rank = addEntry(s.puzzle.id, {
    name: cleanName(name), guesses: s.history.length, ms: s.ms, at: new Date().toISOString(),
  });
  return { rank, leaderboard: getLeaderboard(s.puzzle.id) };
}
