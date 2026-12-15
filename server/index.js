// HTTP + WebSocket server. Serves the browser app, the puzzle APIs and two-player rooms.
import http from 'node:http';
import { readFile } from 'node:fs/promises';
import { extname, join, normalize, sep } from 'node:path';
import { fileURLToPath } from 'node:url';
import { WebSocketServer } from 'ws';
import { clampSlots, MIN_SLOTS, MAX_SLOTS, DEFAULT_SLOTS } from '../shared/engine.js';
import { generateEquation } from '../shared/generator.js';
import { puzzlesForSlots, puzzleStats, getLeaderboard, getBankPuzzle, bankSlots } from './store.js';
import * as solo from './solo.js';
import * as custom from './custom.js';
import { dailyInfo, isDailyId, dateKey } from './daily.js';
import { HttpError } from './errors.js';
import { handleConnection, closeAllRooms } from './rooms.js';
import { clientIp } from './limits.js';

const PORT = Number(process.env.PORT ?? 3000);
const root = fileURLToPath(new URL('..', import.meta.url));
const staticDirs = { '/shared/': join(root, 'shared'), '/': join(root, 'public') };
const types = { '.html': 'text/html; charset=utf-8', '.js': 'text/javascript; charset=utf-8', '.css': 'text/css; charset=utf-8', '.svg': 'image/svg+xml', '.json': 'application/json' };

function json(res, status, body) {
  res.writeHead(status, { 'content-type': 'application/json; charset=utf-8', 'cache-control': 'no-store' });
  res.end(JSON.stringify(body));
}

async function readBody(req) {
  let data = '';
  for await (const chunk of req) {
    data += chunk;
    if (data.length > 10_000) throw new HttpError(413, 'Too large');
  }
  try { return data ? JSON.parse(data) : {}; } catch { throw new HttpError(400, 'Bad JSON'); }
}

async function api(req, res, url) {
  const p = url.pathname;
  if (req.method === 'GET' && p === '/api/health') {
    return json(res, 200, { ok: true });
  }
  if (req.method === 'GET' && p === '/api/config') {
    return json(res, 200, { minSlots: MIN_SLOTS, maxSlots: MAX_SLOTS, defaultSlots: DEFAULT_SLOTS, soloSlots: bankSlots });
  }
  if (req.method === 'GET' && p === '/api/daily') {
    return json(res, 200, dailyInfo());
  }
  if (req.method === 'GET' && p === '/api/puzzles') {
    const slots = clampSlots(url.searchParams.get('slots'));
    return json(res, 200, puzzlesForSlots(slots).map(({ id, number, slots: s }) => ({ id, number, slots: s, ...puzzleStats(id) })));
  }
  if (req.method === 'GET' && p.startsWith('/api/leaderboard/')) {
    const id = decodeURIComponent(p.slice('/api/leaderboard/'.length));
    const known = getBankPuzzle(id) || (custom.isCustomId(id) && custom.getCustomPuzzle(id)) || (isDailyId(id) && id <= `daily-${dateKey()}`);
    if (!known) return json(res, 404, { error: 'Unknown puzzle' });
    return json(res, 200, getLeaderboard(id));
  }
  if (req.method === 'GET' && p === '/api/random-equation') {
    return json(res, 200, { equation: generateEquation(clampSlots(url.searchParams.get('slots'))) });
  }
  // Player-set puzzles
  if (req.method === 'GET' && p === '/api/custom/hardest') {
    return json(res, 200, custom.hardest(Number(url.searchParams.get('slots')) || null));
  }
  if (req.method === 'GET' && p === '/api/custom/newest') {
    return json(res, 200, custom.newest(Number(url.searchParams.get('slots')) || null));
  }
  if (req.method === 'GET' && p.startsWith('/api/custom/')) {
    return json(res, 200, custom.info(decodeURIComponent(p.slice('/api/custom/'.length))));
  }
  if (req.method === 'POST') {
    const routes = {
      '/api/solo/start': solo.start, '/api/solo/guess': solo.guess, '/api/solo/giveup': solo.giveUp, '/api/solo/submit': solo.submit,
      '/api/custom/create': custom.create, '/api/custom/many': (b) => custom.many(b.ids),
    };
    if (routes[p]) return json(res, 200, routes[p](await readBody(req), { ip: clientIp(req) }));
  }
  return json(res, 404, { error: 'Not found' });
}

// Pages of the app (/, /solo, /head-to-head, /set, /p/<id>) all load index.html.
const isAppPage = (pathname) => !extname(pathname);

async function serveStatic(res, pathname) {
  if (isAppPage(pathname) && !pathname.startsWith('/shared/')) pathname = '/index.html';
  const prefix = pathname.startsWith('/shared/') ? '/shared/' : '/';
  const dir = staticDirs[prefix];
  let rel = decodeURIComponent(pathname.slice(prefix.length)) || 'index.html';
  const file = normalize(join(dir, rel));
  if (!file.startsWith(dir + sep)) { res.writeHead(403); return res.end(); }
  try {
    const body = await readFile(file);
    res.writeHead(200, { 'content-type': types[extname(file)] ?? 'application/octet-stream', 'cache-control': 'no-cache' });
    res.end(body);
  } catch {
    res.writeHead(404, { 'content-type': 'text/plain' });
    res.end('Not found');
  }
}

const server = http.createServer(async (req, res) => {
  const url = new URL(req.url, 'http://localhost');
  try {
    if (url.pathname.startsWith('/api/')) return await api(req, res, url);
    if (req.method !== 'GET' && req.method !== 'HEAD') { res.writeHead(405); return res.end(); }
    return await serveStatic(res, url.pathname);
  } catch (e) {
    if (e instanceof HttpError) return json(res, e.status, { error: e.message });
    console.error(e);
    return json(res, 500, { error: 'Server error' });
  }
});

const wss = new WebSocketServer({ server, path: '/ws', maxPayload: 4096 });
wss.on('connection', (ws, req) => handleConnection(ws, { ip: clientIp(req) }));

// Keep connections alive through proxies, and drop dead ones.
setInterval(() => {
  for (const ws of wss.clients) {
    if (ws.isAlive === false) { ws.terminate(); continue; }
    ws.isAlive = false;
    ws.ping();
  }
}, 30_000).unref();
wss.on('connection', (ws) => { ws.isAlive = true; ws.on('pong', () => { ws.isAlive = true; }); });

server.listen(PORT, () => console.log(`Equative on http://localhost:${PORT}`));

// Railway sends SIGTERM on redeploy. Tell players before the connection drops,
// then exit. (Leaderboard entries are already saved as they happen.)
function shutdown(signal) {
  console.log(`${signal} received, shutting down`);
  closeAllRooms('The server is restarting. This game has ended.');
  server.close();
  setTimeout(() => process.exit(0), 500).unref();
}
process.on('SIGTERM', () => shutdown('SIGTERM'));
process.on('SIGINT', () => shutdown('SIGINT'));
