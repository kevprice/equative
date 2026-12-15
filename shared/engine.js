// Core rules for Equation Traffic Lights. Shared by the server and the browser.
//
// An equation is a string of exactly `slots` characters from SYMBOLS, e.g. "90+9^0=91".
// Internally multiply is "*" and divide is "/"; the UI shows them as × and ÷.

export const DIGITS = ['0', '1', '2', '3', '4', '5', '6', '7', '8', '9'];
export const OPERATORS = ['+', '-', '*', '/', '^'];
export const SYMBOLS = [...DIGITS, ...OPERATORS, '='];

export const MIN_SLOTS = 5;
export const MAX_SLOTS = 12;
export const DEFAULT_SLOTS = 9;

// Largest exponent we will compute. Nothing bigger can balance an equation of <= MAX_SLOTS anyway.
const MAX_EXPONENT = 256n;

export const DISPLAY = { '*': '×', '/': '÷', '-': '−' };
export const displaySymbol = (c) => DISPLAY[c] ?? c;

// Map a typed key (keyboard or pasted text) to an internal symbol, or null.
export function normalizeKey(k) {
  if (k == null) return null;
  const map = { 'x': '*', 'X': '*', '×': '*', '÷': '/', '−': '-', '–': '-' };
  const c = map[k] ?? k;
  return SYMBOLS.includes(c) ? c : null;
}

export function clampSlots(n) {
  const v = Number.parseInt(n, 10);
  if (!Number.isFinite(v)) return DEFAULT_SLOTS;
  return Math.min(MAX_SLOTS, Math.max(MIN_SLOTS, v));
}

// ---------- exact rational arithmetic (BigInt) ----------

const abs = (a) => (a < 0n ? -a : a);
function gcd(a, b) {
  a = abs(a); b = abs(b);
  while (b) [a, b] = [b, a % b];
  return a;
}
function rat(n, d = 1n) {
  if (d === 0n) throw new EvalError('Division by zero');
  if (d < 0n) { n = -n; d = -d; }
  const g = gcd(n, d) || 1n;
  return { n: n / g, d: d / g };
}
const add = (a, b) => rat(a.n * b.d + b.n * a.d, a.d * b.d);
const sub = (a, b) => rat(a.n * b.d - b.n * a.d, a.d * b.d);
const mul = (a, b) => rat(a.n * b.n, a.d * b.d);
const div = (a, b) => {
  if (b.n === 0n) throw new EvalError('Division by zero');
  return rat(a.n * b.d, a.d * b.n);
};

// Bases and exponents are always non-negative integers: there are no brackets or unary minus,
// and ^ binds tightest, so both sides of a ^ are plain numbers or ^-chains of plain numbers.
function pow(base, exp) {
  if (base === 0n && exp === 0n) throw new EvalError('0^0 is undefined');
  if (base === 0n) return 0n;
  if (base === 1n || exp === 0n) return 1n;
  if (exp > MAX_EXPONENT) throw new EvalError('That exponent is too large');
  return base ** exp;
}

// ---------- parsing ----------

// Split one side of the equation into alternating numbers and operators.
function tokenizeSide(side) {
  const nums = [];
  const ops = [];
  let cur = '';
  for (const c of side) {
    if (DIGITS.includes(c)) { cur += c; continue; }
    if (cur === '') throw new SyntaxError('Every operator needs a number on both sides');
    nums.push(cur); ops.push(c); cur = '';
  }
  if (cur === '') throw new SyntaxError(side === '' ? 'Both sides of = need something' : 'Every operator needs a number on both sides');
  nums.push(cur);
  for (const n of nums) {
    if (n.length > 1 && n[0] === '0') throw new SyntaxError(`No leading zeros (${n})`);
  }
  return { nums: nums.map((n) => BigInt(n)), ops };
}

// Evaluate one side with normal precedence: ^ (right-assoc), then × ÷, then + −.
function evaluateSide(side) {
  const { nums, ops } = tokenizeSide(side);

  // 1. Collapse ^ chains, right to left.
  const n1 = [];
  const o1 = [];
  let i = 0;
  while (i < nums.length) {
    let j = i;
    while (j < ops.length && ops[j] === '^') j++;
    let v = nums[j];
    for (let k = j - 1; k >= i; k--) v = pow(nums[k], v);
    n1.push(rat(v));
    if (j < ops.length) o1.push(ops[j]);
    i = j + 1;
  }

  // 2. × and ÷, left to right.
  const n2 = [n1[0]];
  const o2 = [];
  for (let k = 0; k < o1.length; k++) {
    const op = o1[k];
    const rhs = n1[k + 1];
    if (op === '*') n2[n2.length - 1] = mul(n2[n2.length - 1], rhs);
    else if (op === '/') n2[n2.length - 1] = div(n2[n2.length - 1], rhs);
    else { o2.push(op); n2.push(rhs); }
  }

  // 3. + and −, left to right.
  let v = n2[0];
  for (let k = 0; k < o2.length; k++) v = o2[k] === '+' ? add(v, n2[k + 1]) : sub(v, n2[k + 1]);
  return v;
}

/** Value of an expression (no "="), as {n, d} BigInts. Throws on invalid input. */
export function evaluateExpression(expr) {
  return evaluateSide(expr);
}

/**
 * Check that `eq` is a legal secret equation.
 * Rules: exactly `slots` symbols, exactly one "=", at least one arithmetic operator,
 * no leading zeros on multi-digit numbers, no unary minus, and both sides are equal.
 * @returns {{ok: true} | {ok: false, error: string}}
 */
export function validateEquation(eq, slots = eq?.length) {
  if (typeof eq !== 'string') return { ok: false, error: 'Enter an equation' };
  if (eq.length !== slots) return { ok: false, error: `Fill all ${slots} boxes` };
  for (const c of eq) {
    if (!SYMBOLS.includes(c)) return { ok: false, error: `"${c}" is not allowed` };
  }
  const parts = eq.split('=');
  if (parts.length !== 2) return { ok: false, error: 'Use exactly one =' };
  if (!OPERATORS.some((op) => eq.includes(op))) return { ok: false, error: 'Use at least one of + − × ÷ ^' };
  try {
    const l = evaluateSide(parts[0]);
    const r = evaluateSide(parts[1]);
    if (l.n !== r.n || l.d !== r.d) return { ok: false, error: 'Both sides must be equal' };
  } catch (e) {
    return { ok: false, error: e.message };
  }
  return { ok: true };
}

/** A guess only needs the right length and legal symbols; it does not have to be a valid equation. */
export function validateGuess(guess, slots) {
  if (typeof guess !== 'string' || guess.length !== slots) return { ok: false, error: `Fill all ${slots} boxes` };
  for (const c of guess) if (!SYMBOLS.includes(c)) return { ok: false, error: `"${c}" is not allowed` };
  return { ok: true };
}

/**
 * Traffic-light feedback, Wordle style:
 *   green  = right symbol, right place
 *   yellow = symbol is in the equation, but elsewhere
 *   red    = symbol is not in the equation (or every copy of it is already accounted for)
 * Duplicates are handled like Wordle: greens are matched first, then yellows left to right,
 * and a symbol is never marked more times than it appears in the secret.
 */
export function scoreGuess(secret, guess) {
  const result = new Array(guess.length).fill('red');
  const remaining = {};
  for (let i = 0; i < secret.length; i++) {
    if (guess[i] === secret[i]) result[i] = 'green';
    else remaining[secret[i]] = (remaining[secret[i]] ?? 0) + 1;
  }
  for (let i = 0; i < guess.length; i++) {
    if (result[i] === 'green') continue;
    const c = guess[i];
    if (remaining[c] > 0) { result[i] = 'yellow'; remaining[c]--; }
  }
  return result;
}

export const isSolved = (feedback) => feedback.length > 0 && feedback.every((f) => f === 'green');

/** Best-known status per symbol across guesses, for colouring the keypad. */
export function keyStatuses(history) {
  const rank = { red: 1, yellow: 2, green: 3 };
  const out = {};
  for (const { guess, feedback } of history) {
    for (let i = 0; i < guess.length; i++) {
      const c = guess[i];
      const f = feedback[i];
      if (!out[c] || rank[f] > rank[out[c]]) out[c] = f;
    }
  }
  return out;
}
