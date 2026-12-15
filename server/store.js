// Puzzle bank (read-only) and leaderboard (persisted to data/leaderboard.json).
import { readFileSync, writeFileSync, renameSync, existsSync } from 'node:fs';
import { fileURLToPath } from 'node:url';

const dataDir = fileURLToPath(new URL('../data/', import.meta.url));
const bankFile = dataDir + 'bank.json';
const boardFile = process.env.LEADERBOARD_FILE ?? dataDir + 'leaderboard.json';

const KEEP = 100; // entries kept per puzzle
export const SHOW = 10; // entries shown per puzzle

const bank = JSON.parse(readFileSync(bankFile, 'utf8')).puzzles;
const byId = new Map(bank.map((p) => [p.id, p]));

export const getPuzzle = (id) => byId.get(id) ?? null;
export const puzzlesForSlots = (slots) => bank.filter((p) => p.slots === slots);

/** @type {Record<string, {name: string, guesses: number, ms: number, at: string}[]>} */
let boards = {};
if (existsSync(boardFile)) {
  try { boards = JSON.parse(readFileSync(boardFile, 'utf8')); } catch { boards = {}; }
}

let saveTimer = null;
function save() {
  clearTimeout(saveTimer);
  saveTimer = setTimeout(() => {
    const tmp = boardFile + '.tmp';
    writeFileSync(tmp, JSON.stringify(boards));
    renameSync(tmp, boardFile);
  }, 200);
}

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
  save();
  return rank;
}

export function cleanName(name) {
  const s = String(name ?? '').replace(/[\u0000-\u001f\u007f]/g, '').trim().slice(0, 20);
  return s || 'Anonymous';
}
