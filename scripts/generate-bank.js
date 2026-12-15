// Builds data/bank.json: the fixed list of solo puzzles, per slot count.
// Seeded, so re-running gives the same bank. Usage: npm run generate-bank [perLength] [seed]
import { writeFileSync } from 'node:fs';
import { fileURLToPath } from 'node:url';
import { generateEquation, mulberry32 } from '../shared/generator.js';
import { MIN_SLOTS, MAX_SLOTS } from '../shared/engine.js';

const perLength = Number(process.argv[2] ?? 30);
const seed = Number(process.argv[3] ?? 20261215);
const rng = mulberry32(seed);

const puzzles = [];
for (let slots = MIN_SLOTS; slots <= MAX_SLOTS; slots++) {
  const seen = new Set();
  let n = 0;
  let tries = 0;
  while (n < perLength && tries++ < perLength * 50) {
    const eq = generateEquation(slots, rng);
    if (seen.has(eq)) continue;
    seen.add(eq);
    n++;
    puzzles.push({ id: `${slots}-${n}`, slots, number: n, equation: eq });
  }
}

const out = fileURLToPath(new URL('../data/bank.json', import.meta.url));
writeFileSync(out, JSON.stringify({ seed, puzzles }, null, 2) + '\n');
console.log(`Wrote ${puzzles.length} puzzles to ${out}`);
