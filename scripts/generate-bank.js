// Builds the fixed puzzle lists:
//   data/bank.json  - solo puzzles, 30 for every box count except 9
//   data/daily.json - 9-box puzzles reserved for the daily puzzle
// Seeded, so re-running gives the same puzzles. Usage: npm run generate-bank
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { generateEquation, mulberry32 } from '../shared/generator.js';
import { MIN_SLOTS, MAX_SLOTS } from '../shared/engine.js';

export const DAILY_SLOTS = 9;
const SOLO_PER_LENGTH = 30;
const DAILY_COUNT = 1000;

function unique(slots, count, rng) {
  const seen = new Set();
  for (let tries = 0; seen.size < count && tries < count * 50; tries++) seen.add(generateEquation(slots, rng));
  return [...seen];
}

const write = (file, data) => {
  const out = fileURLToPath(new URL(`../data/${file}`, import.meta.url));
  writeFileSync(out, JSON.stringify(data, null, 2) + '\n');
  console.log(`Wrote ${out}`);
};

const soloSeed = 20261215;
const soloRng = mulberry32(soloSeed);
const puzzles = [];
for (let slots = MIN_SLOTS; slots <= MAX_SLOTS; slots++) {
  if (slots === DAILY_SLOTS) continue;
  unique(slots, SOLO_PER_LENGTH, soloRng).forEach((equation, i) => {
    puzzles.push({ id: `${slots}-${i + 1}`, slots, number: i + 1, equation });
  });
}
write('bank.json', { seed: soloSeed, puzzles });

const dailySeed = 99991231;
const equations = unique(DAILY_SLOTS, DAILY_COUNT, mulberry32(dailySeed));
write('daily.json', { seed: dailySeed, slots: DAILY_SLOTS, equations });
