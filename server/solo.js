// One-player games: the daily puzzle, the solo bank, and player-set puzzles.
//
// The answer stays on the server until the game is solved or abandoned, and the server
// counts the guesses, so leaderboard scores can be trusted. Each player has one game in
// progress per puzzle: starting the same puzzle again (another tab, a refresh) resumes it.
import { randomUUID } from 'node:crypto';
import { scoreGuess, validateEquation, isSolved } from '../shared/engine.js';
import { getBankPuzzle, puzzlesForSlots, addEntry, getLeaderboard, cleanName } from './store.js';
import { dailyPuzzle, isDailyId, dateKey } from './daily.js';
import * as custom from './custom.js';
import { allow, LIMITS } from './limits.js';
import { HttpError } from './errors.js';

export { HttpError };

const sessions = new Map();
const active = new Map(); // "player|puzzle" -> sessionId of the game in progress
const TTL = 24 * 60 * 60 * 1000;

// Who has already seen which answer: "player|puzzle" -> { sessionId, at }.
// Only the first game in which a player sees a puzzle's answer (by solving it or
// giving up) can go on the leaderboard. Otherwise you could give up in one tab to
// learn the answer and then enter it as your first guess in another.
const revealed = new Map();
const REVEAL_TTL = 30 * 24 * 60 * 60 * 1000;

setInterval(() => {
  const cutoff = Date.now() - TTL;
  for (const [id, s] of sessions) {
    if (s.lastSeen < cutoff) {
      sessions.delete(id);
      if (active.get(key(s)) === id) active.delete(key(s));
    }
  }
  const revealCutoff = Date.now() - REVEAL_TTL;
  for (const [k, r] of revealed) if (r.at < revealCutoff) revealed.delete(k);
}, 60 * 60 * 1000).unref();

const key = (s) => `${s.player}|${s.puzzle.id}`;
function markRevealed(s) {
  if (!revealed.has(key(s))) revealed.set(key(s), { sessionId: s.id, at: Date.now() });
}
// Can this game go on the leaderboard (and, for player-set puzzles, count towards difficulty)?
function canRank(s) {
  if (s.puzzle.kind === 'custom' && custom.isSetter(s.puzzle.id, s.player)) return false;
  const r = revealed.get(key(s));
  return !r || r.sessionId === s.id;
}
const cleanPlayerId = (id) => (typeof id === 'string' && /^[\w-]{8,64}$/.test(id) ? id : null);

function session(id) {
  const s = sessions.get(id);
  if (!s) throw new HttpError(404, 'That game has expired. Start the puzzle again.');
  s.lastSeen = Date.now();
  return s;
}

function findPuzzle({ puzzleId, daily, slots }) {
  if (daily) return dailyPuzzle();
  if (puzzleId && isDailyId(puzzleId)) {
    if (puzzleId !== `daily-${dateKey()}`) throw new HttpError(410, "That daily puzzle has finished. Try today's!");
    return dailyPuzzle();
  }
  if (puzzleId && custom.isCustomId(puzzleId)) return custom.getCustomPuzzle(puzzleId);
  if (puzzleId) return getBankPuzzle(puzzleId);
  if (slots) {
    const list = puzzlesForSlots(Number(slots));
    return list[Math.floor(Math.random() * list.length)] ?? null;
  }
  return null;
}

// What the browser needs to show a game (never the answer while it's in progress).
function describe(s) {
  const p = s.puzzle;
  return {
    sessionId: s.id, puzzleId: p.id, kind: p.kind, slots: p.slots,
    number: p.number ?? null, date: p.date ?? null, setter: p.setter ?? null,
    ranked: canRank(s), history: s.history,
  };
}

export function start({ puzzleId, daily, slots, playerId }, { ip = 'unknown' } = {}) {
  const puzzle = findPuzzle({ puzzleId, daily, slots });
  if (!puzzle) throw new HttpError(404, 'Unknown puzzle');
  // The browser sends a random ID it keeps in local storage; fall back to the IP.
  const player = cleanPlayerId(playerId) ?? 'ip:' + ip;

  const resumeId = active.get(`${player}|${puzzle.id}`);
  const existing = resumeId && sessions.get(resumeId);
  if (existing && !existing.finished) {
    existing.lastSeen = Date.now();
    return describe(existing);
  }

  if (!allow('solo:' + ip, LIMITS.soloStarts.limit, LIMITS.soloStarts.windowMs)) {
    throw new HttpError(429, 'Too many games started. Try again in a few minutes.');
  }
  if (sessions.size >= LIMITS.maxSoloSessions) throw new HttpError(503, 'The server is busy. Try again soon.');
  const s = {
    id: randomUUID(), puzzle, player, history: [], startedAt: Date.now(), lastSeen: Date.now(),
    solved: false, finished: false, submitted: false,
  };
  sessions.set(s.id, s);
  active.set(key(s), s.id);
  return describe(s);
}

function finish(s, solved) {
  s.finished = true;
  s.solved = solved;
  s.ms = Date.now() - s.startedAt;
  s.ranked = canRank(s);
  markRevealed(s);
  if (active.get(key(s)) === s.id) active.delete(key(s));
  if (s.ranked && s.puzzle.kind === 'custom') custom.recordPlay(s.puzzle.id, { solved, guesses: s.history.length });
}

function results(s) {
  const extra = s.puzzle.kind === 'custom' ? { puzzle: custom.info(s.puzzle.id) } : {};
  return { answer: s.puzzle.equation, ms: s.ms, ranked: s.ranked, leaderboard: getLeaderboard(s.puzzle.id), ...extra };
}

export function guess({ sessionId, guess }) {
  const s = session(sessionId);
  if (s.finished) throw new HttpError(409, 'This game is over');
  const check = validateEquation(guess, s.puzzle.slots);
  if (!check.ok) throw new HttpError(400, check.error);
  const feedback = scoreGuess(s.puzzle.equation, guess);
  s.history.push({ guess, feedback });
  const solved = isSolved(feedback);
  if (solved) finish(s, true);
  return { feedback, solved, guesses: s.history.length, ...(solved ? results(s) : {}) };
}

export function giveUp({ sessionId }) {
  const s = session(sessionId);
  if (!s.finished) finish(s, false);
  return results(s);
}

export function submit({ sessionId, name }) {
  const s = session(sessionId);
  if (!s.solved) throw new HttpError(409, 'Solve the puzzle first');
  if (s.submitted) throw new HttpError(409, 'Score already submitted');
  if (!s.ranked) throw new HttpError(409, "This was a practice game, so it can't go on the leaderboard");
  s.submitted = true;
  const rank = addEntry(s.puzzle.id, {
    name: cleanName(name), guesses: s.history.length, ms: s.ms, at: new Date().toISOString(),
  });
  return { rank, leaderboard: getLeaderboard(s.puzzle.id) };
}
