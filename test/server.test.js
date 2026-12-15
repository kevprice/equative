// End-to-end: start the real server, play a solo puzzle and a full two-player game.
import test from 'node:test';
import assert from 'node:assert/strict';
import { spawn } from 'node:child_process';
import { mkdtempSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import WebSocket from 'ws';
import bank from '../data/bank.json' with { type: 'json' };

const PORT = 3999;
const base = `http://localhost:${PORT}`;
let proc;

test.before(async () => {
  const dir = mkdtempSync(join(tmpdir(), 'equative-'));
  proc = spawn(process.execPath, ['server/index.js'], {
    env: { ...process.env, PORT, LEADERBOARD_FILE: join(dir, 'lb.json') }, stdio: ['ignore', 'pipe', 'inherit'],
  });
  await new Promise((resolve) => proc.stdout.once('data', resolve));
});
test.after(() => proc.kill());

const post = (path, body) => fetch(base + path, { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body) }).then(async (r) => ({ status: r.status, ...(await r.json()) }));

test('solo: guess, solve, leaderboard', async () => {
  const puzzle = bank.puzzles.find((p) => p.id === '9-1');
  const s = await post('/api/solo/start', { puzzleId: '9-1' });
  assert.equal(s.slots, 9);
  const g1 = await post('/api/solo/guess', { sessionId: s.sessionId, guess: '123456789' });
  assert.equal(g1.solved, false);
  assert.equal(g1.answer, undefined, 'answer must not leak before solving');
  const early = await post('/api/solo/submit', { sessionId: s.sessionId, name: 'x' });
  assert.equal(early.status, 409);
  const g2 = await post('/api/solo/guess', { sessionId: s.sessionId, guess: puzzle.equation });
  assert.equal(g2.solved, true);
  assert.equal(g2.guesses, 2);
  const sub = await post('/api/solo/submit', { sessionId: s.sessionId, name: 'Ada' });
  assert.equal(sub.rank, 1);
  assert.equal(sub.leaderboard[0].guesses, 2);
  const list = await fetch(base + '/api/puzzles?slots=9').then((r) => r.json());
  assert.equal(list.find((p) => p.id === '9-1').best, 2);
  assert.equal(list[0].equation, undefined, 'puzzle list must not include answers');
});

function client() {
  const ws = new WebSocket(`ws://localhost:${PORT}/ws`);
  const inbox = [];
  const waiters = [];
  ws.on('message', (d) => {
    const m = JSON.parse(d);
    const w = waiters.findIndex((x) => x.pred(m));
    if (w >= 0) waiters.splice(w, 1)[0].resolve(m); else inbox.push(m);
  });
  return {
    ws,
    open: new Promise((r) => ws.once('open', r)),
    send: (m) => ws.send(JSON.stringify(m)),
    next: (pred) => {
      const i = inbox.findIndex(pred);
      if (i >= 0) return Promise.resolve(inbox.splice(i, 1)[0]);
      return new Promise((resolve) => waiters.push({ pred, resolve }));
    },
  };
}
const state = (pred) => (m) => m.type === 'state' && pred(m.state);

test('two players: setup, rounds, win, rematch', async () => {
  const a = client(); const b = client();
  await Promise.all([a.open, b.open]);
  a.send({ type: 'create', name: 'Ann', slots: 9 });
  const { code } = await a.next((m) => m.type === 'joined');
  b.send({ type: 'join', code, name: 'Bob' });
  await b.next((m) => m.type === 'joined');

  b.send({ type: 'setSecret', equation: '90+9^0=92' });
  assert.equal((await b.next((m) => m.type === 'error')).message, 'Both sides must be equal');
  a.send({ type: 'setSecret', equation: '90+9^0=91' });
  b.send({ type: 'setSecret', equation: '12+34=46' });
  assert.equal((await b.next((m) => m.type === 'error')).message, 'Fill all 9 boxes');
  b.send({ type: 'setSecret', equation: '6*7+18=60' });
  const playA = await a.next(state((s) => s.phase === 'play'));
  assert.equal(playA.state.opponent.secret, null, 'opponent secret hidden during play');

  // Round 1: neither solves. A's guess is only revealed once B has guessed too.
  a.send({ type: 'guess', guess: '111111111' });
  const waitB = await b.next(state((s) => s.opponent.submitted));
  assert.equal(waitB.state.opponent.history.length, 0);
  assert.equal(JSON.stringify(waitB.state).includes('111111111'), false, 'pending guess not shown to opponent');
  b.send({ type: 'guess', guess: '999999999' });
  const r1 = await a.next(state((s) => s.round === 2));
  assert.deepEqual(r1.state.you.history[0].feedback.filter((f) => f === 'green').length, 1); // the 1 in 18
  assert.equal(r1.state.opponent.history[0].guess, '999999999');

  // Round 2: A solves, B doesn't.
  a.send({ type: 'guess', guess: '6*7+18=60' });
  b.send({ type: 'guess', guess: '90+9^0=19' });
  const over = await a.next(state((s) => s.phase === 'over'));
  assert.equal(over.state.result, 'win');
  const overB = await b.next(state((s) => s.phase === 'over'));
  assert.equal(overB.state.result, 'lose');
  assert.equal(overB.state.opponent.secret, '90+9^0=91');

  a.send({ type: 'rematch' });
  b.send({ type: 'rematch' });
  const again = await a.next(state((s) => s.phase === 'setup' && s.round === 1 && !s.you.rematch));
  assert.equal(again.state.you.secret, null);
  a.ws.close(); b.ws.close();
});

test('health check', async () => {
  const r = await fetch(base + '/api/health').then((x) => x.json());
  assert.deepEqual(r, { ok: true });
});

test('solo: seeing the answer in one game stops another game ranking', async () => {
  const puzzle = bank.puzzles.find((p) => p.id === '7-3');
  const playerId = 'test-player-1234';
  const a = await post('/api/solo/start', { puzzleId: '7-3', playerId });
  const b = await post('/api/solo/start', { puzzleId: '7-3', playerId });
  assert.equal(a.ranked, true);
  await post('/api/solo/giveup', { sessionId: a.sessionId });
  const g = await post('/api/solo/guess', { sessionId: b.sessionId, guess: puzzle.equation });
  assert.equal(g.solved, true);
  assert.equal(g.ranked, false);
  const sub = await post('/api/solo/submit', { sessionId: b.sessionId, name: 'Cheat' });
  assert.equal(sub.status, 409);
  const c = await post('/api/solo/start', { puzzleId: '7-3', playerId });
  assert.equal(c.ranked, false);
  // A different player is unaffected.
  const d = await post('/api/solo/start', { puzzleId: '7-3', playerId: 'someone-else-5678' });
  assert.equal(d.ranked, true);
});

test('solo: starting too many games is rate limited', async () => {
  const headers = { 'content-type': 'application/json', 'x-forwarded-for': '203.0.113.9' };
  const statuses = [];
  for (let i = 0; i < 62; i++) {
    const r = await fetch(base + '/api/solo/start', { method: 'POST', headers, body: JSON.stringify({ slots: 9 }) });
    statuses.push(r.status);
  }
  assert.equal(statuses.filter((s) => s === 200).length, 60);
  assert.equal(statuses.at(-1), 429);
});

test('volume path is used when Railway provides one', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'equative-vol-'));
  const { execFileSync } = await import('node:child_process');
  const out = execFileSync(process.execPath, ['-e', "import('./server/store.js').then(m => console.log(m.leaderboardPath))"], {
    env: { ...process.env, RAILWAY_VOLUME_MOUNT_PATH: dir, LEADERBOARD_FILE: '' },
  }).toString().trim();
  assert.equal(out, join(dir, 'leaderboard.json'));
});
