// Two-player rooms over WebSocket.
//
// Flow: one player creates a room (choosing the slot count) and shares the code; the other joins.
// Both lock in a secret equation ("setup"). Then each round both submit a guess at the other's
// equation; when both are in, both are scored and revealed together ("play"). The first to get
// all greens wins; if both do in the same round it is a draw ("over"). Either can ask for a rematch.
import { randomUUID, randomInt } from 'node:crypto';
import { clampSlots, scoreGuess, validateEquation, validateGuess, isSolved } from '../shared/engine.js';
import { cleanName } from './store.js';
import { allow, LIMITS } from './limits.js';

const rooms = new Map();
const CODE_CHARS = 'ABCDEFGHJKLMNPQRSTUVWXYZ';
const IDLE_LIMIT = 30 * 60 * 1000;

setInterval(() => {
  const cutoff = Date.now() - IDLE_LIMIT;
  for (const [code, room] of rooms) {
    if (room.players.every((p) => !p.ws) && room.lastActive < cutoff) rooms.delete(code);
  }
}, 5 * 60 * 1000).unref();

function newCode() {
  let code;
  do {
    code = Array.from({ length: 4 }, () => CODE_CHARS[randomInt(CODE_CHARS.length)]).join('');
  } while (rooms.has(code));
  return code;
}

function newPlayer(name, ws) {
  return { token: randomUUID(), name: cleanName(name), ws, secret: null, history: [], pending: null, rematch: false };
}

function send(ws, msg) {
  if (ws && ws.readyState === 1) ws.send(JSON.stringify(msg));
}

function view(room, me) {
  const opp = room.players.find((p) => p !== me) ?? null;
  const over = room.phase === 'over';
  let result = null;
  if (over) result = room.winner === 'draw' ? 'draw' : room.winner === me ? 'win' : 'lose';
  return {
    code: room.code,
    slots: room.slots,
    phase: room.phase,
    round: room.round,
    result,
    you: {
      name: me.name,
      secret: me.secret,
      history: me.history,
      submitted: me.pending !== null,
      pending: me.pending,
      rematch: me.rematch,
    },
    opponent: opp && {
      name: opp.name,
      connected: !!opp.ws,
      ready: opp.secret !== null,
      history: opp.history,
      submitted: opp.pending !== null,
      rematch: opp.rematch,
      secret: over ? opp.secret : null,
    },
  };
}

function broadcast(room) {
  room.lastActive = Date.now();
  for (const p of room.players) send(p.ws, { type: 'state', state: view(room, p) });
}

function resolveRound(room) {
  const [a, b] = room.players;
  const fa = scoreGuess(b.secret, a.pending);
  const fb = scoreGuess(a.secret, b.pending);
  a.history.push({ guess: a.pending, feedback: fa });
  b.history.push({ guess: b.pending, feedback: fb });
  a.pending = b.pending = null;
  const aWon = isSolved(fa);
  const bWon = isSolved(fb);
  if (aWon || bWon) {
    room.phase = 'over';
    room.winner = aWon && bWon ? 'draw' : aWon ? a : b;
  } else {
    room.round++;
  }
}

function resetForRematch(room) {
  for (const p of room.players) Object.assign(p, { secret: null, history: [], pending: null, rematch: false });
  Object.assign(room, { phase: 'setup', round: 1, winner: null });
}

/** End every game, telling connected players why (used when the server shuts down). */
export function closeAllRooms(message) {
  for (const room of rooms.values()) {
    for (const p of room.players) {
      send(p.ws, { type: 'closed', message });
      p.ws?.close();
    }
  }
  rooms.clear();
}

/** Attach message handling to a new WebSocket connection. */
export function handleConnection(ws, { ip = 'unknown' } = {}) {
  let room = null;
  let me = null;
  const connKey = Symbol('conn');

  const fail = (message) => send(ws, { type: 'error', message });
  const attach = (r, p) => {
    room = r; me = p;
    if (p.ws && p.ws !== ws) { send(p.ws, { type: 'kicked', message: 'Opened in another tab' }); p.ws.close(); }
    p.ws = ws;
    send(ws, { type: 'joined', code: r.code, token: p.token });
    broadcast(r);
  };

  ws.on('message', (raw) => {
    if (!allow(connKey, LIMITS.wsMessages.limit, LIMITS.wsMessages.windowMs)) return fail('Slow down a little');
    let msg;
    try { msg = JSON.parse(raw); } catch { return fail('Bad message'); }

    switch (msg.type) {
      case 'create': {
        if (rooms.size >= LIMITS.maxRooms) return fail('The server is full right now. Try again soon.');
        if (!allow('room:' + ip, LIMITS.roomCreates.limit, LIMITS.roomCreates.windowMs)) return fail('Too many rooms created. Try again in a few minutes.');
        const r = { code: newCode(), slots: clampSlots(msg.slots), phase: 'setup', round: 1, winner: null, players: [], lastActive: Date.now() };
        r.players.push(newPlayer(msg.name, ws));
        rooms.set(r.code, r);
        return attach(r, r.players[0]);
      }
      case 'join': {
        const r = rooms.get(String(msg.code ?? '').toUpperCase().trim());
        if (!r) return fail('No room with that code');
        if (r.players.length >= 2) return fail('That room is full');
        const p = newPlayer(msg.name, ws);
        r.players.push(p);
        return attach(r, p);
      }
      case 'resume': {
        const r = rooms.get(String(msg.code ?? '').toUpperCase());
        const p = r?.players.find((x) => x.token === msg.token);
        if (!p) return send(ws, { type: 'resumeFailed' });
        return attach(r, p);
      }
    }

    if (!room) return fail('Join a room first');

    switch (msg.type) {
      case 'setSecret': {
        if (room.phase !== 'setup') return fail('Equations are already locked in');
        const eq = String(msg.equation ?? '');
        const check = validateEquation(eq, room.slots);
        if (!check.ok) return fail(check.error);
        me.secret = eq;
        if (room.players.length === 2 && room.players.every((p) => p.secret)) room.phase = 'play';
        return broadcast(room);
      }
      case 'unlockSecret': {
        if (room.phase !== 'setup') return fail('Too late to change your equation');
        me.secret = null;
        return broadcast(room);
      }
      case 'guess': {
        if (room.phase !== 'play') return fail('Not guessing right now');
        if (me.pending !== null) return fail('You have already guessed this round');
        const g = String(msg.guess ?? '');
        const check = validateGuess(g, room.slots);
        if (!check.ok) return fail(check.error);
        me.pending = g;
        if (room.players.every((p) => p.pending !== null)) resolveRound(room);
        return broadcast(room);
      }
      case 'retract': {
        if (room.phase !== 'play') return;
        me.pending = null;
        return broadcast(room);
      }
      case 'rematch': {
        if (room.phase !== 'over') return;
        me.rematch = true;
        if (room.players.length === 2 && room.players.every((p) => p.rematch)) resetForRematch(room);
        return broadcast(room);
      }
      case 'leave': {
        room.players = room.players.filter((p) => p !== me);
        if (room.players.length === 0) rooms.delete(room.code);
        else {
          // Whoever stays gets a fresh room state, waiting for a new opponent.
          resetForRematch(room);
          for (const p of room.players) send(p.ws, { type: 'info', message: `${me.name} left the room` });
          broadcast(room);
        }
        room = me = null;
        return;
      }
      default:
        return fail('Unknown message');
    }
  });

  ws.on('close', () => {
    if (me && me.ws === ws) {
      me.ws = null;
      broadcast(room);
    }
  });
}
