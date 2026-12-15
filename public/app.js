import {
  MIN_SLOTS, MAX_SLOTS, DEFAULT_SLOTS, displaySymbol, normalizeKey,
  validateEquation, keyStatuses, isSolved,
} from '/shared/engine.js';

// ---------- small helpers ----------
const $ = (id) => document.getElementById(id);
const el = (tag, cls, text) => {
  const e = document.createElement(tag);
  if (cls) e.className = cls;
  if (text != null) e.textContent = text;
  return e;
};
const store = {
  get: (k, d = null) => { try { return JSON.parse(localStorage.getItem('equative.' + k)) ?? d; } catch { return d; } },
  set: (k, v) => localStorage.setItem('equative.' + k, JSON.stringify(v)),
  del: (k) => localStorage.removeItem('equative.' + k),
};

let toastTimer;
function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2200);
}

async function api(path, body) {
  const res = await fetch(path, body === undefined ? {} : {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? 'Something went wrong');
  return data;
}

// A random ID for this browser, so the server can tell when you've already seen a puzzle's answer.
function playerId() {
  let id = store.get('playerId');
  if (!id) { id = crypto.randomUUID(); store.set('playerId', id); }
  return id;
}

const playerName = () => $('name').value.trim() || 'Player';
const fmtTime = (ms) => {
  const s = Math.round(ms / 1000);
  return s < 60 ? `${s}s` : `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
};

// ---------- views ----------
let currentView = 'home';
function go(view) {
  currentView = view;
  for (const v of document.querySelectorAll('.view')) v.hidden = v.id !== 'view-' + view;
  if (view === 'home') setInput(null);
  if (view === 'solo-list') { setInput(null); loadPuzzleList(); }
  window.scrollTo(0, 0);
}

// ---------- tiles ----------
/**
 * One row of tiles. `text` may be shorter than `slots` (an entry in progress).
 * `feedback` colours the tiles. `cursor` highlights the next box to fill.
 */
function tilesRow({ text = '', slots, feedback = null, cursor = false, cls = '', num = null, reveal = false }) {
  const row = el('div', 'tiles ' + cls);
  if (reveal) row.classList.add('reveal');
  if (num != null) row.append(el('span', 'row-num', String(num)));
  for (let i = 0; i < slots; i++) {
    const c = text[i];
    const t = el('div', 'tile', c ? displaySymbol(c) : '');
    t.style.setProperty('--i', i);
    if (c) t.classList.add('filled');
    if (feedback) t.classList.add(feedback[i]);
    if (cursor && i === text.length) t.classList.add('cursor');
    if (feedback) t.setAttribute('aria-label', `${c} ${feedback[i]}`);
    row.append(t);
  }
  return row;
}

function shake(board) {
  const row = board.querySelector('.tiles.active');
  if (!row) return;
  row.classList.remove('shake');
  void row.offsetWidth;
  row.classList.add('shake');
}

// ---------- keypad + keyboard ----------
// The active input: { slots, value, onChange(), onEnter() } or null.
let input = null;
const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0', '+', '-', '*', '/', '^', '='];

function buildKeypad() {
  const kp = $('keypad');
  for (const k of KEYS) {
    const b = el('button', '', displaySymbol(k));
    b.dataset.key = k;
    b.setAttribute('aria-label', { '*': 'multiply', '/': 'divide', '-': 'minus', '+': 'plus', '^': 'power', '=': 'equals' }[k] ?? k);
    kp.append(b);
  }
  const del = el('button', 'wide', '⌫ Delete');
  del.dataset.key = 'Backspace';
  const ent = el('button', 'wide primary', 'Enter');
  ent.dataset.key = 'Enter';
  kp.append(del, ent);
  kp.addEventListener('click', (e) => {
    const b = e.target.closest('button');
    if (b) press(b.dataset.key);
  });
}

function setInput(next) {
  input = next;
  $('keypad').hidden = !input;
  setKeyColours({});
}

function setKeyColours(statuses) {
  for (const b of $('keypad').querySelectorAll('button[data-key]')) {
    b.classList.remove('red', 'yellow', 'green');
    const s = statuses[b.dataset.key];
    if (s) b.classList.add(s);
  }
}

function press(key) {
  if (!input || input.locked) return;
  if (key === 'Enter') return input.onEnter();
  if (key === 'Backspace') input.value = input.value.slice(0, -1);
  else {
    const c = normalizeKey(key);
    if (!c || input.value.length >= input.slots) return;
    input.value += c;
  }
  input.onChange();
}

document.addEventListener('keydown', (e) => {
  if (e.ctrlKey || e.metaKey || e.altKey) return;
  if (e.target.closest('input, select, textarea, dialog')) return;
  if (!input) return;
  if (e.key === 'Enter' || e.key === 'Backspace' || normalizeKey(e.key)) {
    e.preventDefault();
    press(e.key);
  }
});

// =====================================================================
// SOLO
// =====================================================================
let soloSlots = store.get('soloSlots', DEFAULT_SLOTS);
let solo = null; // { sessionId, puzzleId, number, slots, history, done }
const solvedLocal = () => store.get('solved', {});

function buildSlotTabs() {
  const tabs = $('slot-tabs');
  for (let s = MIN_SLOTS; s <= MAX_SLOTS; s++) {
    const b = el('button', '', `${s} boxes`);
    b.setAttribute('role', 'tab');
    b.dataset.slots = s;
    b.onclick = () => { soloSlots = s; store.set('soloSlots', s); loadPuzzleList(); };
    tabs.append(b);
  }
}

async function loadPuzzleList() {
  for (const b of $('slot-tabs').children) b.setAttribute('aria-selected', String(Number(b.dataset.slots) === soloSlots));
  const grid = $('puzzle-grid');
  grid.textContent = 'Loading…';
  try {
    const list = await api(`/api/puzzles?slots=${soloSlots}`);
    const mine = solvedLocal();
    grid.textContent = '';
    for (const p of list) {
      const b = el('button', 'puzzle' + (mine[p.id] ? ' done' : ''));
      b.append(el('b', '', `#${p.number}`));
      b.append(el('small', '', mine[p.id] ? `You: ${mine[p.id]} guesses` : 'Unsolved'));
      b.append(el('small', '', p.best ? `Best: ${p.best} · ${p.solves} solved` : 'No solves yet'));
      b.onclick = () => startSolo({ puzzleId: p.id });
      grid.append(b);
    }
  } catch (e) {
    grid.textContent = e.message;
  }
}

async function startSolo(req) {
  try {
    const s = await api('/api/solo/start', { ...req, playerId: playerId() });
    solo = { ...s, history: [], done: false, lastRevealed: 0 };
    $('solo-title').textContent = `Puzzle #${s.number} · ${s.slots} boxes` + (s.ranked ? '' : ' · practice');
    if (!s.ranked) toast("You've seen this answer before, so this game won't go on the leaderboard");
    $('solo-done').hidden = true;
    $('solo-giveup').hidden = false;
    document.documentElement.style.setProperty('--slots', s.slots);
    go('solo-game');
    setInput({ slots: s.slots, value: '', onChange: renderSolo, onEnter: soloGuess });
    renderSolo();
  } catch (e) {
    toast(e.message);
  }
}

function renderSolo() {
  const board = $('solo-board');
  board.textContent = '';
  solo.history.forEach((h, i) => board.append(tilesRow({
    text: h.guess, slots: solo.slots, feedback: h.feedback, num: i + 1, reveal: i >= solo.lastRevealed,
  })));
  solo.lastRevealed = solo.history.length;
  if (!solo.done) {
    board.append(tilesRow({ text: input.value, slots: solo.slots, cursor: true, cls: 'active', num: solo.history.length + 1 }));
  }
  setKeyColours(keyStatuses(solo.history));
}

async function soloGuess() {
  if (solo.busy) return;
  if (input.value.length !== solo.slots) { shake($('solo-board')); return toast(`Fill all ${solo.slots} boxes`); }
  const guess = input.value;
  // Clear straight away so the next guess can be typed while this one is checked.
  solo.busy = true;
  input.value = '';
  try {
    const r = await api('/api/solo/guess', { sessionId: solo.sessionId, guess });
    solo.history.push({ guess, feedback: r.feedback });
    if (r.solved) {
      solo.done = true;
      const mine = solvedLocal();
      if (!mine[solo.puzzleId] || r.guesses < mine[solo.puzzleId]) { mine[solo.puzzleId] = r.guesses; store.set('solved', mine); }
      renderSolo();
      showSoloDone({ solved: true, ranked: r.ranked, answer: r.answer, guesses: r.guesses, ms: r.ms, leaderboard: r.leaderboard });
    } else {
      renderSolo();
    }
  } catch (e) {
    if (!input.value) input.value = guess;
    renderSolo();
    toast(e.message);
  } finally {
    solo.busy = false;
  }
}

function showSoloDone({ solved, ranked = false, answer, guesses, ms, leaderboard }) {
  setInput(null);
  $('solo-giveup').hidden = true;
  $('solo-done').hidden = false;
  $('solo-done-title').textContent = solved
    ? `Solved in ${guesses} ${guesses === 1 ? 'guess' : 'guesses'} (${fmtTime(ms)})`
    : 'The equation was';
  $('solo-answer').textContent = [...answer].map(displaySymbol).join('');
  $('solo-submit').hidden = !(solved && ranked);
  $('solo-name').value = playerName() === 'Player' ? '' : playerName();
  $('solo-rank').textContent = solved && !ranked ? "Practice game: you'd seen this answer before, so it isn't on the leaderboard." : '';
  renderLeaderboard(leaderboard);
  $('solo-done').scrollIntoView({ behavior: 'smooth', block: 'start' });
}

function renderLeaderboard(entries, highlightRank = 0) {
  const ol = $('solo-leaderboard');
  ol.textContent = '';
  if (!entries.length) ol.append(el('li', 'empty', 'No one has solved this yet. Be the first!'));
  entries.forEach((e, i) => {
    const li = el('li', i + 1 === highlightRank ? 'me' : '');
    li.append(el('span', 'rank', `${i + 1}.`), el('span', 'who', e.name), el('span', 'muted', `${e.guesses} guesses · ${fmtTime(e.ms)}`));
    ol.append(li);
  });
}

$('solo-submit').addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = $('solo-name').value.trim();
  if (name) { $('name').value = name; store.set('name', name); }
  try {
    const r = await api('/api/solo/submit', { sessionId: solo.sessionId, name });
    $('solo-submit').hidden = true;
    $('solo-rank').textContent = r.rank <= r.leaderboard.length ? `You're #${r.rank} on this puzzle!` : `You're #${r.rank} on this puzzle.`;
    renderLeaderboard(r.leaderboard, r.rank);
  } catch (err) {
    toast(err.message);
  }
});

$('solo-giveup').onclick = async () => {
  if (!solo || solo.done || !confirm('Give up and see the answer? This puzzle will not count for the leaderboard.')) return;
  try {
    const r = await api('/api/solo/giveup', { sessionId: solo.sessionId });
    solo.done = true;
    renderSolo();
    showSoloDone({ solved: false, answer: r.answer, leaderboard: r.leaderboard });
  } catch (e) {
    toast(e.message);
  }
};

$('solo-random').onclick = () => startSolo({ slots: soloSlots });
$('solo-next').onclick = async () => {
  const list = await api(`/api/puzzles?slots=${solo.slots}`).catch(() => []);
  const mine = solvedLocal();
  const next = list.find((p) => p.number > solo.number && !mine[p.id]) ?? list.find((p) => !mine[p.id]);
  startSolo(next ? { puzzleId: next.id } : { slots: solo.slots });
};

// =====================================================================
// TWO-PLAYER ROOMS
// =====================================================================
let ws = null;
let room = null; // latest state from the server
// Room credentials live in sessionStorage: a refresh rejoins the room, but each tab is its own player.
const roomStore = {
  get: () => { try { return JSON.parse(sessionStorage.getItem('equative.room')); } catch { return null; } },
  set: (v) => sessionStorage.setItem('equative.room', JSON.stringify(v)),
  del: () => sessionStorage.removeItem('equative.room'),
};
let creds = roomStore.get(); // { code, token }
let wantConnection = false;
let shown = { you: 0, opp: 0 }; // history rows already revealed (for the flip animation)
const queue = [];

function connect() {
  wantConnection = true;
  if (ws && ws.readyState <= 1) return;
  const proto = location.protocol === 'https:' ? 'wss' : 'ws';
  const sock = new WebSocket(`${proto}://${location.host}/ws`);
  ws = sock;
  sock.onopen = () => {
    if (creds) sock.send(JSON.stringify({ type: 'resume', ...creds }));
    while (queue.length) sock.send(JSON.stringify(queue.shift()));
  };
  sock.onmessage = (e) => onMessage(JSON.parse(e.data));
  sock.onclose = () => {
    if (ws !== sock) return; // an older socket we already replaced
    ws = null;
    if (wantConnection && creds) {
      $('room-status').textContent = 'Connection lost. Reconnecting…';
      setTimeout(connect, 1500);
    }
  };
}

function send(msg) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg));
  else { queue.push(msg); connect(); }
}

function leaveRoom() {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify({ type: 'leave' }));
  wantConnection = false;
  creds = null;
  room = null;
  roomStore.del();
  const old = ws;
  ws = null;
  old?.close();
  history.replaceState(null, '', '/');
  go('home');
}

function onMessage(msg) {
  switch (msg.type) {
    case 'joined':
      creds = { code: msg.code, token: msg.token };
      roomStore.set(creds);
      shown = { you: 0, opp: 0 };
      history.replaceState(null, '', `/?room=${msg.code}`);
      setupInput = null;
      go('room');
      break;
    case 'state': {
      const prev = room;
      room = msg.state;
      if (prev && prev.phase !== 'play' && room.phase === 'play') toast('Both equations locked in. Start guessing!');
      if (prev?.phase === 'over' && room.phase === 'setup') { shown = { you: 0, opp: 0 }; setupInput = null; }
      if (currentView !== 'room') go('room');
      renderRoom();
      break;
    }
    case 'resumeFailed':
      creds = null;
      roomStore.del();
      wantConnection = false;
      toast('That room has closed');
      history.replaceState(null, '', '/');
      go('home');
      break;
    case 'closed':
      creds = null;
      roomStore.del();
      wantConnection = false;
      room = null;
      toast(msg.message);
      history.replaceState(null, '', '/');
      go('home');
      break;
    case 'kicked':
      wantConnection = false;
      toast(msg.message);
      go('home');
      break;
    case 'error':
      toast(msg.message);
      if (currentView === 'room') shake($('view-room'));
      break;
    case 'info':
      toast(msg.message);
      break;
  }
}

let setupInput = null;
let guessInput = null;

function renderRoom() {
  const s = room;
  const opp = s.opponent;
  const oppName = opp?.name ?? 'Opponent';
  document.documentElement.style.setProperty('--slots', s.slots);
  $('room-code').textContent = s.code;

  // Status line
  let status = '';
  if (!opp) status = `Share code ${s.code} with a friend. Waiting for them to join…`;
  else if (s.phase === 'setup') status = !opp.connected ? `${oppName} disconnected` : opp.ready ? `${oppName} is ready` : `${oppName} is choosing their equation…`;
  else if (s.phase === 'play') {
    status = `Round ${s.round}: ` + (s.you.submitted ? `waiting for ${oppName}…` : opp.submitted ? `${oppName} has guessed. Your turn!` : 'make your guess');
    if (!opp.connected) status += ` (${oppName} disconnected)`;
  } else status = { win: 'You cracked it first. You win!', lose: `${oppName} cracked your equation first.`, draw: 'You both cracked it in the same round. Draw!' }[s.result];
  $('room-status').textContent = status;

  $('room-setup').hidden = s.phase !== 'setup';
  $('room-play').hidden = s.phase === 'setup';

  if (s.phase === 'setup') renderSetup();
  else renderDuel();
}

function renderSetup() {
  const s = room;
  const locked = !!s.you.secret;
  if (!setupInput || setupInput.slots !== s.slots) {
    setupInput = { slots: s.slots, value: s.you.secret ?? '', onChange: renderSetup, onEnter: lockSecret };
  }
  setInput(locked ? null : setupInput);
  const board = $('setup-board');
  board.textContent = '';
  const v = locked ? s.you.secret : setupInput.value;
  const check = v.length === s.slots ? validateEquation(v, s.slots) : null;
  board.append(tilesRow({
    text: v, slots: s.slots, cursor: !locked, cls: 'active' + (locked ? ' ok' : check ? (check.ok ? ' ok' : ' bad') : ''),
  }));
  const hint = el('p', 'hint');
  if (locked) { hint.textContent = 'Locked in'; hint.classList.add('ok'); }
  else if (check) { hint.textContent = check.ok ? 'Looks good. Lock it in!' : check.error; hint.classList.add(check.ok ? 'ok' : 'bad'); }
  board.append(hint);
  $('setup-lock').hidden = locked;
  $('setup-random').hidden = locked;
  $('setup-change').hidden = !locked;
}

function lockSecret() {
  const check = validateEquation(setupInput.value, room.slots);
  if (!check.ok) { shake($('setup-board')); return toast(check.error); }
  send({ type: 'setSecret', equation: setupInput.value });
}

function renderDuel() {
  const s = room;
  const opp = s.opponent;
  const oppName = opp?.name ?? 'Opponent';
  $('you-vs').textContent = `at ${oppName}'s equation`;
  $('opp-title').textContent = oppName;
  $('my-secret').textContent = [...(s.you.secret ?? '')].map(displaySymbol).join('');

  // My guesses
  const canGuess = s.phase === 'play' && !s.you.submitted;
  if (!guessInput || guessInput.slots !== s.slots) guessInput = { slots: s.slots, value: '', onChange: renderDuel, onEnter: submitGuess };
  setInput(canGuess ? guessInput : null);
  if (canGuess) setKeyColours(keyStatuses(s.you.history));

  const mine = $('you-board');
  mine.textContent = '';
  s.you.history.forEach((h, i) => mine.append(tilesRow({ text: h.guess, slots: s.slots, feedback: h.feedback, num: i + 1, reveal: i >= shown.you })));
  if (s.phase === 'play') {
    if (s.you.submitted) {
      mine.append(tilesRow({ text: s.you.pending, slots: s.slots, cls: 'pending', num: s.round }));
      mine.append(el('p', 'waiting', `Submitted. Waiting for ${oppName}…`));
    } else {
      mine.append(tilesRow({ text: guessInput.value, slots: s.slots, cursor: true, cls: 'active', num: s.round }));
    }
  }

  // Their guesses at my equation
  const theirs = $('opp-board');
  theirs.textContent = '';
  (opp?.history ?? []).forEach((h, i) => theirs.append(tilesRow({ text: h.guess, slots: s.slots, feedback: h.feedback, num: i + 1, reveal: i >= shown.opp })));
  if (s.phase === 'play') {
    theirs.append(tilesRow({ text: '', slots: s.slots, cls: 'pending', num: s.round }));
    theirs.append(el('p', 'waiting', opp?.submitted ? `${oppName} has locked in a guess` : `${oppName} is thinking…`));
  }
  shown = { you: s.you.history.length, opp: opp?.history.length ?? 0 };

  // Game over
  const over = s.phase === 'over';
  $('room-over').hidden = !over;
  if (over) {
    $('over-title').textContent = { win: '🏆 You win!', lose: `${oppName} wins`, draw: 'Draw!' }[s.result];
    $('over-answer').textContent = [...(opp?.secret ?? '')].map(displaySymbol).join('');
    const rb = $('rematch');
    rb.disabled = s.you.rematch || !opp;
    rb.textContent = s.you.rematch ? `Waiting for ${oppName}…` : opp?.rematch ? `${oppName} wants a rematch. Accept` : 'Rematch';
  }
}

function submitGuess() {
  if (guessInput.value.length !== room.slots) { shake($('you-board')); return toast(`Fill all ${room.slots} boxes`); }
  send({ type: 'guess', guess: guessInput.value });
  guessInput.value = '';
}

$('setup-lock').onclick = lockSecret;
$('setup-change').onclick = () => send({ type: 'unlockSecret' });
$('setup-random').onclick = async () => {
  try {
    const { equation } = await api(`/api/random-equation?slots=${room.slots}`);
    setupInput.value = equation;
    renderSetup();
  } catch (e) { toast(e.message); }
};
$('rematch').onclick = () => send({ type: 'rematch' });
$('room-leave').onclick = () => {
  if (room?.phase === 'play' && !confirm('Leave this game? Your opponent will be left waiting for a new player.')) return;
  leaveRoom();
};
$('room-copy').onclick = async () => {
  const link = `${location.origin}/?room=${room.code}`;
  try { await navigator.clipboard.writeText(link); toast('Link copied'); } catch { prompt('Copy this link:', link); }
};

$('create-room').onclick = () => {
  saveName();
  if (creds) leaveRoom();
  send({ type: 'create', name: playerName(), slots: Number($('create-slots').value) });
};
$('join-room').onclick = () => {
  const code = $('join-code').value.trim().toUpperCase();
  if (code.length !== 4) return toast('Enter the 4-letter room code');
  saveName();
  if (creds) leaveRoom();
  send({ type: 'join', code, name: playerName() });
};
$('join-code').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('join-room').click(); });

// =====================================================================
// startup
// =====================================================================
function saveName() { store.set('name', $('name').value.trim()); }

function init() {
  buildKeypad();
  buildSlotTabs();
  for (let s = MIN_SLOTS; s <= MAX_SLOTS; s++) {
    const o = el('option', '', String(s));
    o.value = s;
    if (s === DEFAULT_SLOTS) o.selected = true;
    $('create-slots').append(o);
  }
  $('name').value = store.get('name', '');
  $('name').addEventListener('change', saveName);

  document.addEventListener('click', (e) => {
    const nav = e.target.closest('[data-nav]');
    if (!nav) return;
    if (currentView === 'room' && creds) {
      if (room?.phase === 'play' && !confirm('Leave this game?')) return;
      leaveRoom();
    }
    go(nav.dataset.nav);
  });
  $('help-btn').onclick = () => $('help').showModal();

  const codeParam = new URLSearchParams(location.search).get('room')?.toUpperCase();
  if (creds && (!codeParam || codeParam === creds.code)) {
    connect(); // resume the room we were in
  } else {
    if (creds) { creds = null; roomStore.del(); }
    go('home');
    if (codeParam) {
      $('join-code').value = codeParam;
      toast(`Enter your name and press Join to play in room ${codeParam}`);
    }
    if (!store.get('seenHelp')) { store.set('seenHelp', true); $('help').showModal(); }
  }
}

init();
