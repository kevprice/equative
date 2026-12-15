// Player-set puzzles. Anyone can set one, share its link, and see how hard others find it.
//
// Difficulty: the average number of guesses players needed. Giving up counts as
// GIVE_UP_SCORE guesses (or the guesses already made plus one, if that's more).
// Only each player's first game on a puzzle counts, and the setter's own games never do.
import { randomInt } from 'node:crypto';
import { validateEquation, MIN_SLOTS, MAX_SLOTS } from '../shared/engine.js';
import { customPath, loadJson, saveJson, cleanName } from './store.js';
import { allow, LIMITS } from './limits.js';
import { HttpError } from './errors.js';

export const GIVE_UP_SCORE = 12;
export const MIN_PLAYS_TO_RANK = 3;
const ID_CHARS = 'abcdefghjkmnpqrstuvwxyz23456789';

/** @type {Record<string, {id, slots, equation, setter, setterPlayer, createdAt, plays, solves, score}>} */
const puzzles = loadJson(customPath, {});
const save = () => saveJson(customPath, puzzles);

export const isCustomId = (id) => /^c-[a-z0-9]{6}$/.test(id);

function newId() {
  let id;
  do id = 'c-' + Array.from({ length: 6 }, () => ID_CHARS[randomInt(ID_CHARS.length)]).join('');
  while (puzzles[id]);
  return id;
}

/** Puzzle with its answer, for the server only. */
export function getCustomPuzzle(id) {
  const p = puzzles[id];
  return p ? { ...p, kind: 'custom' } : null;
}

/** What anyone may see about a puzzle (never the answer). */
export function publicInfo(p) {
  const difficulty = p.plays ? Math.round((p.score / p.plays) * 10) / 10 : null;
  return {
    id: p.id, slots: p.slots, setter: p.setter, createdAt: p.createdAt,
    plays: p.plays, solves: p.solves, difficulty, ranked: p.plays >= MIN_PLAYS_TO_RANK,
  };
}

export function create({ equation, setter, playerId }, { ip = 'unknown' } = {}) {
  if (!allow('set:' + ip, LIMITS.puzzleCreates.limit, LIMITS.puzzleCreates.windowMs)) {
    throw new HttpError(429, 'Too many puzzles set. Try again in a few minutes.');
  }
  if (Object.keys(puzzles).length >= LIMITS.maxCustomPuzzles) throw new HttpError(503, 'No room for new puzzles right now.');
  const eq = String(equation ?? '');
  const slots = eq.length;
  if (slots < MIN_SLOTS || slots > MAX_SLOTS) throw new HttpError(400, `Use between ${MIN_SLOTS} and ${MAX_SLOTS} boxes`);
  const check = validateEquation(eq, slots);
  if (!check.ok) throw new HttpError(400, check.error);
  const p = {
    id: newId(), slots, equation: eq, setter: cleanName(setter), setterPlayer: playerId ?? null,
    createdAt: new Date().toISOString(), plays: 0, solves: 0, score: 0,
  };
  puzzles[p.id] = p;
  save();
  return publicInfo(p);
}

export const isSetter = (id, player) => !!player && puzzles[id]?.setterPlayer === player;

/** Count one finished game towards the puzzle's difficulty. */
export function recordPlay(id, { solved, guesses }) {
  const p = puzzles[id];
  if (!p) return;
  p.plays++;
  if (solved) { p.solves++; p.score += guesses; } else p.score += Math.max(GIVE_UP_SCORE, guesses + 1);
  save();
}

export function info(id) {
  const p = puzzles[id];
  if (!p) throw new HttpError(404, 'No puzzle with that link');
  return publicInfo(p);
}

const bySlots = (slots) => Object.values(puzzles).filter((p) => !slots || p.slots === slots);

export function hardest(slots, limit = 10) {
  return bySlots(slots)
    .filter((p) => p.plays >= MIN_PLAYS_TO_RANK)
    .map(publicInfo)
    .sort((a, b) => b.difficulty - a.difficulty || b.plays - a.plays)
    .slice(0, limit);
}

export function newest(slots, limit = 20) {
  return bySlots(slots).sort((a, b) => b.createdAt.localeCompare(a.createdAt)).slice(0, limit).map(publicInfo);
}

export function many(ids) {
  return (Array.isArray(ids) ? ids.slice(0, 200) : []).filter((id) => puzzles[id]).map((id) => publicInfo(puzzles[id]));
}
