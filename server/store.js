// Saved data: the solo puzzle bank (read-only, in the repo) plus leaderboards and
// player-set puzzles (written at runtime).
import { readFileSync, writeFileSync, renameSync, existsSync, mkdirSync } from 'node:fs';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';

const repoData = fileURLToPath(new URL('../data/', import.meta.url));

// Runtime data goes to the Railway volume when one is attached, so it survives redeploys.
// DATA_DIR overrides that; LEADERBOARD_FILE overrides just the leaderboard (kept for compatibility).
const runtimeDir = process.env.DATA_DIR || process.env.RAILWAY_VOLUME_MOUNT_PATH || repoData;
export const leaderboardPath = process.env.LEADERBOARD_FILE || join(runtimeDir, 'leaderboard.json');
export const customPath = join(dirname(leaderboardPath), 'custom-puzzles.json');
mkdirSync(dirname(leaderboardPath), { recursive: true });

export function loadJson(file, fallback) {
  if (!existsSync(file)) return fallback;
  try { return JSON.parse(readFileSync(file, 'utf8')); } catch { return fallback; }
}

// Written straight away (not batched): Railway stops old deployments almost
// immediately on redeploy, so a delayed write could lose data.
export function saveJson(file, data) {
  const tmp = file + '.tmp';
  writeFileSync(tmp, JSON.stringify(data));
  renameSync(tmp, file);
}

export const readRepoJson = (name) => JSON.parse(readFileSync(join(repoData, name), 'utf8'));

// ---------- solo bank ----------
const bank = readRepoJson('bank.json').puzzles.map((p) => ({ ...p, kind: 'bank' }));
const byId = new Map(bank.map((p) => [p.id, p]));
export const getBankPuzzle = (id) => byId.get(id) ?? null;
export const puzzlesForSlots = (slots) => bank.filter((p) => p.slots === slots);
export const bankSlots = [...new Set(bank.map((p) => p.slots))].sort((a, b) => a - b);

// ---------- leaderboards (keyed by puzzle id) ----------
const KEEP = 100; // entries kept per puzzle
export const SHOW = 10; // entries shown per puzzle

/** @type {Record<string, {name: string, guesses: number, ms: number, at: string}[]>} */
const boards = loadJson(leaderboardPath, {});

const sortEntries = (a, b) => a.guesses - b.guesses || a.ms - b.ms || a.at.localeCompare(b.at);

export function getLeaderboard(puzzleId) {
  return (boards[puzzleId] ?? []).slice(0, SHOW);
}

export function puzzleStats(puzzleId) {
  const list = boards[puzzleId] ?? [];
  return { solves: list.length, best: list[0]?.guesses ?? null };
}

/** Adds an entry and returns its 1-based rank. */
export function addEntry(puzzleId, entry) {
  const list = (boards[puzzleId] ??= []);
  list.push(entry);
  list.sort(sortEntries);
  const rank = list.indexOf(entry) + 1;
  if (list.length > KEEP) list.length = KEEP;
  saveJson(leaderboardPath, boards);
  return rank;
}

export function cleanName(name) {
  const s = String(name ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 20);
  return s || 'Anonymous';
}
