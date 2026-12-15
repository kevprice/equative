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
  const puzzle = bank.puzzles.find((p) => p.id === '7-1');
  const s = await post('/api/solo/start', { puzzleId: '7-1' });
  assert.equal(s.slots, 7);
  // Guesses that aren't true equations are rejected and don't count.
  for (const [guess, error] of [['1234567', 'Use exactly one ='], ['12+3=16', 'Both sides must be equal']]) {
    const bad = await post('/api/solo/guess', { sessionId: s.sessionId, guess });
    assert.equal(bad.status, 400);
    assert.equal(bad.error, error);
    assert.equal(bad.feedback, undefined);
  }
  const g1 = await post('/api/solo/guess', { sessionId: s.sessionId, guess: '12+3=15' });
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
  const list = await fetch(base + '/api/puzzles?slots=7').then((r) => r.json());
  assert.equal(list.find((p) => p.id === '7-1').best, 2);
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
  assert.equal((await a.next((m) => m.type === 'error')).message, 'Use exactly one =');
  a.send({ type: 'guess', guess: '12*3+4=40' });
  const waitB = await b.next(state((s) => s.opponent.submitted));
  assert.equal(waitB.state.opponent.history.length, 0);
  assert.equal(JSON.stringify(waitB.state).includes('12*3+4=40'), false, 'pending guess not shown to opponent');
  b.send({ type: 'guess', guess: '12*3+5=41' });
  const r1 = await a.next(state((s) => s.round === 2));
  assert.deepEqual(r1.state.you.history[0].feedback.filter((f) => f === 'green').length, 2); // the = and the last 0
  assert.equal(r1.state.opponent.history[0].guess, '12*3+5=41');

  // Round 2: A solves, B doesn't.
  a.send({ type: 'guess', guess: '6*7+18=60' });
  b.send({ type: 'guess', guess: '12*3+6=42' });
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
  assert.equal(a.ranked, true);
  // A second tab resumes the same game rather than starting a fresh one.
  const tab2 = await post('/api/solo/start', { puzzleId: '7-3', playerId });
  assert.equal(tab2.sessionId, a.sessionId);
  await post('/api/solo/giveup', { sessionId: a.sessionId });
  const b = await post('/api/solo/start', { puzzleId: '7-3', playerId });
  assert.notEqual(b.sessionId, a.sessionId);
  assert.equal(b.ranked, false);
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
    const r = await fetch(base + '/api/solo/start', { method: 'POST', headers, body: JSON.stringify({ slots: 7, playerId: `rate-test-${i}-xxxx` }) });
    statuses.push(r.status);
  }
  assert.equal(statuses.filter((s) => s === 200).length, 60);
  assert.equal(statuses.at(-1), 429);
});

test('volume path is used when Railway provides one', async () => {
  const dir = mkdtempSync(join(tmpdir(), 'equative-vol-'));
  const { execFileSync } = await import('node:child_process');
  const out = execFileSync(process.execPath, ['-e', "import('./server/store.js').then(m => console.log(m.leaderboardPath + '|' + m.customPath))"], {
    env: { ...process.env, RAILWAY_VOLUME_MOUNT_PATH: dir, LEADERBOARD_FILE: '', DATA_DIR: '' },
  }).toString().trim();
  assert.equal(out, join(dir, 'leaderboard.json') + '|' + join(dir, 'custom-puzzles.json'));
});

test('solo bank has no 9-box puzzles (they are for the daily)', async () => {
  assert.equal(bank.puzzles.some((p) => p.slots === 9), false);
  const cfg = await fetch(base + '/api/config').then((r) => r.json());
  assert.equal(cfg.soloSlots.includes(9), false);
});

test('daily: same puzzle for everyone, resumes, answer hidden', async () => {
  const info = await fetch(base + '/api/daily').then((r) => r.json());
  assert.equal(info.slots, 9);
  assert.match(info.id, /^daily-\d{4}-\d{2}-\d{2}$/);
  assert.equal(info.equation, undefined);
  const a = await post('/api/solo/start', { daily: true, playerId: 'daily-player-aaaa' });
  assert.equal(a.puzzleId, info.id);
  assert.equal(a.kind, 'daily');
  await post('/api/solo/guess', { sessionId: a.sessionId, guess: '12*3+4=40' });
  // Starting again (refresh, another tab) resumes the same game with its guesses.
  const again = await post('/api/solo/start', { daily: true, playerId: 'daily-player-aaaa' });
  assert.equal(again.sessionId, a.sessionId);
  assert.equal(again.history.length, 1);
  // Future dailies can't be played or peeked at.
  const future = await post('/api/solo/start', { puzzleId: 'daily-2999-01-01', playerId: 'daily-player-aaaa' });
  assert.equal(future.status, 410);
  const lb = await fetch(base + '/api/leaderboard/daily-2999-01-01');
  assert.equal(lb.status, 404);
});

test('player-set puzzles: create, share, play, difficulty', async () => {
  const bad = await post('/api/custom/create', { equation: '1+1=3', setter: 'Sam', playerId: 'setter-sam-1234' });
  assert.equal(bad.status, 400);
  const p = await post('/api/custom/create', { equation: '12+34=46', setter: 'Sam', playerId: 'setter-sam-1234' });
  assert.match(p.id, /^c-[a-z0-9]{6}$/);
  assert.equal(p.slots, 8);
  assert.equal(p.equation, undefined, 'answer must not be returned');

  // The share link loads the app.
  const page = await fetch(`${base}/p/${p.id.slice(2)}`);
  assert.equal(page.status, 200);
  assert.match(await page.text(), /<title>Equative<\/title>/);

  // The setter's own game is practice.
  const own = await post('/api/solo/start', { puzzleId: p.id, playerId: 'setter-sam-1234' });
  assert.equal(own.ranked, false);
  assert.equal(own.setter, 'Sam');

  // Three players: solves in 2 and 4, and one gives up after 1 guess (counts as 12).
  const play = async (playerId, wrong, solve) => {
    const s = await post('/api/solo/start', { puzzleId: p.id, playerId });
    for (let i = 0; i < wrong; i++) await post('/api/solo/guess', { sessionId: s.sessionId, guess: '10+20=30' });
    return solve
      ? post('/api/solo/guess', { sessionId: s.sessionId, guess: '12+34=46' })
      : post('/api/solo/giveup', { sessionId: s.sessionId });
  };
  await play('player-one-1234', 1, true);
  await play('player-two-1234', 3, true);
  const last = await play('player-three-1234', 1, false);
  assert.equal(last.puzzle.plays, 3);
  assert.equal(last.puzzle.solves, 2);
  assert.equal(last.puzzle.difficulty, 6); // (2 + 4 + 12) / 3

  // A repeat game by the same player doesn't count.
  await play('player-one-1234', 0, true);
  const info = await fetch(`${base}/api/custom/${p.id}`).then((r) => r.json());
  assert.equal(info.plays, 3);

  const hardest = await fetch(base + '/api/custom/hardest?slots=8').then((r) => r.json());
  assert.equal(hardest[0].id, p.id);
  const newest = await fetch(base + '/api/custom/newest').then((r) => r.json());
  assert.equal(newest[0].id, p.id);
  const many = await post('/api/custom/many', { ids: [p.id, 'c-zzzzzz'] });
  assert.equal(Object.keys(many).filter((k) => k !== 'status').length, 1);
});
