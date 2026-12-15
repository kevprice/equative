import {
  MIN_SLOTS, MAX_SLOTS, DEFAULT_SLOTS, displaySymbol, normalizeKey,
  validateEquation, keyStatuses,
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
const pretty = (eq) => [...eq].map(displaySymbol).join('');

let toastTimer;
function toast(msg) {
  const t = $('toast');
  t.textContent = msg;
  t.classList.add('show');
  clearTimeout(toastTimer);
  toastTimer = setTimeout(() => t.classList.remove('show'), 2600);
}

async function api(path, body) {
  const res = await fetch(path, body === undefined ? {} : {
    method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify(body),
  });
  const data = await res.json().catch(() => ({}));
  if (!res.ok) throw new Error(data.error ?? 'Something went wrong');
  return data;
}

// A random ID for this browser, so the server can resume your games and tell when
// you've already seen a puzzle's answer.
function playerId() {
  let id = store.get('playerId');
  if (!id) { id = crypto.randomUUID(); store.set('playerId', id); }
  return id;
}
const savedName = () => store.get('name', '');
const saveName = (n) => { if (n?.trim()) store.set('name', n.trim()); };

const fmtTime = (ms) => {
  const s = Math.round(ms / 1000);
  if (s < 60) return `${s}s`;
  if (s < 3600) return `${Math.floor(s / 60)}m ${String(s % 60).padStart(2, '0')}s`;
  return `${Math.floor(s / 3600)}h ${String(Math.floor(s / 60) % 60).padStart(2, '0')}m`;
};
const guesses = (n) => `${n} ${n === 1 ? 'guess' : 'guesses'}`;

async function shareText(text, url) {
  try {
    if (navigator.share && matchMedia('(pointer: coarse)').matches) { await navigator.share({ text, url }); return; }
  } catch { return; } // cancelled
  const full = url ? `${text}\n${url}` : text;
  try { await navigator.clipboard.writeText(full); toast('Copied to clipboard'); } catch { prompt('Copy this:', full); }
}

// ---------- tiles ----------
function tilesRow({ text = '', slots, feedback = null, cursor = false, cls = '', num = null, reveal = false }) {
  const row = el('div', 'tiles ' + cls);
  if (reveal) row.classList.add('reveal');
  if (num != null) row.append(el('span', 'row-num', String(num)));
  for (let i = 0; i < slots; i++) {
    const c = text[i];
    const t = el('div', 'tile', c ? displaySymbol(c) : '');
    t.style.setProperty('--i', i);
    if (c) t.classList.add('filled');
    if (feedback) { t.classList.add(feedback[i]); t.setAttribute('aria-label', `${c} ${feedback[i]}`); }
    if (cursor && i === text.length) t.classList.add('cursor');
    row.append(t);
  }
  return row;
}

function shake(container) {
  const row = container?.querySelector('.tiles.active');
  if (!row) return;
  row.classList.remove('shake');
  void row.offsetWidth;
  row.classList.add('shake');
}

const EMOJI = { green: '🟩', yellow: '🟨', red: '🟥' };
const grid = (history) => history.map((h) => h.feedback.map((f) => EMOJI[f]).join('')).join('\n');

/** An entry row with live equation checking (used when setting equations). */
function equationEntry(board, value, slots, { locked = false, okText = 'Looks good!' } = {}) {
  board.textContent = '';
  const check = value.length === slots ? validateEquation(value, slots) : null;
  board.append(tilesRow({
    text: value, slots, cursor: !locked, cls: 'active' + (locked ? ' ok' : check ? (check.ok ? ' ok' : ' bad') : ''),
  }));
  const hint = el('p', 'hint');
  if (locked) { hint.textContent = 'Locked in'; hint.classList.add('ok'); }
  else if (check) { hint.textContent = check.ok ? okText : check.error; hint.classList.add(check.ok ? 'ok' : 'bad'); }
  else hint.textContent = `Fill all ${slots} boxes with a true equation`;
  board.append(hint);
}

function slotTabs(container, slotsList, selected, onPick, { allLabel = null } = {}) {
  container.textContent = '';
  const opts = allLabel ? [0, ...slotsList] : slotsList;
  for (const s of opts) {
    const b = el('button', '', s === 0 ? allLabel : `${s} boxes`);
    b.setAttribute('role', 'tab');
    b.setAttribute('aria-selected', String(s === selected));
    b.onclick = () => {
      for (const x of container.children) x.setAttribute('aria-selected', 'false');
      b.setAttribute('aria-selected', 'true');
      onPick(s);
    };
    container.append(b);
  }
}

// ---------- keypad + keyboard ----------
// The active input: { slots, value, onChange(), onEnter() } or null.
let input = null;
const KEYS = ['1', '2', '3', '4', '5', '6', '7', '8', '9', '0', '+', '-', '*', '/', '^', '='];

function buildKeypad() {
  const kp = $('keypad');
  const names = { '*': 'multiply', '/': 'divide', '-': 'minus', '+': 'plus', '^': 'power', '=': 'equals' };
  for (const k of KEYS) {
    const b = el('button', '', displaySymbol(k));
    b.dataset.key = k;
    b.setAttribute('aria-label', names[k] ?? k);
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
  if (!input) return;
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
// ROUTING
// =====================================================================
let currentView = null;
function show(view, section) {
  currentView = view;
  for (const v of document.querySelectorAll('.view')) v.hidden = v.id !== 'view-' + view;
  for (const a of document.querySelectorAll('.menu a')) a.classList.toggle('current', a.dataset.section === section);
  setInput(null);
  window.scrollTo(0, 0);
}

function navigate(path) {
  if (path !== location.pathname + location.search) history.pushState(null, '', path);
  route();
}

function route() {
  const path = location.pathname;
  const params = new URLSearchParams(location.search);
  if (room && creds && currentView === 'room' && !path.startsWith('/head-to-head')) leaveRoom({ quiet: true });

  const custom = path.match(/^\/p\/([a-z0-9]{6})$/);
  if (custom) return openGame({ puzzleId: 'c-' + custom[1] }, 'set');
  if (path === '/solo') return openSoloList();
  if (path === '/set') return openSet();
  if (path === '/head-to-head') {
    const code = params.get('room')?.toUpperCase();
    if (creds && (!code || code === creds.code)) { show('room', 'h2h'); connect(); return; }
    return openH2H(code);
  }
  return openDaily();
}

document.addEventListener('click', (e) => {
  const a = e.target.closest('a[data-link]');
  if (!a || e.ctrlKey || e.metaKey || e.shiftKey) return;
  e.preventDefault();
  if (currentView === 'room' && room?.phase === 'play' && !confirm('Leave this game? Your opponent will be left waiting.')) return;
  navigate(a.getAttribute('href'));
});
window.addEventListener('popstate', route);

// =====================================================================
// ONE-PLAYER GAMES (daily, solo bank, player-set)
// =====================================================================
let game = null;

function gameTitle(g) {
  if (g.kind === 'daily') return [`Daily #${g.number}`, new Date(g.date + 'T00:00:00Z').toLocaleDateString(undefined, { weekday: 'long', day: 'numeric', month: 'long', timeZone: 'UTC' })];
  if (g.kind === 'custom') return [`Puzzle by ${g.setter}`, `${g.slots} boxes · player-set puzzle`];
  return [`Puzzle #${g.number}`, `${g.slots} boxes · solo`];
}

async function openGame(req, section) {
  show('game', section);
  $('game-title').textContent = 'Loading…';
  $('game-subtitle').textContent = '';
  $('game-board').textContent = '';
  $('game-done').hidden = true;
  $('game-giveup').hidden = true;
  try {
    const s = await api('/api/solo/start', { ...req, playerId: playerId() });
    if (currentView !== 'game') return;
    game = { ...s, done: false, busy: false, lastRevealed: s.history.length };
    const [title, sub] = gameTitle(game);
    $('game-title').textContent = title;
    $('game-subtitle').textContent = sub + (game.ranked ? '' : ' · practice');
    $('game-giveup').hidden = false;
    document.documentElement.style.setProperty('--slots', game.slots);
    setInput({ slots: game.slots, value: '', onChange: renderGame, onEnter: submitGuess });
    renderGame();
    if (!game.ranked && game.kind === 'custom' && store.get('myPuzzles', []).includes(game.puzzleId)) toast("It's your puzzle, so this is just practice");
    else if (!game.ranked) toast("You've seen this answer before, so this game is just practice");
  } catch (e) {
    $('game-title').textContent = 'Puzzle not found';
    $('game-subtitle').textContent = e.message;
  }
}

function renderGame() {
  const board = $('game-board');
  board.textContent = '';
  game.history.forEach((h, i) => board.append(tilesRow({
    text: h.guess, slots: game.slots, feedback: h.feedback, num: i + 1, reveal: i >= game.lastRevealed,
  })));
  game.lastRevealed = game.history.length;
  if (!game.done) {
    board.append(tilesRow({ text: input?.value ?? '', slots: game.slots, cursor: true, cls: 'active', num: game.history.length + 1 }));
    setKeyColours(keyStatuses(game.history));
  }
}

async function submitGuess() {
  if (game.busy) return;
  const check = validateEquation(input.value, game.slots);
  if (!check.ok) { shake($('game-board')); return toast(check.error); }
  const guess = input.value;
  // Clear straight away so the next guess can be typed while this one is checked.
  game.busy = true;
  input.value = '';
  try {
    const r = await api('/api/solo/guess', { sessionId: game.sessionId, guess });
    game.history.push({ guess, feedback: r.feedback });
    if (r.solved) finishGame({ solved: true, ...r });
    else renderGame();
  } catch (e) {
    if (!input.value) input.value = guess;
    renderGame();
    toast(e.message);
  } finally {
    game.busy = false;
  }
}

$('game-giveup').onclick = async () => {
  if (!game || game.done || !confirm('Give up and see the answer?')) return;
  try {
    finishGame({ solved: false, ...(await api('/api/solo/giveup', { sessionId: game.sessionId })) });
  } catch (e) { toast(e.message); }
};

function finishGame(r) {
  game.done = true;
  setInput(null);
  renderGame();
  $('game-giveup').hidden = true;
  const result = {
    puzzleId: game.puzzleId, kind: game.kind, date: game.date, number: game.number, slots: game.slots, setter: game.setter,
    sessionId: game.sessionId, solved: r.solved, ranked: r.ranked, guesses: game.history.length, ms: r.ms,
    answer: r.answer, history: game.history, submitted: false,
  };
  if (game.kind === 'daily') { store.set('daily', result); recordDailyStats(result); }
  if (game.kind === 'bank' && r.solved) {
    const mine = store.get('solved', {});
    if (!mine[game.puzzleId] || result.guesses < mine[game.puzzleId]) { mine[game.puzzleId] = result.guesses; store.set('solved', mine); }
  }
  showDone(result, r.leaderboard, r.puzzle);
}

let shownResult = null; // the finished game on screen, for the share button

function showDone(result, leaderboard, puzzleInfo) {
  const g = result;
  shownResult = result;
  $('game-done').hidden = false;
  $('done-title').textContent = g.solved
    ? `Solved in ${guesses(g.guesses)} (${fmtTime(g.ms)})`
    : 'The equation was';
  $('done-answer').textContent = pretty(g.answer);

  let note = '';
  if (!g.ranked) note = g.kind === 'custom' && store.get('myPuzzles', []).includes(g.puzzleId)
    ? "This is your own puzzle, so it doesn't count." : 'Practice game: you had already seen this answer, so it isn\'t on the leaderboard.';
  if (puzzleInfo) {
    note += (note ? ' ' : '') + (puzzleInfo.difficulty != null
      ? `So far players need an average of ${puzzleInfo.difficulty} ${puzzleInfo.difficulty === 1 ? 'guess' : 'guesses'} (${puzzleInfo.solves} of ${puzzleInfo.plays} solved it).`
      : 'Nobody else has finished this one yet.');
  }
  $('done-note').textContent = note;

  $('submit-score').hidden = !(g.solved && g.ranked && !g.submitted);
  $('score-name').value = savedName();
  $('done-rank').textContent = '';
  renderLeaderboard(leaderboard ?? []);

  // Daily extras: stats and countdown.
  $('daily-stats').hidden = g.kind !== 'daily';
  $('next-daily').textContent = '';
  if (g.kind === 'daily') { renderDailyStats(); startCountdown(); }

  const actions = $('done-actions');
  actions.textContent = '';
  const link = (text, href, primary) => {
    const a = el('a', 'button' + (primary ? ' primary' : ''), text);
    a.href = href; a.dataset.link = '';
    return a;
  };
  if (g.kind === 'daily') actions.append(link('Try a solo puzzle', '/solo', false), link('Challenge a friend', '/head-to-head', false));
  if (g.kind === 'bank') {
    const next = el('button', 'primary', 'Next puzzle');
    next.onclick = () => nextBankPuzzle(g);
    actions.append(next, link('All puzzles', '/solo'));
  }
  if (g.kind === 'custom') actions.append(link('More player puzzles', '/set', true), link('Set your own', '/set'));
}

function renderLeaderboard(entries, highlightRank = 0) {
  const ol = $('leaderboard');
  ol.textContent = '';
  if (!entries.length) ol.append(el('li', 'empty', 'No one is on the leaderboard yet. Be the first!'));
  entries.forEach((e, i) => {
    const li = el('li', i + 1 === highlightRank ? 'me' : '');
    li.append(el('span', 'rank', `${i + 1}.`), el('span', 'who', e.name), el('span', 'muted', `${guesses(e.guesses)} · ${fmtTime(e.ms)}`));
    ol.append(li);
  });
}

$('submit-score').addEventListener('submit', async (e) => {
  e.preventDefault();
  const name = $('score-name').value.trim();
  saveName(name);
  const sessionId = game?.sessionId ?? store.get('daily')?.sessionId;
  try {
    const r = await api('/api/solo/submit', { sessionId, name });
    $('submit-score').hidden = true;
    $('done-rank').textContent = `You're #${r.rank} on this puzzle!`;
    renderLeaderboard(r.leaderboard, r.rank);
    const d = store.get('daily');
    if (d?.sessionId === sessionId) store.set('daily', { ...d, submitted: true });
  } catch (err) {
    toast(err.message);
  }
});

$('share').onclick = () => {
  const d = shownResult;
  if (!d) return;
  const score = d.solved ? guesses(d.guesses) : 'gave up';
  let head;
  let url = location.origin + '/';
  if (d.kind === 'daily') head = `Equative #${d.number}: ${score}`;
  else if (d.kind === 'custom') {
    head = d.solved ? `I cracked ${d.setter}'s Equative puzzle in ${score}. Can you?` : `${d.setter}'s Equative puzzle beat me. Can you crack it?`;
    url = `${location.origin}/p/${d.puzzleId.slice(2)}`;
  } else { head = `Equative solo puzzle ${d.slots}-${d.number}: ${score}`; url = location.origin + '/solo'; }
  shareText(`${head}\n${grid(d.history)}`, url);
};


async function nextBankPuzzle(g) {
  const list = await api(`/api/puzzles?slots=${g.slots}`).catch(() => []);
  const mine = store.get('solved', {});
  const next = list.find((p) => p.number > g.number && !mine[p.id]) ?? list.find((p) => !mine[p.id]);
  openGame(next ? { puzzleId: next.id } : { slots: g.slots }, 'solo');
}

// ---------- daily ----------
let countdownTimer = null;
let dailyNextAt = 0;

async function openDaily() {
  show('game', 'daily');
  $('game-title').textContent = 'Loading…';
  $('game-subtitle').textContent = '';
  $('game-board').textContent = '';
  $('game-done').hidden = true;
  $('game-giveup').hidden = true;
  try {
    const info = await api('/api/daily');
    dailyNextAt = Date.now() + info.nextInMs;
    const done = store.get('daily');
    if (done && done.puzzleId === info.id) return showDailyDone(done, info);
    await openGame({ daily: true }, 'daily');
    if (!store.get('seenHelp')) { store.set('seenHelp', true); $('help').showModal(); }
  } catch (e) {
    $('game-title').textContent = "Couldn't load today's puzzle";
    $('game-subtitle').textContent = e.message;
  }
}

async function showDailyDone(done, info) {
  game = { ...done, done: true, lastRevealed: done.history.length };
  const [title, sub] = gameTitle({ kind: 'daily', number: info.number, date: info.date });
  $('game-title').textContent = title;
  $('game-subtitle').textContent = sub;
  document.documentElement.style.setProperty('--slots', done.slots);
  renderGame();
  const leaderboard = await api(`/api/leaderboard/${done.puzzleId}`).catch(() => []);
  showDone(done, leaderboard);
}

function recordDailyStats(r) {
  const s = store.get('dailyStats', { played: 0, solved: 0, streak: 0, best: 0, last: null, totalGuesses: 0 });
  if (s.last === r.date) return;
  const yesterday = new Date(Date.parse(r.date + 'T00:00:00Z') - 86400000).toISOString().slice(0, 10);
  s.played++;
  if (r.solved) {
    s.solved++;
    s.totalGuesses += r.guesses;
    s.streak = s.last === yesterday && s.lastSolved ? s.streak + 1 : 1;
  } else s.streak = 0;
  s.best = Math.max(s.best, s.streak);
  s.last = r.date;
  s.lastSolved = r.solved;
  store.set('dailyStats', s);
}

function renderDailyStats() {
  const s = store.get('dailyStats');
  const box = $('daily-stats');
  box.textContent = '';
  if (!s) return;
  const stat = (n, label) => { const d = el('div', 'stat'); d.append(el('b', '', String(n)), el('span', '', label)); box.append(d); };
  stat(s.played, 'Played');
  stat(s.played ? Math.round((s.solved / s.played) * 100) + '%' : '–', 'Solved');
  stat(s.solved ? (s.totalGuesses / s.solved).toFixed(1) : '–', 'Avg guesses');
  stat(s.streak, 'Streak');
  stat(s.best, 'Best streak');
}

function startCountdown() {
  clearInterval(countdownTimer);
  const tick = () => {
    const ms = dailyNextAt - Date.now();
    if (ms <= 0) { clearInterval(countdownTimer); $('next-daily').textContent = 'A new puzzle is ready. Refresh to play!'; return; }
    const h = Math.floor(ms / 3600000);
    const m = Math.floor(ms / 60000) % 60;
    const s = Math.floor(ms / 1000) % 60;
    $('next-daily').textContent = `Next daily puzzle in ${h}h ${String(m).padStart(2, '0')}m ${String(s).padStart(2, '0')}s`;
  };
  tick();
  countdownTimer = setInterval(tick, 1000);
}

// ---------- solo list ----------
let soloSlots = store.get('soloSlots', 5);
let soloSlotList = [];

async function openSoloList() {
  show('solo', 'solo');
  if (!soloSlotList.includes(soloSlots)) soloSlots = soloSlotList[0] ?? 5;
  slotTabs($('solo-tabs'), soloSlotList, soloSlots, (s) => { soloSlots = s; store.set('soloSlots', s); loadPuzzleList(); });
  loadPuzzleList();
}

async function loadPuzzleList() {
  const gridEl = $('puzzle-grid');
  gridEl.textContent = 'Loading…';
  try {
    const list = await api(`/api/puzzles?slots=${soloSlots}`);
    const mine = store.get('solved', {});
    gridEl.textContent = '';
    for (const p of list) {
      const b = el('button', 'puzzle' + (mine[p.id] ? ' done' : ''));
      b.append(el('b', '', `#${p.number}`));
      b.append(el('small', '', mine[p.id] ? `You: ${guesses(mine[p.id])}` : 'Unsolved'));
      b.append(el('small', '', p.best ? `Best: ${p.best} · ${p.solves} solved` : 'No solves yet'));
      b.onclick = () => openGame({ puzzleId: p.id }, 'solo');
      gridEl.append(b);
    }
  } catch (e) {
    gridEl.textContent = e.message;
  }
}
$('solo-random').onclick = () => openGame({ slots: soloSlots }, 'solo');

// =====================================================================
// PUZZLE SETTING
// =====================================================================
let setSlots = store.get('setSlots', DEFAULT_SLOTS);
const setInputState = { slots: setSlots, value: '', onChange: renderSetBoard, onEnter: publishPuzzle };
let browseSort = 'hardest';
let browseSlots = 0;
const allSlots = Array.from({ length: MAX_SLOTS - MIN_SLOTS + 1 }, (_, i) => MIN_SLOTS + i);

function openSet() {
  show('set', 'set');
  slotTabs($('set-tabs'), allSlots, setSlots, (s) => {
    setSlots = s; store.set('setSlots', s);
    setInputState.slots = s; setInputState.value = setInputState.value.slice(0, s);
    $('set-created').hidden = true;
    renderSetBoard();
  });
  slotTabs($('browse-tabs'), allSlots, browseSlots, (s) => { browseSlots = s; loadBrowse(); }, { allLabel: 'All sizes' });
  $('setter-name').value = savedName();
  setInputState.slots = setSlots;
  document.documentElement.style.setProperty('--slots', setSlots);
  setInput(setInputState);
  renderSetBoard();
  loadMyPuzzles();
  loadBrowse();
}

function renderSetBoard() {
  document.documentElement.style.setProperty('--slots', setInputState.slots);
  equationEntry($('set-board'), setInputState.value, setInputState.slots, { okText: 'Looks good. Publish it!' });
}

async function publishPuzzle() {
  const eq = setInputState.value;
  const check = validateEquation(eq, setInputState.slots);
  if (!check.ok) { shake($('set-board')); return toast(eq.length === setInputState.slots ? check.error : `Fill all ${setInputState.slots} boxes`); }
  const setter = $('setter-name').value.trim();
  if (!setter) { $('setter-name').focus(); return toast('Add your name so people know who set it'); }
  saveName(setter);
  try {
    const p = await api('/api/custom/create', { equation: eq, setter, playerId: playerId() });
    store.set('myPuzzles', [p.id, ...store.get('myPuzzles', [])]);
    const answers = store.get('myAnswers', {});
    answers[p.id] = eq; // only stored in your browser, so you can remember your own puzzles
    store.set('myAnswers', answers);
    $('set-link').value = `${location.origin}/p/${p.id.slice(2)}`;
    $('set-created').hidden = false;
    setInputState.value = '';
    renderSetBoard();
    loadMyPuzzles();
  } catch (e) { toast(e.message); }
}

function puzzleRow(p, { mine = false } = {}) {
  const row = el('a', 'prow');
  row.href = `/p/${p.id.slice(2)}`;
  row.dataset.link = '';
  const left = el('div');
  const answer = mine ? store.get('myAnswers', {})[p.id] : null;
  left.append(el('b', '', mine ? (answer ? pretty(answer) : `${p.slots} boxes`) : `by ${p.setter}`));
  left.append(el('small', 'muted', `${p.slots} boxes · set ${new Date(p.createdAt).toLocaleDateString()}`));
  const right = el('div', 'pstats');
  if (p.plays) {
    right.append(el('b', '', p.difficulty.toFixed(1)));
    right.append(el('small', 'muted', `avg guesses · ${p.solves}/${p.plays} solved`));
  } else right.append(el('small', 'muted', 'Not played yet'));
  row.append(left, right);
  if (mine) {
    const copy = el('button', 'ghost small', 'Copy link');
    copy.onclick = async (e) => {
      e.preventDefault(); e.stopPropagation();
      const link = `${location.origin}/p/${p.id.slice(2)}`;
      try { await navigator.clipboard.writeText(link); toast('Link copied'); } catch { prompt('Copy this link:', link); }
    };
    row.append(copy);
  }
  return row;
}

async function loadMyPuzzles() {
  const box = $('my-puzzles');
  const ids = store.get('myPuzzles', []);
  if (!ids.length) { box.textContent = ''; box.append(el('p', 'muted', "You haven't set any puzzles yet.")); return; }
  try {
    const list = await api('/api/custom/many', { ids });
    box.textContent = '';
    for (const p of list) box.append(puzzleRow(p, { mine: true }));
  } catch (e) { box.textContent = e.message; }
}

async function loadBrowse() {
  const box = $('browse-list');
  box.textContent = 'Loading…';
  $('browse-note').textContent = browseSort === 'hardest'
    ? 'Ranked by the average number of guesses people needed. Giving up counts as 12. A puzzle needs 3 players before it is ranked.'
    : 'The most recently set puzzles.';
  try {
    const list = await api(`/api/custom/${browseSort}${browseSlots ? `?slots=${browseSlots}` : ''}`);
    box.textContent = '';
    if (!list.length) box.append(el('p', 'muted', browseSort === 'hardest' ? 'No ranked puzzles yet. Play some of the newest ones!' : 'No puzzles yet. Set the first one!'));
    list.forEach((p) => box.append(puzzleRow(p)));
  } catch (e) { box.textContent = e.message; }
}

for (const b of document.querySelectorAll('.toggle button')) {
  b.onclick = () => {
    browseSort = b.dataset.sort;
    for (const x of document.querySelectorAll('.toggle button')) x.setAttribute('aria-selected', String(x === b));
    loadBrowse();
  };
}
$('set-create').onclick = publishPuzzle;
$('set-random').onclick = async () => {
  try {
    setInputState.value = (await api(`/api/random-equation?slots=${setInputState.slots}`)).equation;
    renderSetBoard();
  } catch (e) { toast(e.message); }
};
$('set-copy').onclick = async () => {
  try { await navigator.clipboard.writeText($('set-link').value); toast('Link copied'); } catch { $('set-link').select(); }
};
$('set-share').onclick = () => shareText(`Can you crack my Equative puzzle?`, $('set-link').value);

// =====================================================================
// HEAD TO HEAD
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

function openH2H(code) {
  show('h2h', 'h2h');
  $('name').value = savedName();
  if (code) {
    $('join-code').value = code;
    toast(`Enter your name and press Join to play in room ${code}`);
  }
}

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

function dropRoom() {
  wantConnection = false;
  creds = null;
  room = null;
  roomStore.del();
  const old = ws;
  ws = null;
  old?.close();
}

function leaveRoom({ quiet = false } = {}) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify({ type: 'leave' }));
  dropRoom();
  if (!quiet) navigate('/head-to-head');
}

function roomEnded(message) {
  dropRoom();
  toast(message);
  navigate('/head-to-head');
}

function onMessage(msg) {
  switch (msg.type) {
    case 'joined':
      creds = { code: msg.code, token: msg.token };
      roomStore.set(creds);
      shown = { you: 0, opp: 0 };
      setupInput = null;
      guessInput = null;
      history.replaceState(null, '', `/head-to-head?room=${msg.code}`);
      show('room', 'h2h');
      break;
    case 'state': {
      const prev = room;
      room = msg.state;
      if (prev && prev.phase !== 'play' && room.phase === 'play') toast('Both equations locked in. Start guessing!');
      if (prev?.phase === 'over' && room.phase === 'setup') { shown = { you: 0, opp: 0 }; setupInput = null; }
      if (currentView !== 'room') show('room', 'h2h');
      renderRoom();
      break;
    }
    case 'resumeFailed': return roomEnded('That room has closed');
    case 'closed': return roomEnded(msg.message);
    case 'kicked':
      wantConnection = false;
      toast(msg.message);
      navigate('/');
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

  let status = '';
  if (!opp) status = `Send code ${s.code} (or the link) to a friend. Waiting for them to join…`;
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
  equationEntry($('setup-board'), locked ? s.you.secret : setupInput.value, s.slots, { locked, okText: 'Looks good. Lock it in!' });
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
  $('my-secret').textContent = pretty(s.you.secret ?? '');

  const canGuess = s.phase === 'play' && !s.you.submitted;
  if (!guessInput || guessInput.slots !== s.slots) guessInput = { slots: s.slots, value: '', onChange: renderDuel, onEnter: submitRoomGuess };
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

  const theirs = $('opp-board');
  theirs.textContent = '';
  (opp?.history ?? []).forEach((h, i) => theirs.append(tilesRow({ text: h.guess, slots: s.slots, feedback: h.feedback, num: i + 1, reveal: i >= shown.opp })));
  if (s.phase === 'play') {
    theirs.append(tilesRow({ text: '', slots: s.slots, cls: 'pending', num: s.round }));
    theirs.append(el('p', 'waiting', opp?.submitted ? `${oppName} has locked in a guess` : `${oppName} is thinking…`));
  }
  shown = { you: s.you.history.length, opp: opp?.history.length ?? 0 };

  const over = s.phase === 'over';
  $('room-over').hidden = !over;
  if (over) {
    $('over-title').textContent = { win: '🏆 You win!', lose: `${oppName} wins`, draw: 'Draw!' }[s.result];
    $('over-answer').textContent = pretty(opp?.secret ?? '');
    const rb = $('rematch');
    rb.disabled = s.you.rematch || !opp;
    rb.textContent = s.you.rematch ? `Waiting for ${oppName}…` : opp?.rematch ? `${oppName} wants a rematch. Accept` : 'Rematch';
  }
}

function submitRoomGuess() {
  const check = validateEquation(guessInput.value, room.slots);
  if (!check.ok) { shake($('you-board')); return toast(check.error); }
  send({ type: 'guess', guess: guessInput.value });
  guessInput.value = '';
}

$('setup-lock').onclick = lockSecret;
$('setup-change').onclick = () => send({ type: 'unlockSecret' });
$('setup-random').onclick = async () => {
  try {
    setupInput.value = (await api(`/api/random-equation?slots=${room.slots}`)).equation;
    renderSetup();
  } catch (e) { toast(e.message); }
};
$('rematch').onclick = () => send({ type: 'rematch' });
$('room-leave').onclick = () => {
  if (room?.phase === 'play' && !confirm('Leave this game? Your opponent will be left waiting for a new player.')) return;
  leaveRoom();
};
$('room-copy').onclick = async () => {
  const link = `${location.origin}/head-to-head?room=${room.code}`;
  try { await navigator.clipboard.writeText(link); toast('Link copied'); } catch { prompt('Copy this link:', link); }
};

const h2hName = () => { const n = $('name').value.trim(); saveName(n); return n || 'Player'; };
$('create-room').onclick = () => {
  if (creds) leaveRoom({ quiet: true });
  send({ type: 'create', name: h2hName(), slots: Number($('create-slots').value) });
};
$('join-room').onclick = () => {
  const code = $('join-code').value.trim().toUpperCase();
  if (code.length !== 4) return toast('Enter the 4-letter room code');
  if (creds) leaveRoom({ quiet: true });
  send({ type: 'join', code, name: h2hName() });
};
$('join-code').addEventListener('keydown', (e) => { if (e.key === 'Enter') $('join-room').click(); });

// =====================================================================
// startup
// =====================================================================
async function init() {
  buildKeypad();
  for (let s = MIN_SLOTS; s <= MAX_SLOTS; s++) {
    const o = el('option', '', String(s));
    o.value = s;
    if (s === DEFAULT_SLOTS) o.selected = true;
    $('create-slots').append(o);
  }
  $('help-btn').onclick = () => $('help').showModal();
  try { soloSlotList = (await api('/api/config')).soloSlots; } catch { soloSlotList = [5, 6, 7, 8, 10, 11, 12]; }

  // Old two-player links used /?room=CODE.
  const legacyRoom = location.pathname === '/' && new URLSearchParams(location.search).get('room');
  if (legacyRoom) history.replaceState(null, '', `/head-to-head?room=${legacyRoom}`);
  route();
}

init();
