// Random equation generator, used to build the solo puzzle bank and for the
// "Random" button when a player is choosing their secret equation.
import { evaluateExpression, validateEquation, MIN_SLOTS, MAX_SLOTS } from './engine.js';

/** Small seeded PRNG so the puzzle bank is reproducible. */
export function mulberry32(seed) {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const int = (rng, lo, hi) => lo + Math.floor(rng() * (hi - lo + 1));
const pick = (rng, arr) => arr[Math.floor(rng() * arr.length)];

function randomNumber(rng, len) {
  if (len === 1) return String(int(rng, 0, 9));
  let s = String(int(rng, 1, 9));
  for (let i = 1; i < len; i++) s += int(rng, 0, 9);
  return s;
}

// Random expression of exactly `len` characters, or null.
function randomExpression(rng, len) {
  if (len < 1) return null;
  const maxTerms = Math.min(4, Math.floor((len + 1) / 2));
  const terms = int(rng, 1, maxTerms);
  const digits = len - (terms - 1);
  if (digits < terms) return null;
  // Split digits across terms; keep numbers short-ish so values stay reasonable.
  const lens = new Array(terms).fill(1);
  for (let left = digits - terms; left > 0; left--) lens[int(rng, 0, terms - 1)]++;
  if (lens.some((l) => l > 4)) return null;
  const ops = ['+', '+', '-', '-', '*', '*', '/', '/', '^'];
  let s = '';
  for (let i = 0; i < terms; i++) {
    if (i > 0) {
      let op = pick(rng, ops);
      // Keep powers small and readable: base <= 2 digits, single-digit exponent.
      if (op === '^' && (lens[i - 1] > 2 || lens[i] !== 1 || s.endsWith('^', s.length - lens[i - 1]))) op = '+';
      s += op;
    }
    s += randomNumber(rng, lens[i]);
  }
  return s;
}

function integerValue(expr) {
  try {
    const v = evaluateExpression(expr);
    return v.d === 1n ? v.n : null;
  } catch {
    return null;
  }
}

/** Generate one valid equation with exactly `slots` symbols. */
export function generateEquation(slots, rng = Math.random, attempts = 20000) {
  if (slots < MIN_SLOTS || slots > MAX_SLOTS) throw new RangeError('slots out of range');
  for (let t = 0; t < attempts; t++) {
    let eq = null;
    if (rng() < 0.75 || slots < 7) {
      // expression = number
      const rhsLen = int(rng, 1, Math.max(1, Math.min(4, Math.floor((slots - 1) / 2))));
      const lhs = randomExpression(rng, slots - 1 - rhsLen);
      if (!lhs || !/[-+*/^]/.test(lhs)) continue;
      const v = integerValue(lhs);
      if (v === null || v < 0n || String(v).length !== rhsLen) continue;
      eq = `${lhs}=${v}`;
    } else {
      // expression = expression: build the right side as "x op y" that matches the left value.
      const lhsLen = int(rng, 3, slots - 4);
      const lhs = randomExpression(rng, lhsLen);
      if (!lhs || !/[-+*/^]/.test(lhs)) continue;
      const v = integerValue(lhs);
      if (v === null || v < 0n) continue;
      const rhsLen = slots - 1 - lhsLen;
      const op = pick(rng, ['+', '-', '*', '/']);
      const x = BigInt(randomNumber(rng, int(rng, 1, Math.max(1, rhsLen - 2))));
      let y = null;
      if (op === '+' && v >= x) y = v - x;
      if (op === '-') y = x - v;
      if (op === '*' && x !== 0n && v % x === 0n) y = v / x;
      if (op === '/' && v !== 0n && x % v === 0n) y = x / v;
      if (y === null || y < 0n) continue;
      const rhs = `${x}${op}${y}`;
      if (rhs.length !== rhsLen) continue;
      eq = `${lhs}=${rhs}`;
    }
    if (eq.length === slots && validateEquation(eq, slots).ok && !isBoring(eq)) return eq;
  }
  throw new Error(`Could not generate an equation of length ${slots}`);
}

// Filter out equations that are technically fine but no fun to solve.
function isBoring(eq) {
  const [l, r] = eq.split('=');
  if (l === r) return true;
  // Split into numbers and operators: ['12', '+', '3', ...]
  const toks = eq.match(/\d+|[-+*/^=]/g);
  for (let i = 0; i < toks.length; i += 2) {
    const n = toks[i];
    const before = toks[i - 1];
    const after = toks[i + 1];
    const near = [before, after];
    // Padding such as 1*x, x/1, 0+x, x-0, 1^x, x^1, 0*x, 0/x.
    if (n === '1' && (near.includes('*') || before === '/' || before === '^' || after === '^')) return true;
    if (n === '0' && near.some((o) => o === '+' || o === '-' || o === '*' || o === '/')) return true;
    if (n === '0' && after === '^') return true;
  }
  // Subtracting what you just added (9+8-8).
  return /\+(\d+)-\1(?!\d)|-(\d+)\+\2(?!\d)/.test(eq);
}
