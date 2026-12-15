import test from 'node:test';
import assert from 'node:assert/strict';
import { validateEquation, scoreGuess, keyStatuses, validateGuess } from '../shared/engine.js';
import { generateEquation, mulberry32 } from '../shared/generator.js';

const valid = (eq) => validateEquation(eq, eq.length);

test('accepts sound equations', () => {
  for (const eq of ['90+9^0=91', '1+1=2', '12/4=3', '2^3^2=512', '1-5+9=5', '2*3=1+5', '1/2*4=2', '3+4*2=11', '0^5=0']) {
    assert.deepEqual(valid(eq), { ok: true }, eq);
  }
});

test('rejects unsound or malformed equations', () => {
  const cases = {
    '90+9^0=92': 'Both sides must be equal',
    '05+1=6': 'No leading zeros (05)',
    '1+1=02': 'No leading zeros (02)',
    '12345=12345': 'Use at least one of + − × ÷ ^',
    '1+1=2=2': 'Use exactly one =',
    '-1+3=2': 'Every operator needs a number on both sides',
    '1++1=2': 'Every operator needs a number on both sides',
    '4/0=0': 'Division by zero',
    '0^0+1=1': '0^0 is undefined',
    '1+2=': 'Both sides of = need something',
    '9^999=1': 'That exponent is too large',
  };
  for (const [eq, error] of Object.entries(cases)) assert.deepEqual(valid(eq), { ok: false, error }, eq);
  assert.equal(validateEquation('1+1=2', 9).ok, false);
});

test('scores like wordle, including duplicates', () => {
  assert.deepEqual(scoreGuess('90+9^0=91', '90+9^0=91'), Array(9).fill('green'));
  // secret has two 9s at 0 and 3 (plus one at 7); guess "999999999"
  const fb = scoreGuess('90+9^0=91', '999999999');
  assert.deepEqual(fb, ['green', 'red', 'red', 'green', 'red', 'red', 'red', 'green', 'red']);
  // yellows are capped by count in secret
  assert.deepEqual(scoreGuess('1+2=3', '33333'), ['red', 'red', 'red', 'red', 'green']);
  assert.deepEqual(scoreGuess('1+2=3', '3===='), ['yellow', 'red', 'red', 'green', 'red']);
  assert.deepEqual(scoreGuess('12+3=15', '21+3=15'), ['yellow', 'yellow', 'green', 'green', 'green', 'green', 'green']);
});

test('guesses need not be equations', () => {
  assert.equal(validateGuess('+++++++++', 9).ok, true);
  assert.equal(validateGuess('12', 9).ok, false);
  assert.equal(validateGuess('abcdefghi', 9).ok, false);
});

test('keypad status keeps the best colour', () => {
  const ks = keyStatuses([
    { guess: '11', feedback: ['red', 'yellow'] },
    { guess: '21', feedback: ['red', 'green'] },
  ]);
  assert.deepEqual(ks, { 1: 'green', 2: 'red' });
});

test('generator produces valid equations for every length', () => {
  const rng = mulberry32(42);
  for (let slots = 5; slots <= 12; slots++) {
    for (let i = 0; i < 20; i++) {
      const eq = generateEquation(slots, rng);
      assert.equal(eq.length, slots);
      assert.deepEqual(validateEquation(eq, slots), { ok: true }, eq);
    }
  }
});
